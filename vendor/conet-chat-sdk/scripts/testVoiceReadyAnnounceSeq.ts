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
  ss.deadline = localDeadline
  ss.lifetime = new AbortController()
  ss.stopped = false
  ss.active = Boolean(opts?.active)
  ss.readySeen = new Set<string>()
  ss.lastRxAt = Date.now()
  ss.emit = () => {}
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
  async function sendReady(which: 'voice' | 'video', voiceRelay: string, videoRelay: string, seq: number) {
    const unsigned = {
      type: 'voice_channel_ready_v3',
      callId,
      sessionId,
      from: localCaller.address.toLowerCase(),
      at: Date.now(),
      seq,
      voiceRelay,
      videoRelay,
    }
    const text = [
      'CoNET voice_frame_v2',
      `type:${unsigned.type}`,
      `callId:${callId}`,
      `sessionId:${sessionId}`,
      `from:${unsigned.from}`,
      `at:${unsigned.at}`,
      `seq:${seq}`,
      `voiceRelay:${voiceRelay}`,
      `videoRelay:${videoRelay}`,
    ].join('\n')
    const sig = await localCaller.signMessage(text)
    const data = new TextEncoder().encode(JSON.stringify({ ...unsigned, sig }))
    const ownCh = ss.own[which].wire
    const literal = await sealVoiceV4Chunk({
      sid: ownCh.sid,
      key: base64ToBytes(ownCh.key),
      wk: base64ToBytes(ownCh.wk),
      kind: 2,
      role: 0,
      seq: localSealSeq++,
      captureMs: Date.now(),
      frameId: 0,
      data,
    })
    await ss.receive(which, b64(literal.slice(36)), ss.own[which].abort)
  }
  return {
    s: ss,
    deliver: sendReady,
    get aborted() { return localAborted },
    get released() { return localReleased },
    scopeAc: localAc,
    terminals,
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

console.log(`ready announce seq summary: ${passedCount}/${passedCount + failures.length} passed, ${failures.length} failed`)
if (failures.length > 0) {
  throw failures[0].err
}
console.log('ready announce same-seq control: ok')
