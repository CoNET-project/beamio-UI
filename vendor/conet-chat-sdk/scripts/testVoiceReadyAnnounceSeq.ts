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
let aborted = 0
const scope = { current: () => true, abort: () => { aborted += 1 }, deadline }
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
console.log('ready announce same-seq control: ok')
