// r8 session harness: a real VoiceV4Session prototype instance (fields set by hand, as the other session scripts do),
// a virtual clock with fake timers, the transport boundary (sendTo) recorded instead of sent, and peer frames sealed
// with the shared wire fixture (wire/r2/fixture-r2.json). Relay HTTP and the relay encryption are not run.
// Environment (required, no default path): BEAMIO_VOICE_R8_FIXTURE = absolute path of wire/r2/fixture-r2.json.
import { webcrypto } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { VoiceV4Session } from '../src/worker/voice-v4-session.ts'
import { VoiceV4ReceiveWindow, sealVoiceV4Chunk, openVoiceV4Blob } from '../src/voice-v4-media.ts'
import { aesEncryptV1, aesDecryptV1, base64ToBytes } from '../src/voice-channel-v2.ts'
import { buildMediaCapsV1 } from '../src/voice-media-caps.ts'

if (!(globalThis as { crypto?: unknown }).crypto) (globalThis as { crypto?: unknown }).crypto = webcrypto

/** Reads a required R8 path variable. Unset or empty exits with a message; there is no default path. */
export function requireR8Env(name: string): string {
	const v = process.env[name]
	if (!v) {
		console.error(`${name} is not set. See the header comment of the script for its meaning; no default path is used.`)
		process.exit(2)
	}
	return v
}
export const FIXTURE_PATH = requireR8Env('BEAMIO_VOICE_R8_FIXTURE')
const FX = JSON.parse(readFileSync(FIXTURE_PATH, 'utf8'))
/** Values not in fixture-r2.json (callId, sessionId, the two addresses): decrypted from the iOS trace caps (see fixture-web.json). */
export const CALL_ID = 'a1'.repeat(16)
export const SESSION_ID = 'b2'.repeat(16)
export const CALLER = '0x19e7e376e7c213b7e7e7e46cc70a5dd086daff2a'
export const CALLEE = '0x1563915e194d8cfba1943570603f7606a3115508'
export const CALLER_MEDIA = FX.cvc2_caller_media as { sid: string; key: string; wk: string }
export const CALLEE_CAPS = FX.cvc2_callee_caps_reply as { sid: string; key: string; wk: string }
export const CAPS_ONLY = FX.cvc2_caps_only as { sid: string; key: string; wk: string }
export const UI_KEY = new Uint8Array(32).fill(7)
export const BASE_MS = 1796256002000 // the iOS trace's first sendVnow

export const clock = { t: BASE_MS }
Date.now = () => clock.t

type Timer = { at: number; seq: number; fn: () => void; live: boolean }
const timers: Timer[] = []
let timerSeq = 0
;(globalThis as { setTimeout: unknown }).setTimeout = (fn: () => void, ms = 0) => {
  const t: Timer = { at: clock.t + Math.max(0, ms), seq: timerSeq++, fn, live: true }
  timers.push(t)
  return t
}
;(globalThis as { clearTimeout: unknown }).clearTimeout = (t: Timer | undefined) => { if (t) t.live = false }

export const flush = () => new Promise<void>((r) => setImmediate(r))

/** Runs due fake timers in order up to `target`, then sets the clock to `target`. */
export async function runTo(target: number): Promise<void> {
  for (;;) {
    await flush()
    let best: Timer | undefined
    for (const t of timers) if (t.live && t.at <= target && (!best || t.at < best.at || (t.at === best.at && t.seq < best.seq))) best = t
    if (!best) break
    best.live = false
    clock.t = Math.max(clock.t, best.at)
    best.fn()
  }
  await flush()
  clock.t = target
  for (let i = timers.length - 1; i >= 0; i--) if (!timers[i].live && timers[i].at <= target) timers.splice(i, 1)
}

export const b64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64')

export const emptyStats = () => ({
  rxDecryptFail: 0, rxReplayDrop: 0, txOk: 0, txFail: 0, txRetry: 0, capsAccepted: 0, capsRejected: 0,
  bopuRx: 0, bopuRejected: 0, bopuNoPath: 0, pcmOk: 0, pcmDrop: 0, pullOk: 0,
  heartbeats: 0, heartbeatsWhileOpus: 0, sourceLateDrop: 0, sourceSwitch: 0,
})

/**
 * A session as the caller (sends to CALLER_MEDIA, listens on CALLEE_CAPS) or as the callee (the reverse).
 * sendTo is replaced at the instance level: every sealed literal is recorded at the transport boundary.
 */
export function makeSession(role: 'caller' | 'callee'): any {
  const own = role === 'caller' ? CALLEE_CAPS : CALLER_MEDIA
  const remote = role === 'caller' ? CALLER_MEDIA : CALLEE_CAPS
  const s: any = Object.create(VoiceV4Session.prototype)
  s.cfg = {
    v: 4, callId: CALL_ID, sessionId: SESSION_ID, self: role === 'caller' ? CALLER : CALLEE,
    peer: role === 'caller' ? CALLEE : CALLER, role, setupDeadline: clock.t + 3_600_000, uiKey: b64(UI_KEY),
  }
  s.uiKey = UI_KEY
  s.lifetime = new AbortController()
  s.routeEpoch = new AbortController()
  s.deadline = clock.t + 3_600_000
  s.excludedDomains = new Set<string>()
  s.routeSnapshot = { entries: [], blockNumber: -1, blockHash: '', revoked: s.routeEpoch.signal }
  const chan = (w: { sid: string; key: string; wk: string }) => ({
    wire: { sid: w.sid, key: w.key, wk: w.wk, listens: {}, relay: null }, signedRelays: [], relay: null,
    abort: new AbortController(), ready: false, window: new VoiceV4ReceiveWindow(), lastControl: 0, listenedRelay: null,
  })
  const rem = (w: { sid: string; key: string; wk: string }) => ({
    sid: w.sid, key: base64ToBytes(w.key), wk: base64ToBytes(w.wk), relay: null, seq: 0, controlSeq: 0,
  })
  s.own = { voice: chan(own), video: chan(CAPS_ONLY) }
  s.remote = { voice: rem(remote), video: rem(CAPS_ONLY) }
  s.remoteLabel = { voice: '', video: '' }
  s.readySeen = new Set<string>()
  s.lastRxAt = clock.t
  s.lastTxOkAt = clock.t
  s.announcedSeq = 0
  s.setupScope = null
  s.remotePending = false
  s.listening = true
  s.stopped = false
  s.active = false
  s.mediaStats = emptyStats()
  s.peerAudio = null
  s.audioMode = 'bpcm'
  s.opusOptIn = false
  s.opusModule = null
  s.opusFailed = false
  s.audioPath = null
  s.playSource = null
  ;(s as any).maxAudioSeq = null
  s.capsReplied = false
  s.capsTimers = undefined
  s.capsBurstStarted = false
  s.videoCaps = 2
  s.videoCodecs = ['bjp2']
  s.events = []
  s.emit = (f: unknown) => { s.events.push(f) }
  s.emitActive = () => {}
  s.emitTerminal = () => {}
  s.sends = []
  s.sendTo = async (which: string, literal: Uint8Array) => {
    s.sends.push({ which, literal: Uint8Array.from(literal), vnow: clock.t })
    return 'accepted'
  }
  return s
}

/** Peer-side sealing with the fixture channel of the sender: caller frames use CALLER_MEDIA, callee frames CALLEE_CAPS. */
export async function sealPeer(peer: 'caller' | 'callee', kind: number, data: Uint8Array, captureMs: number, seq: number) {
  const ch = peer === 'caller' ? CALLER_MEDIA : CALLEE_CAPS
  const literal = await sealVoiceV4Chunk({
    sid: ch.sid, key: base64ToBytes(ch.key), wk: base64ToBytes(ch.wk), kind, role: peer === 'caller' ? 0 : 1,
    seq, captureMs, frameId: 0, data,
  })
  return { literal, blob: literal.slice(36) }
}

/** Delivers one sealed peer frame to the session through its receive path (unseal, route, buffer). */
export async function deliver(s: any, which: 'voice' | 'video', blob: Uint8Array): Promise<void> {
  await s.receive(which, b64(blob), s.own[which].abort)
  await flush()
}

/** Caps JSON built by the protocol builder, from the peer side (from = peer address, sessionId = call session). */
export function capsJson(peer: 'caller' | 'callee', audio: string[], at: number): Uint8Array {
  const v = buildMediaCapsV1({
    callId: CALL_ID, sessionId: SESSION_ID, from: peer === 'caller' ? CALLER : CALLEE, at,
    audio, video: 2, videoCodecs: ['bjp2'],
  })
  return new TextEncoder().encode(JSON.stringify(v))
}

/** Page-side BPCM frame: 'BPCM', 16 kHz rate, int16 LE samples (matches the page encoder). */
export function bpcmBytes(samples: number, seed = 0): Uint8Array {
  const out = new Uint8Array(8 + samples * 2)
  out.set([0x42, 0x50, 0x43, 0x4d])
  new DataView(out.buffer).setUint32(4, 16000, true)
  for (let i = 0; i < samples; i++) {
    const v = Math.round(3000 * Math.sin((2 * Math.PI * (220 + seed)) / 16000 * i))
    new DataView(out.buffer).setInt16(8 + i * 2, v, true)
  }
  return out
}

export const silentBpcm = (samples: number): Uint8Array => {
  const out = new Uint8Array(8 + samples * 2)
  out.set([0x42, 0x50, 0x43, 0x4d])
  new DataView(out.buffer).setUint32(4, 16000, true)
  return out
}

/** Sends one page BPCM frame through the Worker's send path (binary payload, AES-encrypted with the UI key). */
export async function pageSendBpcm(s: any, bytes: Uint8Array): Promise<boolean> {
  return s.send({ callId: CALL_ID, payload: await aesEncryptV1(UI_KEY, bytes) })
}

/** Decrypts an emitted page frame (voice_frame_v1) back to its plain bytes. */
export async function emittedPlain(frame: { payload: string }): Promise<Uint8Array> {
  return aesDecryptV1(UI_KEY, frame.payload)
}

/** Decodes a sealed literal with its sender's fixture channel (for trace rows and checks). */
export async function openSent(literal: Uint8Array, sender: 'caller' | 'callee') {
  const ch = sender === 'caller' ? CALLER_MEDIA : CALLEE_CAPS
  const sid = ch.sid
  const blob = literal.slice(36)
  return openVoiceV4Blob(blob, base64ToBytes(ch.key), sid)
}

export const pcm60 = (k: number): Int16Array => {
  const out = new Int16Array(2880)
  for (let i = 0; i < out.length; i++) out[i] = Math.round(3000 * Math.sin((2 * Math.PI * (300 + (k % 5) * 37)) / 48000 * (i + k * 11)))
  return out
}
