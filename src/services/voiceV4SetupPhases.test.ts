/** @jest-environment node */
// The chunk encryption is stubbed so sendRound can be driven without real armored node keys.
jest.mock('../../vendor/conet-chat-sdk/dist/envelope.js', () => ({
  ...jest.requireActual('../../vendor/conet-chat-sdk/dist/envelope.js'),
  encryptVoiceChunkLiteral: async (_literal: Uint8Array, key: string) => `inner:${key}`,
  encryptOpaqueVoiceCommand: async () => 'opaque-command',
}))

/**
 * B6 r6 §5 two-phase setup and announced-relay-only ready probes (VoiceV4Session).
 * Drives the real establish()/readyProbe() with transport stubbed; no external SI sources.
 */
import { webcrypto } from 'crypto'
import { Wallet } from 'ethers'

if (!(globalThis as { crypto?: unknown }).crypto) (globalThis as { crypto?: unknown }).crypto = webcrypto
const { VoiceV4Session } = require('../../vendor/conet-chat-sdk/dist/worker/voice-v4-session.js') as typeof import('../../vendor/conet-chat-sdk/src/worker/voice-v4-session')
const { VoiceV4ReceiveWindow } = require('../../vendor/conet-chat-sdk/dist/voice-v4-media.js') as typeof import('../../vendor/conet-chat-sdk/src/voice-v4-media')

const rand = (n: number): Uint8Array => webcrypto.getRandomValues(new Uint8Array(n))
const hex16 = (): string => Buffer.from(rand(16)).toString('hex')
const b64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64')
const node = (domain: string) => ({ domain, armoredPublicKey: '', entryPgpKey: '' }) as never

const createdSessions: Record<string, any>[] = []

function cleanupSession(s: Record<string, any>): void {
  s.stopped = true
  s.lifetime?.abort()
  if (s.setupTimer) {
    clearTimeout(s.setupTimer)
    s.setupTimer = null
  }
  s.setupScope?.abort?.()
  s.setupScope?.release?.()
  s.setupScope = null
  if (s.watchdog) {
    clearInterval(s.watchdog)
    s.watchdog = null
  }
}

function makeSession(role: 'caller' | 'callee', announced: string | null): Record<string, any> {
  const me = Wallet.createRandom()
  const peer = Wallet.createRandom()
  const s = Object.create(VoiceV4Session.prototype) as Record<string, any>
  const deadline = Date.now() + 60_000
  const wire = () => ({ sid: hex16(), key: b64(rand(32)), wk: b64(rand(32)), listens: {} })
  const own = () => ({ wire: wire(), signedRelays: [], relay: node('MY-RELAY'), abort: new AbortController(),
    ready: false, window: new VoiceV4ReceiveWindow(), lastControl: 0 })
  const remote = (relay: unknown) => ({ sid: hex16(), key: rand(32), wk: rand(32), relay, seq: 0, controlSeq: 0 })
  s.cfg = { v: 4, callId: hex16(), sessionId: hex16(), self: me.address.toLowerCase(), peer: peer.address.toLowerCase(),
    role, setupDeadline: deadline, uiKey: b64(rand(32)) }
  s.deadline = deadline
  s.lifetime = new AbortController()
  s.stopped = false
  s.active = false
  s.readySeen = new Set<string>()
  s.lastRxAt = Date.now()
  s.lastTxOkAt = Date.now()
  s.emit = jest.fn()
  s.emitTerminal = jest.fn()
  s.stop = jest.fn(async () => { cleanupSession(s) })
  s.own = { voice: own(), video: own() }
  s.remote = { voice: remote(announced ? node(announced) : null), video: remote(announced ? node(announced) : null) }
  s.routeSnapshot = { entries: [node('RELAY-A'), node('RELAY-B')], blockNumber: 1, blockHash: '0x', revoked: new AbortController().signal }
  s.excludedDomains = new Set<string>()
  s.announcedSeq = 0
  s.open = jest.fn(async () => true)
  // A-1: sendRound without `only` calls postMedia; harness tests stub `s.post`, so media
  // must delegate to the same stub (and carry the media pool/stats the prototype expects).
  s.mediaStats = { rxDecryptFail: 0, rxReplayDrop: 0, txOk: 0, txFail: 0, txRetry: 0 }
  s.mediaEntryPool = { next: async () => null, record: () => {}, snapshot: () => [] }
  s.postMedia = (...args: unknown[]) => s.post(...args)
  createdSessions.push(s)
  return s
}

/** A real scope shape for readyProbe: its delays listen on a signal. */
const liveScope = () => ({ signal: new AbortController().signal, deadline: Date.now() + 60_000, current: () => true }) as never

const race = <T,>(p: Promise<T>, ms: number): Promise<T | 'timeout'> =>
  Promise.race([p, new Promise<'timeout'>(resolve => setTimeout(() => resolve('timeout'), ms))])

afterEach(() => {
  while (createdSessions.length > 0) {
    const session = createdSessions.pop()
    if (session) cleanupSession(session)
  }
  // Clear the 60 s setup timers the sessions under test may have armed.
  jest.clearAllTimers()
})

describe('B6 §5 phase A: own listens are enough for start()', () => {
  it('callee start resolves after its own two listens, before any peer ready (step 2)', async () => {
    const s = makeSession('callee', null)
    s.readyProbe = jest.fn(() => new Promise<boolean>(() => {})) // a probe that can only succeed once the peer answers
    const started = s.establish() as Promise<boolean>
    const result = await race(started, 300)
    if (s.setupTimer) clearTimeout(s.setupTimer)
    expect(result).toBe(true)
    expect(s.readyProbe).not.toHaveBeenCalled()
  })

  it('a failed own listen still returns false before any accept is possible', async () => {
    const s = makeSession('callee', null)
    s.open = jest.fn(async (which: string) => which !== 'video')
    expect(await s.establish()).toBe(false)
  })
})

describe('B6 §5 phase B: the ready starts only after the peer ready (callee) or at once (caller)', () => {
  it('callee does not send its ready until beginSetup is triggered by the peer ready', async () => {
    const s = makeSession('callee', null)
    s.readyProbe = jest.fn(async () => true)
    await s.establish()
    expect(s.readyProbe).not.toHaveBeenCalled()
    s.remote.voice.relay = node('RELAY-A')
    s.remote.video.relay = node('RELAY-B')
    s.beginSetup()
    expect(s.readyProbe).toHaveBeenCalledTimes(2)
    if (s.setupTimer) clearTimeout(s.setupTimer)
  })

  it('caller starts its ready right after phase A when the accept relays are known', async () => {
    const s = makeSession('caller', 'RELAY-A')
    s.readyProbe = jest.fn(async () => true)
    s.readySeen = new Set(['voice', 'video'])
    s.transportReady = () => true
    expect(await s.establish()).toBe(true)
    await new Promise(r => setTimeout(r, 10))
    expect(s.readyProbe).toHaveBeenCalledTimes(2)
    if (s.setupTimer) clearTimeout(s.setupTimer)
  })
})

describe('before active, send is refused and posts nothing (B6 §5 phase B)', () => {
  it('returns false and sends no POST while phase B has not made the session active', async () => {
    const s = makeSession('caller', 'RELAY-A')
    s.active = false
    s.post = jest.fn(async () => 'accepted')
    s.sendTo = jest.fn(async () => 'accepted')
    const frame = { callId: s.cfg.callId, payload: 'AAAA' }
    expect(await VoiceV4Session.prototype.send.call(s, frame)).toBe(false)
    expect(s.sendTo).not.toHaveBeenCalled()
    expect(s.post).not.toHaveBeenCalled()
  })
})

describe('B6 §5 step 2: the accept relay is the relay the listens are opened at', () => {
  it('callee opens its voice listen only at the relay its accept announced, never a random one', async () => {
    const s = makeSession('callee', null)
    const sid = s.own.voice.wire.sid
    const fresh = Math.floor(Date.now() / 1000)
    s.own.voice.wire.relay = 'RELAY-B'
    s.own.voice.signedRelays = [node('RELAY-A'), node('RELAY-B')]
    s.own.voice.wire.listens = {
      'RELAY-A': { sessionId: sid, timestamp: fresh },
      'RELAY-B': { sessionId: sid, timestamp: fresh },
    }
    const opened: string[] = []
    s.openEntry = jest.fn(async (_which: string, relay: { domain: string }) => { opened.push(relay.domain); return true })
    // With this random value the pre-fix shuffle tries RELAY-A first.
    const random = jest.spyOn(Math, 'random').mockReturnValue(0.99)
    try {
      expect(await VoiceV4Session.prototype.open.call(s, 'voice', liveScope())).toBe(true)
    } finally { random.mockRestore() }
    expect(opened.length).toBeGreaterThan(0)
    expect(opened.every(domain => domain === 'RELAY-B')).toBe(true)
  })
})

describe('B6 §5 step 5: ready goes only to the announced relay', () => {
  it('sends only to the peer-announced relay, passed explicitly', async () => {
    const s = makeSession('caller', 'RELAY-A')
    s.signed = async () => new Uint8Array(4)
    const relayA = s.remote.voice.relay
    s.sendTo = jest.fn(async () => 'accepted')
    expect(await s.readyProbe('voice', liveScope())).toBe(true)
    expect(s.sendTo.mock.calls[0][3]).toBe(relayA)
  })

  it('sendRound offers the ready to the given relay only, never the blind node list', async () => {
    const s = makeSession('caller', 'RELAY-A')
    const relayA = s.remote.voice.relay
    s.post = jest.fn(async () => 'missing')
    expect(await s.sendTo('voice', new Uint8Array(4), liveScope(), relayA)).toBe('missing')
    expect(s.post).toHaveBeenCalledTimes(1)
    expect(s.post.mock.calls[0][1]).toBe(relayA)
  })

  it('without an announced relay the probe fails and never tries any node', async () => {
    const s = makeSession('caller', null)
    s.signed = async () => new Uint8Array(4)
    s.sendTo = jest.fn(async () => 'accepted')
    expect(await s.readyProbe('voice', liveScope())).toBe(false)
    expect(s.sendTo).not.toHaveBeenCalled()
  })

  it('missing retries the same announced relay and never switches node', async () => {
    const s = makeSession('caller', 'RELAY-A')
    s.signed = async () => new Uint8Array(4)
    s.refresh = jest.fn(async () => undefined)
    const relayA = s.remote.voice.relay
    s.sendTo = jest.fn()
      .mockResolvedValueOnce('missing')
      .mockResolvedValueOnce('accepted')
    expect(await s.readyProbe('voice', liveScope())).toBe(true)
    expect(s.sendTo).toHaveBeenCalledTimes(2)
    expect(s.sendTo.mock.calls.every((c: unknown[]) => c[3] === relayA)).toBe(true)
  })

  it('a send with the peer relay known is posted only to that relay, never another node (B6 §6)', async () => {
    const s = makeSession('caller', 'RELAY-A')
    const relayA = s.remote.voice.relay
    s.post = jest.fn(async () => 'missing')
    const outcome = await s.sendRound('voice', new Uint8Array(4), liveScope(), s.routeSnapshot)
    expect(outcome).toBe('missing')
    expect(s.post.mock.calls.length).toBeGreaterThan(0)
    expect(s.post.mock.calls.every((c: unknown[]) => (c[1] as { domain: string }).domain === relayA.domain)).toBe(true)
  })

  it('a relay that fails two sends in a row is still the target of the third send, never the node table (B6 §6)', async () => {
    const s = makeSession('caller', 'RELAY-A')
    const relayA = s.remote.voice.relay
    const candidates = jest.spyOn(s, 'candidates')
    s.post = jest.fn()
      .mockResolvedValueOnce('missing')
      .mockResolvedValueOnce('missing')
      .mockResolvedValueOnce('accepted')
    for (let i = 0; i < 3; i++) await s.sendRound('voice', new Uint8Array(4), liveScope(), s.routeSnapshot)
    expect(s.post.mock.calls.length).toBe(3)
    expect(s.post.mock.calls.every((c: unknown[]) => (c[1] as { domain: string }).domain === relayA.domain)).toBe(true)
    expect(s.remote.voice.relay.domain).toBe(relayA.domain)
    expect(candidates.mock.calls.some((c: unknown[]) => c[1] === '')).toBe(false)
  })

  it('listen retries change entries but never the announced relay (B6 §5 step 2, path (a))', async () => {
    const s = makeSession('callee', null)
    const A = node('RELAY-A'), B = node('RELAY-B'), C = node('RELAY-C')
    const wire = s.own.voice.wire
    wire.relay = 'RELAY-A'
    s.own.voice.signedRelays = [A, B, C]
    wire.listens = { 'RELAY-A': { sessionId: wire.sid, timestamp: Math.floor(Date.now() / 1000) } }
    const snapshot = { entries: [A, B, C], blockNumber: 1, blockHash: '0x', revoked: new AbortController().signal }
    const openEntry = jest.fn(async () => false)
    s.openEntry = openEntry
    expect(await s.openRound('voice', liveScope(), snapshot)).toBe(false)
    expect(openEntry.mock.calls.every((c: unknown[]) => (c[1] as { domain: string }).domain === 'RELAY-A')).toBe(true)
    expect(new Set(openEntry.mock.calls.map((c: unknown[]) => (c[2] as { domain: string }).domain))).toEqual(new Set(['RELAY-B', 'RELAY-C']))
  })

  it('after the accept and before the first ready, the callee keeps the announced relay (B6 §5 step 7)', async () => {
    const s = makeSession('callee', 'RELAY-A')
    const relayA = s.remote.voice.relay
    const candidates = jest.spyOn(s, 'candidates')
    s.post = jest.fn()
      .mockResolvedValueOnce('unavailable')
      .mockResolvedValueOnce('accepted')
    await s.sendRound('voice', new Uint8Array(4), liveScope(), s.routeSnapshot)
    await s.sendRound('voice', new Uint8Array(4), liveScope(), s.routeSnapshot)
    expect(s.post.mock.calls.every((c: unknown[]) => (c[1] as { domain: string }).domain === relayA.domain)).toBe(true)
    expect(s.remote.voice.relay.domain).toBe(relayA.domain)
    expect(candidates.mock.calls.some((c: unknown[]) => c[1] === '')).toBe(false)
  })

  it('a setup failure after phase A ends with the setup-failure cause, not connection_lost', async () => {
    const s = makeSession('caller', null)
    await s.establish()
    await new Promise(r => setTimeout(r, 10))
    expect(s.emitTerminal).toHaveBeenCalledWith(expect.objectContaining({ cause: 'voice_accept_or_relay_failed' }))
    expect(s.emitTerminal.mock.calls[0][0].cause).not.toBe('connection_lost')
  })
})

describe('voice_temp_reused on the setup probe ends the setup at once', () => {
  it('one refused probe ends the setup with connection_lost while the other channel still retries', async () => {
    const s = makeSession('caller', 'RELAY-A')
    s.signed = async () => new Uint8Array(4)
    s.refresh = jest.fn(async () => {})
    const ac = new AbortController()
    s.setupScope = { signal: ac.signal, deadline: Date.now() + 8_000, current: () => !ac.signal.aborted, abort: () => ac.abort(), release: () => {} }
    s.sendTo = jest.fn(async (which: string) => (which === 'voice' ? 'refused' : 'unavailable'))
    const t0 = Date.now()
    try {
      s.beginSetup()
      await new Promise(r => setTimeout(r, 300))
      expect(s.emitTerminal).toHaveBeenCalledTimes(1)
      expect(s.emitTerminal.mock.calls[0][0].cause).toBe('connection_lost')
      expect(Date.now() - t0).toBeLessThan(2_000)
    } finally {
      ac.abort()
    }
  })
})

describe('B6 §5 step 5 and §6: a refused send never changes the node', () => {
  it('a refused build-time probe returns false and never switches to another node (B6 §5 step 5)', async () => {
    const s = makeSession('caller', 'RELAY-A')
    s.signed = async () => new Uint8Array(4)
    const candidates = jest.spyOn(s, 'candidates')
    s.post = jest.fn(async () => 'refused')
    expect(await s.readyProbe('voice', liveScope())).toBe(false)
    expect(s.post).toHaveBeenCalledTimes(1)
    expect(s.post.mock.calls[0][1].domain).toBe('RELAY-A')
    expect(candidates.mock.calls.some((c: unknown[]) => c[1] === '')).toBe(false)
  })

  it('an in-call send that is refused keeps the announced relay and posts the next send to it (B6 §6)', async () => {
    const s = makeSession('caller', 'RELAY-A')
    const relayA = s.remote.voice.relay
    const candidates = jest.spyOn(s, 'candidates')
    s.post = jest.fn(async () => 'refused')
    expect(await s.sendRound('voice', new Uint8Array(4), liveScope(), s.routeSnapshot)).toBe('refused')
    expect(s.remote.voice.relay).toBe(relayA)
    expect(await s.sendRound('voice', new Uint8Array(4), liveScope(), s.routeSnapshot)).toBe('refused')
    expect(s.post.mock.calls.length).toBe(2)
    expect(s.post.mock.calls.every((c: unknown[]) => (c[1] as { domain: string }).domain === 'RELAY-A')).toBe(true)
    expect(candidates.mock.calls.some((c: unknown[]) => c[1] === '')).toBe(false)
  })
})

describe('event-driven setup convergence without fixed polling', () => {
  const flushMicrotasks = async () => {
    for (let i = 0; i < 16; i++) await Promise.resolve()
  }

  function makeLiveSetupSession(role: 'caller' | 'callee') {
    const s = makeSession(role, 'RELAY-A')
    const ac = new AbortController()
    s.emitActive = jest.fn()
    s.listening = true
    s.remotePending = false
    s.setupScope = {
      signal: ac.signal,
      deadline: s.deadline,
      current: () => !ac.signal.aborted && Date.now() < s.deadline,
      abort: () => ac.abort(),
      release: () => {},
    }
    return { s, ac }
  }

  afterEach(() => {
    for (const session of createdSessions) cleanupSession(session)
    jest.useRealTimers()
  })

  it('activates immediately on final readyProbe resolution with only microtasks flushed (no fake timer advance)', async () => {
    jest.useFakeTimers()
    const { s, ac } = makeLiveSetupSession('caller')
    let resolveVideo!: (ok: boolean) => void
    s.own.voice.ready = true
    s.own.video.ready = true
    s.readySeen = new Set(['voice', 'video'])
    s.readyProbe = jest.fn((which: string) =>
      which === 'voice' ? Promise.resolve(true) : new Promise<boolean>(r => { resolveVideo = r }),
    )
    try {
      s.beginSetup()
      await flushMicrotasks()
      expect(s.active).toBe(false)
      expect(s.emitActive).not.toHaveBeenCalled()
      resolveVideo(true)
      await flushMicrotasks()
      expect(s.active).toBe(true)
      expect(s.emitActive).toHaveBeenCalledTimes(1)
    } finally {
      ac.abort()
    }
  })

  it('activates immediately when the final peer ready arrives after both own probes finish', async () => {
    jest.useFakeTimers()
    const { s, ac } = makeLiveSetupSession('caller')
    s.own.voice.ready = true
    s.own.video.ready = true
    s.readyProbe = jest.fn(async () => true)
    try {
      s.beginSetup()
      await flushMicrotasks()
      expect(s.active).toBe(false)
      s.readySeen.add('voice')
      s.tryCompleteSetup()
      expect(s.active).toBe(false)
      s.readySeen.add('video')
      s.tryCompleteSetup()
      expect(s.active).toBe(true)
      expect(s.emitActive).toHaveBeenCalledTimes(1)
      // Duplicate completion events do not re-emit active
      s.tryCompleteSetup()
      expect(s.emitActive).toHaveBeenCalledTimes(1)
    } finally {
      ac.abort()
    }
  })

  it('activates immediately when the second own listen reports ready after probes and peer ready', async () => {
    jest.useFakeTimers()
    const { s, ac } = makeLiveSetupSession('callee')
    s.own.voice.ready = true
    s.own.video.ready = false
    s.readySeen = new Set(['voice', 'video'])
    s.readyProbe = jest.fn(async () => true)
    try {
      s.beginSetup()
      await flushMicrotasks()
      expect(s.active).toBe(false)
      s.own.video.ready = true
      s.tryCompleteSetup()
      expect(s.active).toBe(true)
      expect(s.emitActive).toHaveBeenCalledTimes(1)
    } finally {
      ac.abort()
    }
  })

  it('does not activate when listen drops, setup is cancelled, or deadline expires', async () => {
    jest.useFakeTimers()
    const { s, ac } = makeLiveSetupSession('caller')
    s.own.voice.ready = true
    s.own.video.ready = false
    s.readySeen = new Set(['voice', 'video'])
    s.readyProbe = jest.fn(async () => true)
    s.beginSetup()
    await flushMicrotasks()
    expect(s.active).toBe(false)
    ac.abort()
    await flushMicrotasks()
    expect(s.stopped).toBe(true)
    expect(s.emitActive).not.toHaveBeenCalled()
    expect(s.emitTerminal).toHaveBeenCalledTimes(1)
    // Late listen ready after stop must not revive setup
    s.own.video.ready = true
    s.tryCompleteSetup()
    expect(s.active).toBe(false)
    expect(s.emitActive).not.toHaveBeenCalled()
  })
})

describe('QRV E & D13 establish() lifecycle and atomic ready receive', () => {
  const { sealVoiceV4Chunk } = require('../../vendor/conet-chat-sdk/dist/voice-v4-media.js') as typeof import('../../vendor/conet-chat-sdk/src/voice-v4-media')
  const { base64ToBytes } = require('../../vendor/conet-chat-sdk/dist/voice-channel-v2.js') as typeof import('../../vendor/conet-chat-sdk/src/voice-channel-v2')
  const assert = require('node:assert/strict') as typeof import('node:assert/strict')

  function makeRealEstSession(role: 'caller' | 'callee', announced: string | null, deadlineMs = 5_000) {
    const me = Wallet.createRandom()
    const peer = Wallet.createRandom()
    const s = Object.create(VoiceV4Session.prototype) as Record<string, any>
    const deadline = Date.now() + deadlineMs
    const wire = () => ({ sid: hex16(), key: b64(rand(32)), wk: b64(rand(32)), listens: {} })
    const own = () => ({
      wire: wire(),
      signedRelays: [],
      relay: node('MY-RELAY'),
      abort: new AbortController(),
      ready: false,
      window: new VoiceV4ReceiveWindow(),
      lastControl: 0,
    })
    const remote = (relay: unknown) => ({ sid: hex16(), key: rand(32), wk: rand(32), relay, seq: 0, controlSeq: 0 })
    s.cfg = {
      v: 4,
      callId: hex16(),
      sessionId: hex16(),
      self: me.address.toLowerCase(),
      peer: peer.address.toLowerCase(),
      role,
      setupDeadline: deadline,
      uiKey: b64(rand(32)),
    }
    s.uiKey = rand(32)
    s.deadline = deadline
    s.lifetime = new AbortController()
    s.stopped = false
    s.active = false
    s.readySeen = new Set<string>()
    s.lastRxAt = Date.now()
    s.lastTxOkAt = Date.now()
    s.emit = jest.fn()
    s.emitTerminal = jest.fn()
    s.emitActive = jest.fn()
    s.own = { voice: own(), video: own() }
    s.remote = {
      voice: remote(announced ? node(announced) : null),
      video: remote(announced ? node(announced) : null),
    }
    s.remoteLabel = { voice: 'RELAY-A', video: 'RELAY-B' }
    s.routeSnapshot = { entries: [node('RELAY-A'), node('RELAY-B')], blockNumber: 1, blockHash: '0x', revoked: new AbortController().signal }
    s.excludedDomains = new Set<string>()
    s.announcedSeq = 0
    s.mediaStats = { rxDecryptFail: 0, rxReplayDrop: 0, txOk: 0, txFail: 0, txRetry: 0 }
    s.mediaEntryPool = { next: async () => null, record: () => {}, snapshot: () => [] }
    s.open = jest.fn(async () => true)
    s.readyProbe = jest.fn(() => new Promise<boolean>(() => {}))
    createdSessions.push(s)

    async function deliver(which: 'voice' | 'video', voiceRelay: string, videoRelay: string, seq: number, headerSeq: number) {
      const at = Date.now()
      const unsigned = {
        type: 'voice_channel_ready_v3',
        callId: s.cfg.callId,
        sessionId: s.cfg.sessionId,
        from: peer.address.toLowerCase(),
        at,
        seq,
        voiceRelay,
        videoRelay,
      }
      const text = [
        'CoNET voice_frame_v2',
        `type:${unsigned.type}`,
        `callId:${s.cfg.callId}`,
        `sessionId:${s.cfg.sessionId}`,
        `from:${unsigned.from}`,
        `at:${at}`,
        `seq:${seq}`,
        `voiceRelay:${voiceRelay}`,
        `videoRelay:${videoRelay}`,
      ].join('\n')
      const sig = await peer.signMessage(text)
      const data = new TextEncoder().encode(JSON.stringify({ ...unsigned, sig }))
      const ownCh = s.own[which].wire
      const literal = await sealVoiceV4Chunk({
        sid: ownCh.sid,
        key: base64ToBytes(ownCh.key),
        wk: base64ToBytes(ownCh.wk),
        kind: 2,
        role: role === 'caller' ? 1 : 0,
        seq: headerSeq,
        captureMs: at,
        frameId: 0,
        data,
      })
      await s.receive(which, b64(literal.slice(36)), s.own[which].abort)
    }

    return { s, deliver }
  }

  it('e1_callee_first_ready_invalid_after_establish_preserves_window_and_aborts_budget', async () => {
    const { s, deliver } = makeRealEstSession('callee', 'RELAY-A', 120)
    expect(await s.establish()).toBe(true)
    const scope = s.setupScope
    expect(scope).not.toBeNull()

    await deliver('voice', 'NO-SUCH-RELAY', 'RELAY-B', 1, 0)
    expect(scope.signal.aborted).toBe(true)
    assert.equal(s.own.voice.lastControl, 0, 'rejected ready must not advance lastControl')
    assert.equal(s.readySeen.size, 0)
    assert.equal(s.own.voice.window.accept(0), true, 'rejected ready must not advance the CVC2 receive window')

    await new Promise(r => setTimeout(r, 160))
    expect(s.emitTerminal).toHaveBeenCalledTimes(1)
    expect(s.emitTerminal).toHaveBeenCalledWith(expect.objectContaining({ cause: 'voice_accept_or_relay_failed' }))
    expect(s.setupTimer).toBeNull()
    expect(s.setupScope).toBeNull()
  })

  it('e2_first_valid_second_invalid_aborts_immediately_via_onAbort', async () => {
    const { s, deliver } = makeRealEstSession('callee', 'RELAY-A', 5_000)
    s.remote.video.relay = node('RELAY-B')
    expect(await s.establish()).toBe(true)

    await deliver('voice', 'RELAY-A', 'RELAY-B', 1, 0)
    expect(s.readySeen.has('voice')).toBe(true)
    expect(s.stopped).toBe(false)

    await deliver('video', 'NO-SUCH-RELAY', 'RELAY-B', 1, 0)
    await new Promise(r => setTimeout(r, 10))
    expect(s.stopped).toBe(true)
    expect(s.emitTerminal).toHaveBeenCalledTimes(1)
    expect(s.setupTimer).toBeNull()
    expect(s.setupScope).toBeNull()
    assert.equal(s.own.video.lastControl, 0, 'rejected ready must not advance lastControl')
    assert.equal(s.readySeen.has('video'), false)
    assert.equal(s.own.video.window.accept(0), true, 'rejected ready must not advance the CVC2 receive window')
  })

  it('e3_stop_during_pending_refresh_aborts_and_ignores_late_ready', async () => {
    let refreshCalls = 0
    let releaseRefresh!: () => void
    const refreshPending = new Promise<void>(resolve => { releaseRefresh = resolve })
    const { s, deliver } = makeRealEstSession('callee', null, 5_000)
    s.routeSnapshot = { entries: [node('RELAY-B')], blockNumber: 1, blockHash: '0x', revoked: new AbortController().signal }
    s.refresh = jest.fn(async () => {
      refreshCalls += 1
      await refreshPending
    })
    expect(await s.establish()).toBe(true)

    const req = deliver('voice', 'RELAY-A', 'RELAY-B', 1, 0)
    for (let i = 0; i < 500 && refreshCalls < 1; i++) await new Promise(r => setTimeout(r, 1))
    expect(refreshCalls).toBe(1)

    await s.stop(false)
    expect(s.stopped).toBe(true)
    expect(s.setupTimer).toBeNull()
    expect(s.setupScope).toBeNull()

    s.routeSnapshot = { entries: [node('RELAY-A'), node('RELAY-B')], blockNumber: 2, blockHash: '0x', revoked: new AbortController().signal }
    releaseRefresh()
    await req

    expect(s.active).toBe(false)
    expect(s.emitActive).not.toHaveBeenCalled()
    assert.equal(s.readySeen.size, 0, 'superseded stream must not commit a ready result')
    assert.equal(s.own.voice.lastControl, 0, 'superseded stream must not commit a ready result')
  })

  it('e4_d8_late_ready_past_setup_deadline_must_not_revive_or_mutate', async () => {
    let refreshCalls = 0
    let releaseRefresh!: () => void
    const refreshPending = new Promise<void>(resolve => { releaseRefresh = resolve })
    const { s, deliver } = makeRealEstSession('callee', null, 80)
    s.routeSnapshot = { entries: [node('RELAY-B')], blockNumber: 1, blockHash: '0x', revoked: new AbortController().signal }
    s.refresh = jest.fn(async () => {
      refreshCalls += 1
      await refreshPending
    })
    expect(await s.establish()).toBe(true)

    const req = deliver('voice', 'RELAY-A', 'RELAY-B', 1, 0)
    for (let i = 0; i < 500 && refreshCalls < 1; i++) await new Promise(r => setTimeout(r, 1))
    await new Promise(r => setTimeout(r, 120))

    s.routeSnapshot = { entries: [node('RELAY-A'), node('RELAY-B')], blockNumber: 2, blockHash: '0x', revoked: new AbortController().signal }
    releaseRefresh()
    await req

    assert.equal(s.active, false, 'late ready must not extend or revive setup')
    assert.equal(s.emitActive.mock.calls.length, 0, 'late ready must not extend or revive setup')
    assert.equal(s.readySeen.size, 0, 'late ready must not extend or revive setup')
    assert.equal(s.own.voice.lastControl, 0, 'late ready must not extend or revive setup')
    assert.equal(s.own.voice.window.accept(0), true, 'late ready must not extend or revive setup')
  })

  it('e5_invalid_reannounce_when_active_does_not_terminate_or_mutate', async () => {
    const { s, deliver } = makeRealEstSession('caller', 'RELAY-A', 5_000)
    s.remote.video.relay = node('RELAY-B')
    s.active = true
    s.announcedSeq = 1
    s.readySeen = new Set(['voice', 'video'])

    await deliver('voice', 'NO-SUCH-RELAY', 'RELAY-B', 2, 10)
    expect(s.active).toBe(true)
    expect(s.stopped).toBe(false)
    expect(s.emitTerminal).not.toHaveBeenCalled()
    assert.equal(s.own.voice.lastControl, 0, 'rejected ready must not advance lastControl')
    assert.equal(s.own.voice.window.accept(10), true, 'rejected ready must not advance the CVC2 receive window')
  })

  it('d13_active_requires_both_verified_ready_channels_and_fires_once', async () => {
    const { s, deliver } = makeRealEstSession('callee', null, 5_000)
    s.own.voice.ready = true
    s.own.video.ready = true
    s.readyProbe = jest.fn(async () => true)
    expect(await s.establish()).toBe(true)

    await deliver('voice', 'RELAY-A', 'RELAY-B', 1, 0)
    await new Promise(r => setTimeout(r, 10))
    assert.equal(s.active, false, 'active requires both verified ready channels and fires once')
    assert.equal(s.emitActive.mock.calls.length, 0, 'active requires both verified ready channels and fires once')

    await deliver('video', 'RELAY-A', 'RELAY-B', 1, 0)
    await new Promise(r => setTimeout(r, 10))
    assert.equal(s.active, true, 'active requires both verified ready channels and fires once')
    assert.equal(s.emitActive.mock.calls.length, 1, 'active requires both verified ready channels and fires once')

    await deliver('voice', 'RELAY-A', 'RELAY-B', 2, 1)
    assert.equal(s.emitActive.mock.calls.length, 1, 'active requires both verified ready channels and fires once')
  })
})

describe('Post-announce recheck order and cleanup boundaries', () => {
  const { sealVoiceV4Chunk } = require('../../vendor/conet-chat-sdk/dist/voice-v4-media.js') as typeof import('../../vendor/conet-chat-sdk/src/voice-v4-media')
  const { base64ToBytes } = require('../../vendor/conet-chat-sdk/dist/voice-channel-v2.js') as typeof import('../../vendor/conet-chat-sdk/src/voice-channel-v2')
  const assert = require('node:assert/strict') as typeof import('node:assert/strict')

  function makePostAnnounceSession(role: 'caller' | 'callee', announced: string | null, deadlineMs = 5_000) {
    const me = Wallet.createRandom()
    const peer = Wallet.createRandom()
    const s = Object.create(VoiceV4Session.prototype) as Record<string, any>
    const deadline = Date.now() + deadlineMs
    const wire = () => ({ sid: hex16(), key: b64(rand(32)), wk: b64(rand(32)), listens: {} })
    const own = () => ({
      wire: wire(),
      signedRelays: [],
      relay: node('MY-RELAY'),
      abort: new AbortController(),
      ready: false,
      window: new VoiceV4ReceiveWindow(),
      lastControl: 0,
    })
    const remote = (relay: unknown) => ({ sid: hex16(), key: rand(32), wk: rand(32), relay, seq: 0, controlSeq: 0 })
    s.cfg = {
      v: 4,
      callId: hex16(),
      sessionId: hex16(),
      self: me.address.toLowerCase(),
      peer: peer.address.toLowerCase(),
      role,
      setupDeadline: deadline,
      uiKey: b64(rand(32)),
    }
    s.uiKey = rand(32)
    s.deadline = deadline
    s.lifetime = new AbortController()
    s.stopped = false
    s.active = false
    s.readySeen = new Set<string>()
    s.lastRxAt = Date.now()
    s.lastTxOkAt = Date.now()
    s.emit = jest.fn()
    s.emitTerminal = jest.fn()
    s.emitActive = jest.fn()
    s.own = { voice: own(), video: own() }
    s.remote = {
      voice: remote(announced ? node(announced) : null),
      video: remote(announced ? node(announced) : null),
    }
    s.remoteLabel = { voice: 'RELAY-A', video: 'RELAY-B' }
    s.routeSnapshot = { entries: [node('RELAY-A'), node('RELAY-B')], blockNumber: 1, blockHash: '0x', revoked: new AbortController().signal }
    s.excludedDomains = new Set<string>()
    s.announcedSeq = 0
    s.mediaStats = { rxDecryptFail: 0, rxReplayDrop: 0, txOk: 0, txFail: 0, txRetry: 0 }
    s.mediaEntryPool = { next: async () => null, record: () => {}, snapshot: () => [] }
    s.open = jest.fn(async () => true)
    s.readyProbe = jest.fn(() => new Promise<boolean>(() => {}))
    createdSessions.push(s)

    async function deliverReady(which: 'voice' | 'video', voiceRelay: string, videoRelay: string, seq: number, headerSeq: number) {
      const at = Date.now()
      const unsigned = {
        type: 'voice_channel_ready_v3',
        callId: s.cfg.callId,
        sessionId: s.cfg.sessionId,
        from: peer.address.toLowerCase(),
        at,
        seq,
        voiceRelay,
        videoRelay,
      }
      const text = [
        'CoNET voice_frame_v2',
        `type:${unsigned.type}`,
        `callId:${s.cfg.callId}`,
        `sessionId:${s.cfg.sessionId}`,
        `from:${unsigned.from}`,
        `at:${at}`,
        `seq:${seq}`,
        `voiceRelay:${voiceRelay}`,
        `videoRelay:${videoRelay}`,
      ].join('\n')
      const sig = await peer.signMessage(text)
      const data = new TextEncoder().encode(JSON.stringify({ ...unsigned, sig }))
      const ownCh = s.own[which].wire
      const literal = await sealVoiceV4Chunk({
        sid: ownCh.sid,
        key: base64ToBytes(ownCh.key),
        wk: base64ToBytes(ownCh.wk),
        kind: 2,
        role: role === 'caller' ? 1 : 0,
        seq: headerSeq,
        captureMs: at,
        frameId: 0,
        data,
      })
      await s.receive(which, b64(literal.slice(36)), s.own[which].abort)
    }

    async function deliverEnd(which: 'voice' | 'video', seq: number, headerSeq: number) {
      const at = Date.now()
      const unsigned = {
        type: 'voice_end_v1',
        callId: s.cfg.callId,
        sessionId: s.cfg.sessionId,
        from: peer.address.toLowerCase(),
        at,
        seq,
      }
      const text = [
        'CoNET voice_frame_v2',
        `type:${unsigned.type}`,
        `callId:${s.cfg.callId}`,
        `sessionId:${s.cfg.sessionId}`,
        `from:${unsigned.from}`,
        `at:${at}`,
        `seq:${seq}`,
      ].join('\n')
      const sig = await peer.signMessage(text)
      const data = new TextEncoder().encode(JSON.stringify({ ...unsigned, sig }))
      const ownCh = s.own[which].wire
      const literal = await sealVoiceV4Chunk({
        sid: ownCh.sid,
        key: base64ToBytes(ownCh.key),
        wk: base64ToBytes(ownCh.wk),
        kind: 2,
        role: role === 'caller' ? 1 : 0,
        seq: headerSeq,
        captureMs: at,
        frameId: 0,
        data,
      })
      await s.receive(which, b64(literal.slice(36)), s.own[which].abort)
    }

    return { s, deliverReady, deliverEnd }
  }

  function pauseNextAnnounce(s: Record<string, any>) {
    const origAnnounce = s.announce.bind(s)
    let intercept = true
    let resume!: () => void
    let markPaused!: () => void
    const paused = new Promise<void>(resolve => { markPaused = resolve })
    s.announce = (...args: unknown[]) => {
      const p = origAnnounce(...args)
      if (!intercept) return p
      intercept = false
      return new Promise((resolve, reject) => {
        p.then((decision: unknown) => {
          resume = () => resolve(decision)
          markPaused()
        }, reject)
      })
    }
    return { paused, resume: () => resume() }
  }

  it('a_post_announce_stale_stream_with_aborted_scope_must_not_initiate_setup_failure', async () => {
    const { s, deliverReady } = makePostAnnounceSession('callee', 'RELAY-A', 5_000)
    expect(await s.establish()).toBe(true)
    const keptScope = s.setupScope
    const origStream = s.own.voice.abort
    const gate = pauseNextAnnounce(s)

    const req1 = deliverReady('voice', 'RELAY-A', 'RELAY-B', 1, 0)
    await gate.paused

    // Replace voice stream so origStream loses ownership, and abort setupScope via realistic invalid video ready.
    origStream.abort()
    s.own.voice.abort = new AbortController()
    await deliverReady('video', 'NO-SUCH-RELAY', 'RELAY-B', 1, 0)
    expect(keptScope.signal.aborted).toBe(true)
    expect(s.stopped).toBe(false)

    gate.resume()
    await req1

    assert.equal(s.emitTerminal.mock.calls.length, 0, 'stale stream must not initiate setup failure')
    assert.equal(s.stopped, false, 'stale stream must not initiate setup failure')
    assert.equal(s.setupScope, keptScope)
    assert.equal(s.readySeen.size, 0)
    assert.equal(s.own.voice.lastControl, 0)
    cleanupSession(s)
  })

  it('c1_n4_superseded_setup_scope_must_not_enter_beginSetup_for_successor', async () => {
    const { s, deliverReady } = makePostAnnounceSession('callee', 'RELAY-A', 5_000)
    expect(await s.establish()).toBe(true)
    const oldScope = s.setupScope
    const gate = pauseNextAnnounce(s)

    const req1 = deliverReady('voice', 'RELAY-A', 'RELAY-B', 1, 0)
    await gate.paused

    // Defensive check (private field replacement only; no product path replaces setupScope on same instance).
    const successorAc = new AbortController()
    const successorScope = {
      signal: successorAc.signal,
      deadline: Date.now() + 5_000,
      current: () => !successorAc.signal.aborted,
      abort: jest.fn(() => successorAc.abort()),
      release: jest.fn(),
    }
    s.setupScope = successorScope
    oldScope.abort()

    const beginSetupSpy = jest.spyOn(s, 'beginSetup')
    gate.resume()
    await req1

    assert.equal(beginSetupSpy.mock.calls.length, 0, 'superseded setup scope must not enter beginSetup for its successor')
    assert.equal(successorScope.abort.mock.calls.length, 0, 'superseded setup scope must not enter beginSetup for its successor')
    assert.equal(successorScope.release.mock.calls.length, 0, 'superseded setup scope must not enter beginSetup for its successor')
    assert.equal(s.setupScope, successorScope)
    assert.equal(s.emitTerminal.mock.calls.length, 0)
    oldScope.release()
    cleanupSession(s)
  })

  it('d1_post_announce_stop_false_must_not_reenter_setup_cleanup', async () => {
    const { s, deliverReady } = makePostAnnounceSession('callee', 'RELAY-A', 5_000)
    expect(await s.establish()).toBe(true)
    const gate = pauseNextAnnounce(s)

    const req1 = deliverReady('voice', 'RELAY-A', 'RELAY-B', 1, 0)
    await gate.paused

    await s.stop(false)
    expect(s.stopped).toBe(true)
    expect(s.setupScope).toBeNull()
    expect(s.setupTimer).toBeNull()

    let inLateCallback = true
    let cleanupCallsDuringLateReady = 0
    const origBeginSetup = s.beginSetup.bind(s)
    const origFailSetup = s.failSetup.bind(s)
    s.beginSetup = () => {
      if (inLateCallback) cleanupCallsDuringLateReady += 1
      return origBeginSetup()
    }
    s.failSetup = (cause?: unknown) => {
      if (inLateCallback) cleanupCallsDuringLateReady += 1
      return origFailSetup(cause)
    }

    gate.resume()
    void Promise.resolve().then(() => { inLateCallback = false })
    await req1

    assert.equal(cleanupCallsDuringLateReady, 0, 'late ready must not enter setup cleanup after termination')
    assert.equal(s.emitTerminal.mock.calls.length, 0)
    assert.equal(s.stopped, true)
  })

  it('d2_post_announce_authenticated_peer_end_must_keep_cause_and_not_reenter_cleanup', async () => {
    const { s, deliverReady, deliverEnd } = makePostAnnounceSession('callee', 'RELAY-A', 5_000)
    expect(await s.establish()).toBe(true)
    const gate = pauseNextAnnounce(s)

    const req1 = deliverReady('voice', 'RELAY-A', 'RELAY-B', 1, 0)
    await gate.paused

    await deliverEnd('video', 1, 0)
    expect(s.stopped).toBe(true)
    expect(s.emitTerminal).toHaveBeenCalledTimes(1)
    expect(s.emitTerminal).toHaveBeenCalledWith(expect.objectContaining({ cause: 'authenticated_peer_end' }))

    let inLateCallback = true
    let cleanupCallsDuringLateReady = 0
    const origBeginSetup = s.beginSetup.bind(s)
    const origFailSetup = s.failSetup.bind(s)
    s.beginSetup = () => {
      if (inLateCallback) cleanupCallsDuringLateReady += 1
      return origBeginSetup()
    }
    s.failSetup = (cause?: unknown) => {
      if (inLateCallback) cleanupCallsDuringLateReady += 1
      return origFailSetup(cause)
    }

    gate.resume()
    void Promise.resolve().then(() => { inLateCallback = false })
    await req1

    assert.equal(cleanupCallsDuringLateReady, 0, 'late ready must not enter setup cleanup after termination')
    assert.equal(s.emitTerminal.mock.calls.length, 1)
    expect(s.emitTerminal).toHaveBeenCalledWith(expect.objectContaining({ cause: 'authenticated_peer_end' }))
  })

  it('d3_post_announce_session_becomes_active_must_not_fail_or_reemit_active', async () => {
    const { s, deliverReady } = makePostAnnounceSession('callee', 'RELAY-A', 5_000)
    s.own.voice.ready = true
    s.own.video.ready = true
    s.readyProbe = jest.fn(async () => true)
    expect(await s.establish()).toBe(true)
    const gate = pauseNextAnnounce(s)

    const req1 = deliverReady('voice', 'RELAY-A', 'RELAY-B', 1, 0)
    await gate.paused

    await deliverReady('voice', 'RELAY-A', 'RELAY-B', 2, 1)
    await deliverReady('video', 'RELAY-A', 'RELAY-B', 2, 0)
    await Promise.resolve()
    await Promise.resolve()
    expect(s.active).toBe(true)
    expect(s.emitActive).toHaveBeenCalledTimes(1)

    gate.resume()
    await req1

    assert.equal(s.active, true)
    assert.equal(s.emitActive.mock.calls.length, 1)
    assert.equal(s.emitTerminal.mock.calls.length, 0)
    assert.equal(s.own.voice.lastControl, 2)
    cleanupSession(s)
  })

  it('e1_post_announce_deadline_reached_before_timer_must_yield_to_deadline_handler', async () => {
    jest.useFakeTimers()
    const t0 = 1_800_000_000_000
    jest.setSystemTime(t0)
    try {
      const { s, deliverReady } = makePostAnnounceSession('callee', 'RELAY-A', 5_000)
      expect(await s.establish()).toBe(true)
      const gate = pauseNextAnnounce(s)

      const req1 = deliverReady('voice', 'RELAY-A', 'RELAY-B', 1, 0)
      await gate.paused

      // Advance clock past deadline without firing setupTimer yet (signal.aborted is still false).
      jest.setSystemTime(t0 + 5_001)
      expect(s.setupScope.signal.aborted).toBe(false)

      gate.resume()
      await req1

      assert.equal(s.emitTerminal.mock.calls.length, 0, 'callback near deadline must yield to deadline handler')
      assert.equal(s.stopped, false, 'callback near deadline must yield to deadline handler')
      assert.equal(s.readySeen.size, 0)
      assert.equal(s.own.voice.lastControl, 0)
      assert.equal(s.own.voice.window.canAccept(0), true)

      jest.advanceTimersByTime(5_000)
      expect(s.emitTerminal).toHaveBeenCalledTimes(1)
      expect(s.emitTerminal).toHaveBeenCalledWith(expect.objectContaining({ cause: 'voice_accept_or_relay_failed' }))
      expect(s.setupTimer).toBeNull()
      expect(s.setupScope).toBeNull()
      cleanupSession(s)
    } finally {
      jest.useRealTimers()
    }
  })

  it('e3_only_first_invalid_ready_aborts_once_and_cleans_up_on_deadline', async () => {
    jest.useFakeTimers()
    const t0 = 1_800_000_000_000
    jest.setSystemTime(t0)
    try {
      const { s, deliverReady } = makePostAnnounceSession('callee', 'RELAY-A', 5_000)
      expect(await s.establish()).toBe(true)
      const scope = s.setupScope
      expect(scope).not.toBeNull()

      await deliverReady('voice', 'NO-SUCH-RELAY', 'RELAY-B', 1, 0)
      expect(scope.signal.aborted).toBe(true)
      expect(s.emitTerminal).not.toHaveBeenCalled()
      expect(s.readySeen.size).toBe(0)

      jest.advanceTimersByTime(5_000)
      expect(s.emitTerminal).toHaveBeenCalledTimes(1)
      expect(s.emitTerminal).toHaveBeenCalledWith(expect.objectContaining({ cause: 'voice_accept_or_relay_failed' }))
      expect(s.setupScope).toBeNull()
      expect(s.setupTimer).toBeNull()
      cleanupSession(s)
    } finally {
      jest.useRealTimers()
    }
  })
})
