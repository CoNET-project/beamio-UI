import assert from 'node:assert/strict'
import { webcrypto } from 'node:crypto'
import { Wallet } from 'ethers'
import { VoiceV4Session } from '../src/worker/voice-v4-session.js'
import { VoiceV4ReceiveWindow, sealVoiceV4Chunk } from '../src/voice-v4-media.js'
import { base64ToBytes } from '../src/voice-channel-v2.js'

if (!(globalThis as { crypto?: unknown }).crypto) {
  ;(globalThis as { crypto?: unknown }).crypto = webcrypto
}

const rand = (n: number): Uint8Array => webcrypto.getRandomValues(new Uint8Array(n))
const hex16 = (): string => Buffer.from(rand(16)).toString('hex')
const b64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64')
const node = (domain: string) => ({ domain, armoredPublicKey: '', entryPgpKey: '' }) as never

const CALL_ID = hex16()
const SESSION_ID = hex16()
const callee = Wallet.createRandom()
const caller = Wallet.createRandom()
const s = Object.create(VoiceV4Session.prototype) as Record<string, any>
const deadline = Date.now() + 60_000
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
const remote = () => ({ sid: hex16(), key: rand(32), wk: rand(32), relay: null, seq: 0, controlSeq: 0 })

s.cfg = {
  v: 4,
  callId: CALL_ID,
  sessionId: SESSION_ID,
  self: callee.address.toLowerCase(),
  peer: caller.address.toLowerCase(),
  role: 'callee',
  setupDeadline: deadline,
  uiKey: b64(rand(32)),
}
s.deadline = deadline
s.lifetime = new AbortController()
s.stopped = false
s.active = false
s.readySeen = new Set<string>()
s.lastRxAt = Date.now()
s.emit = () => {}
s.emitTerminal = () => {}
s.own = { voice: own(), video: own() }
s.remote = { voice: remote(), video: remote() }
s.routeSnapshot = { entries: [node('RELAY-A'), node('RELAY-B')], blockNumber: 1, blockHash: '0x', revoked: new AbortController().signal }
s.excludedDomains = new Set(['mailbox-x'])
s.announcedSeq = 0
s.remoteLabel = { voice: 'RELAY-A', video: 'RELAY-B' }
s.mediaStats = { rxDecryptFail: 0, rxReplayDrop: 0, txOk: 0, txFail: 0, txRetry: 0 }
let aborted = 0
let released = 0
const scopeAc = new AbortController()
const scope = {
  signal: scopeAc.signal,
  current: () => !scopeAc.signal.aborted,
  abort: () => {
    if (!scopeAc.signal.aborted) aborted += 1
    scopeAc.abort()
  },
  release: () => {
    released += 1
  },
  deadline,
}
s.setupScope = scope
s.refresh = async () => undefined
s.readyProbe = () => new Promise<boolean>(() => {})

let sealSeq = 0
async function deliver(which: 'voice' | 'video', voiceRelay: string, videoRelay: string, seq: number) {
  const unsigned = {
    type: 'voice_channel_ready_v3',
    callId: CALL_ID,
    sessionId: SESSION_ID,
    from: caller.address.toLowerCase(),
    at: Date.now(),
    seq,
    voiceRelay,
    videoRelay,
  }
  const text = [
    'CoNET voice_frame_v2',
    `type:${unsigned.type}`,
    `callId:${CALL_ID}`,
    `sessionId:${SESSION_ID}`,
    `from:${unsigned.from}`,
    `at:${unsigned.at}`,
    `seq:${seq}`,
    `voiceRelay:${voiceRelay}`,
    `videoRelay:${videoRelay}`,
  ].join('\n')
  const sig = await caller.signMessage(text)
  const data = new TextEncoder().encode(JSON.stringify({ ...unsigned, sig }))
  const ownCh = s.own[which].wire
  const literal = await sealVoiceV4Chunk({
    sid: ownCh.sid,
    key: base64ToBytes(ownCh.key),
    wk: base64ToBytes(ownCh.wk),
    kind: 2,
    role: 0,
    seq: sealSeq++,
    captureMs: Date.now(),
    frameId: 0,
    data,
  })
  await s.receive(which, b64(literal.slice(36)), s.own[which].abort)
}

const failures: Array<{ name: string; err: unknown }> = []
let passedCount = 0
async function runCase(name: string, fn: () => Promise<void>) {
  try {
    await fn()
    passedCount += 1
    console.log(`[PASS] ${name}`)
  } catch (err) {
    failures.push({ name, err })
    const msg = err instanceof Error ? err.message : String(err)
    console.error(`[FAIL] ${name}: ${msg}`)
  }
}

await runCase('original_105_116_same_seq_mismatched_relay', async () => {
await deliver('voice', 'RELAY-A', 'RELAY-B', 1)
assert.equal(s.readySeen.has('voice'), true, 'first valid ready on voice channel must be accepted')
assert.equal(aborted, 0, 'first valid ready must not abort setup scope')
assert.equal(s.stopped, false, 'first valid ready must not stop session')

await deliver('video', 'NO-SUCH-RELAY', 'RELAY-B', 1)
assert.equal(
  s.readySeen.has('video'),
  false,
  'second channel with same control seq=1 and mismatched relay must be rejected',
)
assert.equal(aborted, 1, 'mismatched second-channel announcement must abort setup scope')
assert.equal(s.mediaStats.rxDecryptFail, 0, 'rxDecryptFail must remain 0')
})

function createStubSession(opts?: {
  active?: boolean
  remotePending?: boolean
  routeDomains?: string[]
  refresh?: () => Promise<void>
}) {
  const localCallee = Wallet.createRandom()
  const localCaller = Wallet.createRandom()
  const callId = hex16()
  const sessionId = hex16()
  const localDeadline = Date.now() + 60_000
  const ss = Object.create(VoiceV4Session.prototype) as Record<string, any>
  const terminals: string[] = []
  const emitted: unknown[] = []
  let localAborted = 0
  let localReleased = 0
  const localAc = new AbortController()
  const localScope = {
    signal: localAc.signal,
    current: () => !localAc.signal.aborted,
    abort: () => {
      if (!localAc.signal.aborted) localAborted += 1
      localAc.abort()
    },
    release: () => {
      localReleased += 1
    },
    deadline: localDeadline,
  }
  ss.cfg = {
    v: 4,
    callId,
    sessionId,
    self: localCallee.address.toLowerCase(),
    peer: localCaller.address.toLowerCase(),
    role: 'callee',
    setupDeadline: localDeadline,
    uiKey: b64(rand(32)),
  }
  ss.uiKey = rand(32)
  ss.deadline = localDeadline
  ss.lifetime = new AbortController()
  ss.stopped = false
  ss.active = Boolean(opts?.active)
  ss.remotePending = Boolean(opts?.remotePending)
  ss.readySeen = new Set<string>()
  ss.lastRxAt = Date.now()
  ss.emit = (frame: unknown) => { emitted.push(frame) }
  ss.emitTerminal = (ev: { cause: string }) => { terminals.push(ev.cause) }
  ss.own = { voice: own(), video: own() }
  ss.remote = { voice: remote(), video: remote() }
  ss.routeSnapshot = {
    entries: (opts?.routeDomains ?? ['RELAY-A', 'RELAY-B']).map(node),
    blockNumber: 1,
    blockHash: '0x',
    revoked: new AbortController().signal,
  }
  ss.excludedDomains = new Set(['mailbox-x'])
  ss.announcedSeq = 0
  ss.remoteLabel = { voice: 'RELAY-A', video: 'RELAY-B' }
  ss.mediaStats = { rxDecryptFail: 0, rxReplayDrop: 0, txOk: 0, txFail: 0, txRetry: 0 }
  ss.setupScope = opts?.active ? null : localScope
  ss.refresh = opts?.refresh ?? (async () => undefined)
  ss.readyProbe = () => new Promise<boolean>(() => {})
  let localSealSeq = 0
  async function sendFrame(args: {
    which: 'voice' | 'video'
    kind?: 0 | 1 | 2
    role?: 0 | 1
    type?: 'voice_channel_ready_v3' | 'voice_end_v1'
    voiceRelay?: string
    videoRelay?: string
    seq: number
    headerSeq?: number
    at?: number
    signer?: Wallet
    data?: Uint8Array
    stream?: AbortController
  }) {
    const kind = args.kind ?? 2
    const role = args.role ?? 0
    const headerSeq = args.headerSeq ?? localSealSeq++
    const signer = args.signer ?? localCaller
    const at = args.at ?? Date.now()
    let data = args.data
    if (!data) {
      const frameType = args.type ?? 'voice_channel_ready_v3'
      const unsigned: Record<string, unknown> = {
        type: frameType,
        callId,
        sessionId,
        from: localCaller.address.toLowerCase(),
        at,
        seq: args.seq,
      }
      const lines = [
        'CoNET voice_frame_v2',
        `type:${frameType}`,
        `callId:${callId}`,
        `sessionId:${sessionId}`,
        `from:${unsigned.from}`,
        `at:${at}`,
        `seq:${args.seq}`,
      ]
      if (frameType === 'voice_channel_ready_v3') {
        const vRelay = args.voiceRelay ?? 'RELAY-A'
        const vidRelay = args.videoRelay ?? 'RELAY-B'
        unsigned.voiceRelay = vRelay
        unsigned.videoRelay = vidRelay
        lines.push(`voiceRelay:${vRelay}`, `videoRelay:${vidRelay}`)
      }
      const sig = await signer.signMessage(lines.join('\n'))
      data = new TextEncoder().encode(JSON.stringify({ ...unsigned, sig }))
    }
    const ownCh = ss.own[args.which].wire
    const literal = await sealVoiceV4Chunk({
      sid: ownCh.sid,
      key: base64ToBytes(ownCh.key),
      wk: base64ToBytes(ownCh.wk),
      kind,
      role,
      seq: headerSeq,
      captureMs: at,
      frameId: 0,
      data,
    })
    await ss.receive(args.which, b64(literal.slice(36)), args.stream ?? ss.own[args.which].abort)
  }
  async function sendReady(which: 'voice' | 'video', voiceRelay: string, videoRelay: string, seq: number) {
    await sendFrame({ which, voiceRelay, videoRelay, seq })
  }
  return {
    s: ss,
    deliver: sendReady,
    deliverFrame: sendFrame,
    get aborted() { return localAborted },
    get released() { return localReleased },
    scopeAc: localAc,
    scope: localScope,
    terminals,
    emitted,
  }
}

await runCase('same_seq_same_relay_passes', async () => {
  const st = createStubSession()
  await st.deliver('voice', 'RELAY-A', 'RELAY-B', 1)
  await st.deliver('video', 'RELAY-A', 'RELAY-B', 1)
  assert.equal(st.s.readySeen.has('voice'), true)
  assert.equal(st.s.readySeen.has('video'), true)
  assert.equal(st.s.announcedSeq, 1)
  assert.equal(st.s.remote.voice.relay.domain, 'RELAY-A')
  assert.equal(st.s.remote.video.relay.domain, 'RELAY-B')
  assert.equal(st.aborted, 0)
  assert.equal(st.released, 0)
  assert.equal(st.s.mediaStats.rxDecryptFail, 0)
})

await runCase('same_seq_different_relay_rejects_and_fails_setup', async () => {
  const st = createStubSession()
  await st.deliver('voice', 'RELAY-A', 'RELAY-B', 1)
  await st.deliver('video', 'RELAY-A', 'NO-SUCH-RELAY', 1)
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(st.s.readySeen.has('video'), false, 'same seq with mismatched videoRelay must be rejected')
  assert.equal(st.aborted, 1, 'same seq mismatch must abort setup scope')
  assert.ok(st.released >= 1, 'same seq mismatch must release setup scope')
  assert.equal(st.scopeAc.signal.aborted, true)
  assert.equal(st.s.stopped, true, 'onAbort must run failSetup() to stop session')
  assert.deepEqual(st.terminals, ['voice_accept_or_relay_failed'])
  assert.equal(st.s.mediaStats.rxDecryptFail, 0)
})

await runCase('smaller_seq_silently_ignored_no_ready_no_abort', async () => {
  const stValid = createStubSession()
  await stValid.deliver('voice', 'RELAY-A', 'RELAY-B', 2)
  assert.equal(stValid.s.announcedSeq, 2)
  await stValid.deliver('video', 'RELAY-A', 'RELAY-B', 1)
  assert.equal(stValid.s.readySeen.has('video'), false, 'smaller seq=1 must not count as ready')
  assert.equal(stValid.aborted, 0, 'smaller seq=1 must not abort setup')
  assert.equal(stValid.s.stopped, false, 'smaller seq=1 must not stop session')
  assert.equal(stValid.s.announcedSeq, 2)
  assert.equal(stValid.s.mediaStats.rxDecryptFail, 0)

  const stMismatch = createStubSession()
  await stMismatch.deliver('voice', 'RELAY-A', 'RELAY-B', 3)
  await stMismatch.deliver('video', 'NO-SUCH-RELAY', 'RELAY-B', 1)
  assert.equal(stMismatch.s.readySeen.has('video'), false, 'stale smaller seq must be ignored before invalid()')
  assert.equal(stMismatch.aborted, 0, 'stale smaller seq must not abort setup even with mismatched relay')
  assert.equal(stMismatch.s.stopped, false)
  assert.equal(stMismatch.s.announcedSeq, 3)
})

await runCase('larger_seq_adopted_only_after_validation', async () => {
  const stValid = createStubSession()
  await stValid.deliver('voice', 'RELAY-A', 'RELAY-B', 1)
  const origVoice = stValid.s.remote.voice.relay
  const origVideo = stValid.s.remote.video.relay
  await stValid.deliver('video', 'RELAY-A', 'RELAY-B', 2)
  assert.equal(stValid.s.announcedSeq, 2)
  assert.equal(stValid.s.readySeen.has('video'), true)
  assert.equal(stValid.s.remote.voice.relay, origVoice)
  assert.equal(stValid.s.remote.video.relay, origVideo)
  assert.equal(stValid.aborted, 0)

  const stInvalid = createStubSession()
  await stInvalid.deliver('voice', 'RELAY-A', 'RELAY-B', 1)
  await stInvalid.deliver('video', 'NO-SUCH-RELAY', 'RELAY-B', 2)
  await Promise.resolve()
  assert.equal(stInvalid.s.readySeen.has('video'), false)
  assert.equal(stInvalid.aborted, 1)
  assert.equal(stInvalid.s.announcedSeq, 1)
})

await runCase('bidirectional_arrival_both_orders', async () => {
  const voiceFirst = createStubSession()
  await voiceFirst.deliver('voice', 'RELAY-A', 'RELAY-B', 1)
  await voiceFirst.deliver('video', 'RELAY-A', 'RELAY-B', 1)
  assert.equal(voiceFirst.s.readySeen.has('voice') && voiceFirst.s.readySeen.has('video'), true)
  assert.equal(voiceFirst.s.announcedSeq, 1)
  assert.equal(voiceFirst.aborted, 0)

  const videoFirst = createStubSession()
  await videoFirst.deliver('video', 'RELAY-A', 'RELAY-B', 1)
  await videoFirst.deliver('voice', 'RELAY-A', 'RELAY-B', 1)
  assert.equal(videoFirst.s.readySeen.has('voice') && videoFirst.s.readySeen.has('video'), true)
  assert.equal(videoFirst.s.announcedSeq, 1)
  assert.equal(videoFirst.aborted, 0)
})

await runCase('active_reannounce_after_connected', async () => {
  const st = createStubSession({ active: true })
  await st.deliver('voice', 'RELAY-A', 'RELAY-B', 1)
  const origVoice = st.s.remote.voice.relay
  const origVideo = st.s.remote.video.relay
  await st.deliver('video', 'RELAY-A', 'RELAY-B', 1)
  assert.equal(st.s.readySeen.has('video'), true)
  assert.equal(st.s.remote.voice.relay, origVoice)
  assert.equal(st.s.remote.video.relay, origVideo)

  await st.deliver('voice', 'NO-SUCH-RELAY', 'RELAY-B', 2)
  assert.equal(st.aborted, 0)
  assert.equal(st.s.stopped, false)
  assert.equal(st.terminals.length, 0)
  assert.equal(st.s.announcedSeq, 1)

  await st.deliver('video', 'RELAY-A', 'RELAY-B', 3)
  assert.equal(st.s.announcedSeq, 3)
  assert.equal(st.s.remote.voice.relay, origVoice)
  assert.equal(st.s.remote.video.relay, origVideo)
})

await runCase('next_call_starts_from_zero', async () => {
  const call1 = createStubSession()
  await call1.deliver('voice', 'RELAY-A', 'RELAY-B', 5)
  assert.equal(call1.s.announcedSeq, 5)
  assert.equal(call1.s.readySeen.has('voice'), true)
  await call1.s.stop(false)

  const call2 = createStubSession()
  assert.equal(call2.s.announcedSeq, 0)
  await call2.deliver('voice', 'RELAY-A', 'RELAY-B', 1)
  assert.equal(call2.s.readySeen.has('voice'), true, 'fresh call must start announcedSeq at 0 and accept seq=1')
  assert.equal(call2.s.announcedSeq, 1)
})

await runCase('async_refresh_higher_seq_finishes_first_lower_seq_no_overwrite', async () => {
  let refreshCalls = 0
  let resolveRefresh1!: () => void
  const refresh1Pending = new Promise<void>(resolve => { resolveRefresh1 = resolve })
  const st = createStubSession({
    routeDomains: ['RELAY-B'],
    refresh: async () => {
      refreshCalls += 1
      if (refreshCalls === 1) {
        await refresh1Pending
        return
      }
      st.s.routeSnapshot = {
        ...st.s.routeSnapshot,
        entries: [node('RELAY-A'), node('RELAY-B')],
      }
    },
  })
  const req1 = st.deliver('voice', 'RELAY-A', 'RELAY-B', 1)
  for (let i = 0; i < 500 && refreshCalls < 1; i++) {
    await new Promise(resolve => setTimeout(resolve, 1))
  }
  assert.equal(refreshCalls, 1, 'seq=1 request must be suspended inside refresh()')

  await st.deliver('video', 'RELAY-A', 'RELAY-B', 2)
  assert.equal(st.s.announcedSeq, 2, 'higher seq=2 must complete first')
  assert.equal(st.s.readySeen.has('video'), true)

  resolveRefresh1()
  await req1
  assert.equal(st.s.announcedSeq, 2, 'resumed lower seq=1 must not overwrite announcedSeq back to 1')
  assert.equal(st.s.readySeen.has('voice'), false, 'resumed lower seq=1 must not mark voice ready')
  assert.equal(st.aborted, 0)
  assert.equal(st.s.mediaStats.rxDecryptFail, 0)
})

const realDateNow = Date.now

await runCase('c1_signature_rejection_followed_by_invalid_ready_preserves_window', async () => {
  const st = createStubSession({ active: true })
  const t0 = 1_800_000_000_000
  Date.now = () => t0
  try {
    await st.deliverFrame({ which: 'voice', seq: 1, headerSeq: 0, at: t0 })
    assert.equal(st.s.readySeen.has('voice'), true)
    Date.now = () => t0 + 100
    const stranger = Wallet.createRandom()
    await st.deliverFrame({ which: 'voice', seq: 2, headerSeq: 1, at: t0 + 100, signer: stranger })
    assert.equal(st.s.own.voice.lastControl, 1, 'invalid signature must not change any receive state')
    assert.equal(st.s.lastRxAt, t0, 'invalid signature must not change any receive state')
    assert.equal(st.s.mediaStats.rxDecryptFail, 0, 'invalid signature must not change any receive state')

    await st.deliverFrame({ which: 'voice', voiceRelay: 'NO-SUCH-RELAY', videoRelay: 'RELAY-B', seq: 2, headerSeq: 1, at: t0 + 100 })
    await st.deliverFrame({ which: 'voice', voiceRelay: 'RELAY-A', videoRelay: 'RELAY-B', seq: 2, headerSeq: 1, at: t0 + 100 })
    assert.equal(
      st.s.announcedSeq,
      2,
      'signature rejection followed by invalid ready must preserve the accepted receive window',
    )
    assert.equal(
      st.s.mediaStats.rxReplayDrop,
      0,
      'signature rejection followed by invalid ready must preserve the accepted receive window',
    )
  } finally {
    Date.now = realDateNow
  }
})

await runCase('c2_direction_or_staleness_and_rejected_controls_preserve_lastRxAt', async () => {
  const st = createStubSession({ active: true })
  let nowMs = 1_800_000_000_000
  Date.now = () => nowMs
  try {
    await st.deliverFrame({ which: 'voice', seq: 1, headerSeq: 0, at: nowMs })
    const baselineRxAt = st.s.lastRxAt
    nowMs += 100
    await st.deliverFrame({ which: 'voice', role: 1, seq: 2, headerSeq: 1, at: nowMs })
    await st.deliverFrame({ which: 'voice', kind: 1, seq: 2, headerSeq: 2, at: nowMs })
    await st.deliverFrame({ which: 'voice', seq: 2, headerSeq: 3, at: nowMs - 60_001 })
    await st.deliverFrame({ which: 'voice', seq: 2, headerSeq: 4, at: nowMs + 5_001 })
    assert.equal(st.s.own.voice.lastControl, 1, 'wrong direction or stale control must be rejected before state mutation')
    assert.equal(st.s.lastRxAt, baselineRxAt, 'wrong direction or stale control must be rejected before state mutation')

    const bPast = createStubSession({ active: true })
    await bPast.deliverFrame({ which: 'voice', seq: 1, headerSeq: 0, at: nowMs - 60_000 })
    assert.equal(bPast.s.announcedSeq, 1, 'at = now - 60000 boundary must remain accepted')
    const bFuture = createStubSession({ active: true })
    await bFuture.deliverFrame({ which: 'voice', seq: 1, headerSeq: 0, at: nowMs + 5_000 })
    assert.equal(bFuture.s.announcedSeq, 1, 'at = now + 5000 boundary must remain accepted')

    nowMs += 2_000
    await st.deliverFrame({ which: 'voice', voiceRelay: 'NO-SUCH-RELAY', videoRelay: 'RELAY-B', seq: 2, headerSeq: 5, at: nowMs })
    assert.equal(
      st.s.lastRxAt,
      baselineRxAt,
      'rejected controls must not refresh the last authenticated receive time',
    )
  } finally {
    Date.now = realDateNow
  }
})

await runCase('c3_1_rejected_ready_must_not_advance_window', async () => {
  const st = createStubSession({ active: true })
  const t0 = 1_800_000_000_000
  Date.now = () => t0
  try {
    await st.deliverFrame({ which: 'voice', seq: 1, headerSeq: 0, at: t0 })
    Date.now = () => t0 + 3_000
    await st.deliverFrame({ which: 'voice', voiceRelay: 'NO-SUCH-RELAY', videoRelay: 'RELAY-B', seq: 2, headerSeq: 1, at: t0 + 3_000 })
    await st.deliverFrame({ which: 'voice', voiceRelay: 'RELAY-A', videoRelay: 'RELAY-B', seq: 2, headerSeq: 1, at: t0 + 3_000 })
    assert.equal(st.s.mediaStats.rxReplayDrop, 0, 'rejected ready must not advance the CVC2 receive window')
    assert.equal(st.s.announcedSeq, 2, 'rejected ready must not advance the CVC2 receive window')
  } finally {
    Date.now = realDateNow
  }
})

await runCase('c3_2_rejected_ready_must_not_advance_lastControl', async () => {
  const st = createStubSession({ active: true })
  const t0 = 1_800_000_000_000
  Date.now = () => t0
  try {
    await st.deliverFrame({ which: 'voice', seq: 1, headerSeq: 0, at: t0 })
    Date.now = () => t0 + 3_000
    await st.deliverFrame({ which: 'voice', voiceRelay: 'NO-SUCH-RELAY', videoRelay: 'RELAY-B', seq: 2, headerSeq: 1, at: t0 + 3_000 })
    assert.equal(st.s.own.voice.lastControl, 1, 'rejected ready must not advance lastControl')
  } finally {
    Date.now = realDateNow
  }
})

await runCase('c3_3_rejected_ready_must_not_refresh_lastRxAt_and_pending_missing', async () => {
  const st = createStubSession({ active: true })
  const t0 = 1_800_000_000_000
  Date.now = () => t0
  try {
    await st.deliverFrame({ which: 'voice', seq: 1, headerSeq: 0, at: t0 })
    Date.now = () => t0 + 3_000
    await st.deliverFrame({ which: 'voice', voiceRelay: 'NO-SUCH-RELAY', videoRelay: 'RELAY-B', seq: 2, headerSeq: 1, at: t0 + 3_000 })
    assert.equal(st.s.lastRxAt, t0, 'rejected ready must not refresh lastRxAt')
    assert.equal(st.terminals.length, 0)

    const pending = createStubSession({ remotePending: true })
    await pending.deliverFrame({ which: 'voice', seq: 1, headerSeq: 0, at: t0 + 3_000 })
    assert.equal(pending.s.own.voice.lastControl, 0, 'rejected ready must not advance lastControl')
    assert.equal(pending.s.readySeen.size, 0)

    const missing = createStubSession({ routeDomains: [] })
    await missing.deliverFrame({ which: 'voice', seq: 1, headerSeq: 0, at: t0 + 3_000 })
    assert.equal(missing.s.own.voice.lastControl, 0, 'rejected ready must not advance lastControl')
    assert.equal(missing.aborted, 1)
    assert.ok(missing.released >= 1)
  } finally {
    Date.now = realDateNow
  }
})

await runCase('c4_1_valid_ready_after_rejected_announcement', async () => {
  const stReady = createStubSession({ active: true })
  await stReady.deliverFrame({ which: 'voice', seq: 1, headerSeq: 0 })
  await stReady.deliverFrame({ which: 'voice', voiceRelay: 'NO-SUCH-RELAY', videoRelay: 'RELAY-B', seq: 2, headerSeq: 1 })
  await stReady.deliverFrame({ which: 'voice', voiceRelay: 'RELAY-A', videoRelay: 'RELAY-B', seq: 2, headerSeq: 2 })
  assert.equal(stReady.s.announcedSeq, 2, 'a valid ready after a rejected announcement must still be accepted')
  assert.equal(stReady.s.own.voice.lastControl, 2, 'a valid ready after a rejected announcement must still be accepted')
})

await runCase('c4_2_valid_end_after_rejected_ready', async () => {
  const stEnd = createStubSession({ active: true })
  await stEnd.deliverFrame({ which: 'voice', seq: 1, headerSeq: 0 })
  await stEnd.deliverFrame({ which: 'voice', voiceRelay: 'NO-SUCH-RELAY', videoRelay: 'RELAY-B', seq: 2, headerSeq: 1 })
  await stEnd.deliverFrame({ which: 'voice', type: 'voice_end_v1', seq: 2, headerSeq: 2 })
  assert.deepEqual(
    stEnd.terminals,
    ['authenticated_peer_end'],
    'a valid authenticated end after a rejected ready must terminate exactly once',
  )
})

await runCase('d1_d3_window_eligibility_and_64_boundary', async () => {
  const win = new VoiceV4ReceiveWindow() as VoiceV4ReceiveWindow & { canAccept?: (seq: number) => boolean }
  if (typeof win.canAccept === 'function') {
    assert.equal(win.canAccept(5), true, 'window eligibility check must not mutate receive state')
    assert.equal(win.canAccept(5), true, 'window eligibility check must not mutate receive state')
    assert.equal(win.accept(5), true, 'window eligibility check must not mutate receive state')
    assert.equal(win.canAccept(5), false, 'window eligibility check must not mutate receive state')
  }
  const bound = new VoiceV4ReceiveWindow() as VoiceV4ReceiveWindow & { canAccept?: (seq: number) => boolean }
  assert.equal(bound.accept(63), true, 'receive window must preserve its exact 64-position boundary')
  assert.equal(bound.accept(0), true, 'receive window must preserve its exact 64-position boundary')
  assert.equal(bound.accept(64), true, 'receive window must preserve its exact 64-position boundary')
  assert.equal(bound.accept(0), false, 'receive window must preserve its exact 64-position boundary')
  assert.equal(bound.accept(1), true, 'receive window must preserve its exact 64-position boundary')
  assert.equal(bound.accept(0xffffffff), false, 'receive window must preserve its exact 64-position boundary')
  if (typeof bound.canAccept === 'function') {
    assert.equal(bound.canAccept(0), false, 'receive window must preserve its exact 64-position boundary')
    assert.equal(bound.canAccept(2), true, 'receive window must preserve its exact 64-position boundary')
    assert.equal(bound.canAccept(2), true, 'receive window must preserve its exact 64-position boundary')
    assert.equal(bound.canAccept(0xffffffff), false, 'receive window must preserve its exact 64-position boundary')
  }
})

await runCase('d6_stale_ready_candidate_must_not_mutate_relay_or_readiness', async () => {
  let refreshCalls = 0
  let releaseRefresh!: () => void
  const refreshPending = new Promise<void>(resolve => { releaseRefresh = resolve })
  const st = createStubSession({
    active: true,
    routeDomains: ['RELAY-B'],
    refresh: async () => {
      refreshCalls += 1
      if (refreshCalls === 1) await refreshPending
    },
  })
  st.s.setupScope = st.scope
  const req1 = st.deliverFrame({ which: 'voice', voiceRelay: 'RELAY-A', videoRelay: 'RELAY-B', seq: 1, headerSeq: 0 })
  for (let i = 0; i < 500 && refreshCalls < 1; i++) await new Promise(r => setTimeout(r, 1))
  assert.equal(refreshCalls, 1)

  await st.deliverFrame({ which: 'voice', kind: 0, seq: 1, headerSeq: 0, data: new Uint8Array([1, 2, 3, 4]) })
  st.s.routeSnapshot = { ...st.s.routeSnapshot, entries: [node('RELAY-A'), node('RELAY-B')] }
  releaseRefresh()
  await req1

  assert.equal(st.emitted.length, 1, 'stale ready candidate must not mutate relay or readiness state')
  assert.equal(st.s.remote.voice.relay, null, 'stale ready candidate must not mutate relay or readiness state')
  assert.equal(st.s.readySeen.has('voice'), false, 'stale ready candidate must not mutate relay or readiness state')
  assert.equal(st.s.announcedSeq, 0, 'stale ready candidate must not mutate relay or readiness state')
})

await runCase('d7_superseded_stream_must_not_commit_ready_result', async () => {
  let refreshCalls = 0
  let releaseRefresh!: () => void
  const refreshPending = new Promise<void>(resolve => { releaseRefresh = resolve })
  const st = createStubSession({
    routeDomains: ['RELAY-B'],
    refresh: async () => {
      refreshCalls += 1
      await refreshPending
    },
  })
  const origStream = st.s.own.voice.abort
  const req1 = st.deliverFrame({ which: 'voice', voiceRelay: 'RELAY-A', videoRelay: 'RELAY-B', seq: 1, headerSeq: 0, stream: origStream })
  for (let i = 0; i < 500 && refreshCalls < 1; i++) await new Promise(r => setTimeout(r, 1))
  assert.equal(refreshCalls, 1)

  origStream.abort()
  st.s.own.voice.abort = new AbortController()
  st.s.routeSnapshot = { ...st.s.routeSnapshot, entries: [node('RELAY-A'), node('RELAY-B')] }
  releaseRefresh()
  await req1

  assert.equal(st.s.readySeen.has('voice'), false, 'superseded stream must not commit a ready result')
  assert.equal(st.s.own.voice.lastControl, 0, 'superseded stream must not commit a ready result')
  assert.equal(st.s.remote.voice.relay, null, 'superseded stream must not commit a ready result')
})

await runCase('d12_authenticated_end_must_not_wait_for_pending_ready_refresh', async () => {
  let refreshCalls = 0
  let releaseRefresh!: () => void
  const refreshPending = new Promise<void>(resolve => { releaseRefresh = resolve })
  const st = createStubSession({
    routeDomains: ['RELAY-B'],
    refresh: async () => {
      refreshCalls += 1
      await refreshPending
    },
  })
  const req1 = st.deliverFrame({ which: 'voice', voiceRelay: 'RELAY-A', videoRelay: 'RELAY-B', seq: 1, headerSeq: 0 })
  for (let i = 0; i < 500 && refreshCalls < 1; i++) await new Promise(r => setTimeout(r, 1))
  assert.equal(refreshCalls, 1)

  try {
    await st.deliverFrame({ which: 'voice', type: 'voice_end_v1', seq: 1, headerSeq: 1 })
    assert.deepEqual(st.terminals, ['authenticated_peer_end'], 'authenticated end must not wait for a pending ready refresh')
    assert.equal(st.s.stopped, true, 'authenticated end must not wait for a pending ready refresh')
  } finally {
    releaseRefresh()
    await req1
  }
})

await runCase('d14_new_call_must_not_inherit_receive_state_or_late_callbacks', async () => {
  let refreshCalls = 0
  let releaseLate!: () => void
  const latePending = new Promise<void>(resolve => { releaseLate = resolve })
  const call1 = createStubSession({
    routeDomains: ['RELAY-B'],
    refresh: async () => {
      refreshCalls += 1
      await latePending
    },
  })
  const pendingReq = call1.deliverFrame({ which: 'voice', seq: 5, headerSeq: 5 })
  for (let i = 0; i < 500 && refreshCalls < 1; i++) await new Promise(r => setTimeout(r, 1))
  await call1.s.stop(false)

  const call2 = createStubSession()
  call1.s.routeSnapshot = { ...call1.s.routeSnapshot, entries: [node('RELAY-A'), node('RELAY-B')] }
  releaseLate()
  await pendingReq

  assert.equal(call2.s.announcedSeq, 0, 'a new call must not inherit receive state or late callbacks')
  assert.equal(call2.s.own.voice.lastControl, 0, 'a new call must not inherit receive state or late callbacks')
  assert.equal(call2.s.readySeen.size, 0, 'a new call must not inherit receive state or late callbacks')
  assert.equal(call2.s.own.voice.window.accept(0), true, 'a new call must not inherit receive state or late callbacks')
})

function pauseNextAnnounce(ss: Record<string, any>) {
  const origAnnounce = ss.announce.bind(ss)
  let intercept = true
  let resume!: () => void
  let markPaused!: () => void
  const paused = new Promise<void>(resolve => { markPaused = resolve })
  ss.announce = (...args: unknown[]) => {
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

await runCase('b1_post_announce_superseded_control_seq_with_aborted_scope', async () => {
  const st = createStubSession()
  const gate = pauseNextAnnounce(st.s)
  const req1 = st.deliverFrame({ which: 'voice', voiceRelay: 'RELAY-A', videoRelay: 'RELAY-B', seq: 1, headerSeq: 0 })
  await gate.paused

  await st.deliverFrame({ which: 'voice', voiceRelay: 'RELAY-A', videoRelay: 'RELAY-B', seq: 2, headerSeq: 1 })
  assert.equal(st.s.own.voice.lastControl, 2)
  assert.equal(st.s.announcedSeq, 2)

  let inObsoleteCallback = false
  let obsoleteCleanupCalls = 0
  const origBeginSetup = st.s.beginSetup.bind(st.s)
  const origFailSetup = st.s.failSetup.bind(st.s)
  st.s.beginSetup = () => {
    if (inObsoleteCallback) obsoleteCleanupCalls += 1
    return origBeginSetup()
  }
  st.s.failSetup = (cause?: unknown) => {
    if (inObsoleteCallback) obsoleteCleanupCalls += 1
    return origFailSetup(cause)
  }

  inObsoleteCallback = true
  gate.resume()
  void Promise.resolve().then(() => { inObsoleteCallback = false })
  st.scope.abort()
  await req1

  assert.equal(obsoleteCleanupCalls, 0, 'obsolete ready must not initiate setup cleanup')
  assert.equal(st.s.own.voice.lastControl, 2, 'obsolete ready must not initiate setup cleanup')
  assert.equal(st.s.announcedSeq, 2, 'obsolete ready must not initiate setup cleanup')
  await Promise.resolve()
  await Promise.resolve()
  await st.s.stop(false)
})

await runCase('b2_post_announce_cross_channel_higher_announced_seq_with_aborted_scope', async () => {
  const st = createStubSession()
  const gate = pauseNextAnnounce(st.s)
  const req1 = st.deliverFrame({ which: 'voice', voiceRelay: 'RELAY-A', videoRelay: 'RELAY-B', seq: 1, headerSeq: 0 })
  await gate.paused

  // Deliver higher seq=2 on video channel so voice.lastControl stays 0 while announcedSeq becomes 2.
  await st.deliverFrame({ which: 'video', voiceRelay: 'RELAY-A', videoRelay: 'RELAY-B', seq: 2, headerSeq: 0 })
  assert.equal(st.s.own.voice.lastControl, 0)
  assert.equal(st.s.announcedSeq, 2)

  let inObsoleteCallback = false
  let obsoleteCleanupCalls = 0
  const origBeginSetup = st.s.beginSetup.bind(st.s)
  const origFailSetup = st.s.failSetup.bind(st.s)
  st.s.beginSetup = () => {
    if (inObsoleteCallback) obsoleteCleanupCalls += 1
    return origBeginSetup()
  }
  st.s.failSetup = (cause?: unknown) => {
    if (inObsoleteCallback) obsoleteCleanupCalls += 1
    return origFailSetup(cause)
  }

  inObsoleteCallback = true
  gate.resume()
  void Promise.resolve().then(() => { inObsoleteCallback = false })
  st.scope.abort()
  await req1

  assert.equal(obsoleteCleanupCalls, 0, 'obsolete ready must not initiate setup cleanup')
  assert.equal(st.s.own.voice.lastControl, 0)
  assert.equal(st.s.announcedSeq, 2)
  assert.equal(st.s.readySeen.has('voice'), false)
  assert.equal(st.s.readySeen.has('video'), true)
  await Promise.resolve()
  await Promise.resolve()
  await st.s.stop(false)
})

await runCase('normal_dual_channel_same_seq_ready_activates_once', async () => {
  const st = createStubSession()
  let emitActiveCalls = 0
  st.s.emitActive = () => { emitActiveCalls += 1 }
  st.s.own.voice.ready = true
  st.s.own.video.ready = true
  st.s.readyProbe = async () => true

  await st.deliver('voice', 'RELAY-A', 'RELAY-B', 1)
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(st.s.active, false)
  assert.equal(emitActiveCalls, 0)

  await st.deliver('video', 'RELAY-A', 'RELAY-B', 1)
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(st.s.active, true)
  assert.equal(emitActiveCalls, 1)
  assert.equal(st.aborted, 0)
  await st.s.stop(false)
})

console.log(`ready announce seq summary: ${passedCount}/${passedCount + failures.length} passed, ${failures.length} failed`)
if (failures.length > 0) {
  throw failures[0].err
}
console.log('ready announce same-seq control: ok')
