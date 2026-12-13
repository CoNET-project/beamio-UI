/** @jest-environment node */
/**
 * B6 r6 §14.3–14.5: ready relay announcements in VoiceV4Session.receive().
 * Drives the real receive() with a tree-internal node table and refresh stub (no external SI sources).
 */
import { webcrypto } from 'crypto'
import { Wallet } from 'ethers'

// The vendored media code reads the global WebCrypto at module load (as voiceV4RuntimeInterop does).
if (!(globalThis as { crypto?: unknown }).crypto) (globalThis as { crypto?: unknown }).crypto = webcrypto
const { VoiceV4Session } = require("../../vendor/conet-chat-sdk/dist/worker/voice-v4-session.js") as typeof import("../../vendor/conet-chat-sdk/src/worker/voice-v4-session")
const { VoiceV4ReceiveWindow, sealVoiceV4Chunk } = require("../../vendor/conet-chat-sdk/dist/voice-v4-media.js") as typeof import("../../vendor/conet-chat-sdk/src/voice-v4-media")
const { base64ToBytes } = require("../../vendor/conet-chat-sdk/dist/voice-channel-v2.js") as typeof import("../../vendor/conet-chat-sdk/src/voice-channel-v2")

const rand = (n: number): Uint8Array => webcrypto.getRandomValues(new Uint8Array(n))
const hex16 = (): string => Buffer.from(rand(16)).toString('hex')
const b64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64')
const node = (domain: string) => ({ domain, armoredPublicKey: '', entryPgpKey: '' }) as never

const CALL_ID = hex16()
const SESSION_ID = hex16()

type Harness = {
  s: Record<string, any>
  caller: Wallet
  scope: { signal: AbortSignal; current: () => boolean; abort: jest.Mock; release: jest.Mock; deadline: number }
  refresh: jest.Mock
  sealSeq: number
}

function makeSession(active: boolean): Harness {
  const callee = Wallet.createRandom()
  const caller = Wallet.createRandom()
  const s = Object.create(VoiceV4Session.prototype) as Record<string, any>
  const deadline = Date.now() + 60_000
  const wire = (): Record<string, unknown> => ({
    sid: hex16(), key: b64(rand(32)), wk: b64(rand(32)), listens: {},
  })
  const own = () => ({
    wire: wire(), signedRelays: [], relay: node('MY-RELAY'), abort: new AbortController(),
    ready: false, window: new VoiceV4ReceiveWindow(), lastControl: 0,
  })
  const remote = () => ({ sid: hex16(), key: rand(32), wk: rand(32), relay: null, seq: 0, controlSeq: 0 })
  s.cfg = { v: 4, callId: CALL_ID, sessionId: SESSION_ID, self: callee.address.toLowerCase(),
    peer: caller.address.toLowerCase(), role: 'callee', setupDeadline: deadline, uiKey: b64(rand(32)) }
  s.deadline = deadline
  s.lifetime = new AbortController()
  s.stopped = false
  s.active = active
  s.readySeen = new Set<string>()
  s.lastRxAt = Date.now()
  s.emit = jest.fn()
  s.emitTerminal = jest.fn()
  s.own = { voice: own(), video: own() }
  s.remote = { voice: remote(), video: remote() }
  s.routeSnapshot = { entries: [node('RELAY-A'), node('RELAY-B')], blockNumber: 1, blockHash: '0x', revoked: new AbortController().signal }
  s.excludedDomains = new Set(['mailbox-x'])
  s.announcedSeq = 0
  // R3-P1: the relays the peer announced (keyID labels of its relayArmor in the signed offer or accept).
  s.remoteLabel = { voice: 'RELAY-A', video: 'RELAY-B' }
  const scopeAc = new AbortController()
  const scope = {
    signal: scopeAc.signal,
    current: () => !scopeAc.signal.aborted,
    abort: jest.fn(() => scopeAc.abort()),
    release: jest.fn(),
    deadline,
  }
  s.setupScope = active ? null : scope
  s.mediaStats = { rxDecryptFail: 0, rxReplayDrop: 0, txOk: 0, txFail: 0, txRetry: 0 }
  s.readyProbe = jest.fn(() => new Promise<boolean>(() => {}))
  const refresh = jest.fn(async () => undefined)
  s.refresh = refresh
  return { s, caller, scope, refresh, sealSeq: 0 }
}

/** A ready frame as the peer seals it on our own voice or video channel (CVC2 kind 2, role 0). */
async function readyBlob(h: Harness, which: 'voice' | 'video', voiceRelay: string, videoRelay: string, seq: number): Promise<string> {
  const unsigned = { type: 'voice_channel_ready_v3', callId: CALL_ID, sessionId: SESSION_ID,
    from: h.caller.address.toLowerCase(), at: Date.now(), seq, voiceRelay, videoRelay }
  const text = ['CoNET voice_frame_v2', `type:${unsigned.type}`, `callId:${CALL_ID}`, `sessionId:${SESSION_ID}`,
    `from:${unsigned.from}`, `at:${unsigned.at}`, `seq:${seq}`, `voiceRelay:${voiceRelay}`, `videoRelay:${videoRelay}`].join('\n')
  const sig = await h.caller.signMessage(text)
  const data = new TextEncoder().encode(JSON.stringify({ ...unsigned, sig }))
  const own = h.s.own[which].wire
  // The literal is magic(4) + locator(16) + mac(16) + blob; receive() gets the blob (the transport strips the literal header).
  const literal = await sealVoiceV4Chunk({ sid: own.sid, key: base64ToBytes(own.key), wk: base64ToBytes(own.wk),
    kind: 2, role: 0, seq: h.sealSeq++, captureMs: Date.now(), frameId: 0, data })
  return b64(literal.slice(36))
}

async function deliver(h: Harness, which: 'voice' | 'video', voiceRelay: string, videoRelay: string, seq: number) {
  const body = await readyBlob(h, which, voiceRelay, videoRelay, seq)
  await h.s.receive(which, body, h.s.own[which].abort)
}

describe('B6 ready relay announcement (§14.3–14.5)', () => {
  test('b6_invalid_announce_fails_setup_immediately: a relay other than the announced one aborts the setup deadline', async () => {
    const h = makeSession(false)
    await deliver(h, 'voice', 'NO-SUCH-RELAY', 'RELAY-B', 1)
    // R3-P1: the mismatch is decided against the announced keyID alone; no table refresh is needed.
    expect(h.refresh).not.toHaveBeenCalled()
    expect(h.scope.abort).toHaveBeenCalledTimes(1)
    expect(h.s.remote.voice.relay).toBeNull()
    expect(h.s.readySeen.size).toBe(0)
    expect(h.s.emitTerminal).not.toHaveBeenCalled()
  })

  test('b6_invalid_reannounce_ignored_when_active: keeps the adopted relay and does not fail', async () => {
    const h = makeSession(true)
    await deliver(h, 'voice', 'RELAY-A', 'RELAY-B', 1)
    expect(h.s.remote.voice.relay.domain).toBe('RELAY-A')
    h.s.setupScope = h.scope
    await deliver(h, 'voice', 'NO-SUCH-RELAY', 'RELAY-B', 2)
    expect(h.s.remote.voice.relay.domain).toBe('RELAY-A')
    expect(h.scope.abort).not.toHaveBeenCalled()
    expect(h.s.emitTerminal).not.toHaveBeenCalled()
  })

  test('r3p1_ready_relay_must_equal_the_announced_keyid: known nodes in the wrong place are an invalid announcement', async () => {
    const h = makeSession(false)
    await deliver(h, 'voice', 'RELAY-B', 'RELAY-A', 1)
    expect(h.scope.abort).toHaveBeenCalledTimes(1)
    expect(h.s.remote.voice.relay).toBeNull()
    expect(h.s.readySeen.size).toBe(0)
  })

  test('r3p1_ready_equal_to_the_announced_keyid_is_adopted_case_insensitively', async () => {
    const h = makeSession(false)
    await deliver(h, 'voice', 'RELAY-A', 'RELAY-B', 1)
    expect(h.scope.abort).not.toHaveBeenCalled()
    expect(h.s.remote.voice.relay.domain).toBe('RELAY-A')
    expect(h.s.remote.video.relay.domain).toBe('RELAY-B')
    expect(h.s.readySeen.size).toBe(1)
  })

  test('b6_valid_reannounce_never_rewrites_the_handle (D546 F7): a later ready naming other relays is ignored', async () => {
    const h = makeSession(true)
    await deliver(h, 'voice', 'RELAY-A', 'RELAY-B', 1)
    expect(h.s.remote.voice.relay.domain).toBe('RELAY-A')
    expect(h.s.remote.video.relay.domain).toBe('RELAY-B')
    await deliver(h, 'voice', 'RELAY-B', 'RELAY-A', 2)
    expect(h.s.remote.voice.relay.domain).toBe('RELAY-A')
    expect(h.s.remote.video.relay.domain).toBe('RELAY-B')
    expect(h.s.emitTerminal).not.toHaveBeenCalled()
  })

  test('b6_refresh_once_counts_in_setup_deadline: one refresh inside the setup scope, then the relay is accepted', async () => {
    const h = makeSession(false)
    h.s.remoteLabel = { voice: 'NEW-RELAY', video: 'RELAY-B' }
    h.refresh.mockImplementation(async () => {
      h.s.routeSnapshot = { ...h.s.routeSnapshot, entries: [...h.s.routeSnapshot.entries, node('NEW-RELAY')] }
    })
    await deliver(h, 'voice', 'NEW-RELAY', 'RELAY-B', 1)
    expect(h.refresh).toHaveBeenCalledTimes(1)
    expect(h.refresh).toHaveBeenCalledWith(h.scope)
    expect(h.scope.abort).not.toHaveBeenCalled()
    expect(h.s.remote.voice.relay.domain).toBe('NEW-RELAY')
    expect(h.s.remote.video.relay.domain).toBe('RELAY-B')
  })

  test('b6_bad_label_silently_dropped: a malformed label is not authenticated, so no refresh and no failure', async () => {
    const h = makeSession(false)
    await deliver(h, 'voice', 'bad label', 'RELAY-B', 1)
    expect(h.refresh).not.toHaveBeenCalled()
    expect(h.scope.abort).not.toHaveBeenCalled()
    expect(h.s.remote.voice.relay).toBeNull()
    expect(h.s.readySeen.size).toBe(0)
  })
})
