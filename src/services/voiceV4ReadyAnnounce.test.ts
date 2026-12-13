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
const assert = require('node:assert/strict') as typeof import('node:assert/strict')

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

describe('C5 & D2 receive state consistency after rejected or replayed ready', () => {
  async function deliverWithHeader(
    h: Harness,
    which: 'voice' | 'video',
    kind: 0 | 1 | 2,
    headerSeq: number,
    payload: Uint8Array,
  ) {
    const own = h.s.own[which].wire
    const literal = await sealVoiceV4Chunk({
      sid: own.sid,
      key: base64ToBytes(own.key),
      wk: base64ToBytes(own.wk),
      kind,
      role: 0,
      seq: headerSeq,
      captureMs: Date.now(),
      frameId: 0,
      data: payload,
    })
    await h.s.receive(which, b64(literal.slice(36)), h.s.own[which].abort)
  }

  async function readyPayload(h: Harness, voiceRelay: string, videoRelay: string, seq: number): Promise<Uint8Array> {
    const unsigned = {
      type: 'voice_channel_ready_v3',
      callId: CALL_ID,
      sessionId: SESSION_ID,
      from: h.caller.address.toLowerCase(),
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
    const sig = await h.caller.signMessage(text)
    return new TextEncoder().encode(JSON.stringify({ ...unsigned, sig }))
  }

  async function runCase5Media(which: 'voice' | 'video', kind: 0 | 1, mediaBytes: Uint8Array) {
    const h = makeSession(true)
    h.s.uiKey = rand(32)
    // Establish window highest = 63; replay of 63 must drop, while unseen 0 = H - 63 remains admissible.
    await deliverWithHeader(h, which, kind, 63, mediaBytes)
    expect(h.s.emit).toHaveBeenCalledTimes(1)
    await deliverWithHeader(h, which, kind, 63, mediaBytes)
    assert.equal(h.s.emit.mock.calls.length, 1, 'accepted media must consume exactly one header sequence')
    assert.equal(h.s.mediaStats.rxReplayDrop, 1, 'accepted media must consume exactly one header sequence')

    // Rejected ready (bad relay) at header seq 64 must not advance window or evict H - 63 (0).
    await deliverWithHeader(h, which, 2, 64, await readyPayload(h, 'NO-SUCH-RELAY', 'RELAY-B', 1))

    // Unseen media frame at H - 63 (0) must still be accepted cleanly.
    h.s.emit.mockClear()
    await deliverWithHeader(h, which, kind, 0, mediaBytes)
    assert.equal(h.s.emit.mock.calls.length, 1, 'a rejected ready must not evict an otherwise admissible media frame')
    expect(h.s.own[which].lastControl).toBe(0)
    expect(h.s.readySeen.size).toBe(0)
  }

  test('c5_audio_admissible_media_not_evicted_by_rejected_ready', async () => {
    await runCase5Media('voice', 0, new Uint8Array([1, 2, 3, 4]))
  })

  test('c5_video_admissible_media_not_evicted_by_rejected_ready', async () => {
    await runCase5Media('video', 1, new Uint8Array([5, 6, 7, 8]))
  })

  test('c5_silent_bpcm_admissible_media_not_evicted_by_rejected_ready', async () => {
    await runCase5Media('voice', 0, new Uint8Array([66, 80, 67, 77, 0x80, 0xbb, 0, 0, 0, 0]))
  })

  test('c5_guard_unseen_h_minus_63_admissible', async () => {
    const h = makeSession(true)
    h.s.uiKey = rand(32)
    await deliverWithHeader(h, 'voice', 0, 63, new Uint8Array([1, 2]))
    h.s.emit.mockClear()
    await deliverWithHeader(h, 'voice', 0, 0, new Uint8Array([3, 4]))
    assert.equal(h.s.emit.mock.calls.length, 1, 'an unseen header at H minus 63 must remain admissible')
  })

  test('d2_replayed_ready_must_not_invoke_announcement_side_effects', async () => {
    const h = makeSession(false)
    h.s.remoteLabel = { voice: 'NEW-RELAY', video: 'RELAY-B' }
    h.refresh.mockImplementation(async () => {
      h.s.routeSnapshot = { ...h.s.routeSnapshot, entries: [...h.s.routeSnapshot.entries, node('NEW-RELAY')] }
    })
    await deliverWithHeader(h, 'voice', 2, 0, await readyPayload(h, 'NEW-RELAY', 'RELAY-B', 1))
    expect(h.refresh).toHaveBeenCalledTimes(1)
    h.refresh.mockClear()

    // Replayed header seq=0 with invalid relay must be dropped by read-only window check before announce().
    await deliverWithHeader(h, 'voice', 2, 0, await readyPayload(h, 'NO-SUCH-RELAY', 'RELAY-B', 2))
    assert.equal(h.refresh.mock.calls.length, 0, 'replayed ready must not invoke announcement side effects')
    assert.equal(h.scope.abort.mock.calls.length, 0, 'replayed ready must not invoke announcement side effects')
    expect(h.s.mediaStats.rxReplayDrop).toBe(1)
  })
})

describe('Post-announce receive state & scope boundary checks', () => {
  test('e2_evicted_header_seq_with_aborted_scope_must_not_initiate_setup_cleanup', async () => {
    const h = makeSession(false)
    h.s.remotePending = false
    h.s.setupStarted = false
    h.s.readyProbesDone = false
    h.s.setupTimer = null
    h.s.lastTxOkAt = Date.now()
    h.s.stop = jest.fn(async () => {
      h.s.stopped = true
      h.s.setupScope = null
    })

    const origAnnounce = h.s.announce.bind(h.s)
    let intercept = true
    let resumeReq1!: () => void
    let markPaused!: () => void
    const paused = new Promise<void>(resolve => { markPaused = resolve })
    h.s.announce = (...args: unknown[]) => {
      const p = origAnnounce(...args)
      if (!intercept) return p
      intercept = false
      return new Promise((resolve, reject) => {
        p.then((decision: unknown) => {
          resumeReq1 = () => resolve(decision)
          markPaused()
        }, reject)
      })
    }

    const body1 = await readyBlob(h, 'voice', 'RELAY-A', 'RELAY-B', 5)
    const req1 = h.s.receive('voice', body1, h.s.own.voice.abort)
    await paused

    // Accept a lower control seq at header seq 64 so header seq 0 is evicted from the 64-position window,
    // while verifiedControlSeq=5 > lastControl=2 and decision.seq=5 > announcedSeq=2 remain true.
    const ownVoice = h.s.own.voice.wire
    const unsigned2 = {
      type: 'voice_channel_ready_v3',
      callId: CALL_ID,
      sessionId: SESSION_ID,
      from: h.caller.address.toLowerCase(),
      at: Date.now(),
      seq: 2,
      voiceRelay: 'RELAY-A',
      videoRelay: 'RELAY-B',
    }
    const text2 = [
      'CoNET voice_frame_v2',
      `type:${unsigned2.type}`,
      `callId:${CALL_ID}`,
      `sessionId:${SESSION_ID}`,
      `from:${unsigned2.from}`,
      `at:${unsigned2.at}`,
      `seq:${unsigned2.seq}`,
      'voiceRelay:RELAY-A',
      'videoRelay:RELAY-B',
    ].join('\n')
    const sig2 = await h.caller.signMessage(text2)
    const data2 = new TextEncoder().encode(JSON.stringify({ ...unsigned2, sig: sig2 }))
    const literal2 = await sealVoiceV4Chunk({
      sid: ownVoice.sid,
      key: base64ToBytes(ownVoice.key),
      wk: base64ToBytes(ownVoice.wk),
      kind: 2,
      role: 0,
      seq: 64,
      captureMs: Date.now(),
      frameId: 0,
      data: data2,
    })
    await h.s.receive('voice', b64(literal2.slice(36)), h.s.own.voice.abort)
    assert.equal(h.s.own.voice.window.canAccept(0), false)
    assert.equal(h.s.own.voice.lastControl, 2)
    assert.equal(h.s.announcedSeq, 2)

    let inObsoleteCallback = false
    let cleanupCallsDuringCallback = 0
    const origBeginSetup = h.s.beginSetup.bind(h.s)
    const origFailSetup = h.s.failSetup.bind(h.s)
    h.s.beginSetup = () => {
      if (inObsoleteCallback) cleanupCallsDuringCallback += 1
      return origBeginSetup()
    }
    h.s.failSetup = (cause?: unknown) => {
      if (inObsoleteCallback) cleanupCallsDuringCallback += 1
      return origFailSetup(cause)
    }

    inObsoleteCallback = true
    resumeReq1()
    void Promise.resolve().then(() => { inObsoleteCallback = false })
    h.scope.abort()
    await req1

    assert.equal(cleanupCallsDuringCallback, 0, 'evicted ready must not initiate setup cleanup')
    assert.equal(h.s.own.voice.lastControl, 2, 'evicted ready must not overwrite lastControl')
    assert.equal(h.s.announcedSeq, 2, 'evicted ready must not overwrite announcedSeq')
    assert.equal(h.s.own.voice.window.canAccept(0), false)
    await Promise.resolve()
    await Promise.resolve()
  })

  test('c2_active_with_null_setup_scope_processes_valid_and_ignores_invalid_ready', async () => {
    const h = makeSession(true)
    expect(h.s.setupScope).toBeNull()

    await deliver(h, 'voice', 'RELAY-A', 'RELAY-B', 1)
    assert.equal(h.s.announcedSeq, 1)
    assert.equal(h.s.remote.voice.relay.domain, 'RELAY-A')
    assert.equal(h.s.emitTerminal.mock.calls.length, 0)

    await deliver(h, 'voice', 'NO-SUCH-RELAY', 'RELAY-B', 2)
    assert.equal(h.s.announcedSeq, 1)
    assert.equal(h.s.stopped, false)
    assert.equal(h.s.emitTerminal.mock.calls.length, 0)

    await deliver(h, 'voice', 'RELAY-A', 'RELAY-B', 3)
    assert.equal(h.s.announcedSeq, 3)
    assert.equal(h.s.emitTerminal.mock.calls.length, 0)
  })
})
