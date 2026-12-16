import assert from 'node:assert/strict'
import { buildMediaCapsV1, chooseAudioMode, gateMediaCapsV1 } from '../src/voice-media-caps.ts'

const CALL = 'a'.repeat(32)
const SESS = 'b'.repeat(32)
const PEER = '0x' + '1'.repeat(40)
const ME = '0x' + '2'.repeat(40)
const NOW = 1_800_000_000_000
const ctx = { callId: CALL, sessionId: SESS, peer: PEER, now: NOW }
const good = (over: Record<string, unknown> = {}) => ({
	type: 'voice_media_caps_v1', callId: CALL, sessionId: SESS, from: PEER, at: NOW, audioCodecs: [{ codec: 'bpcm' }], videoCodecs: [{ codec: 'bjp2' }], video: 2, ...over,
})
const rej = (v: Record<string, unknown>) => { const g = gateMediaCapsV1(v, ctx); assert.equal(g.ok, false); return (g as { reason: string }).reason }

// Outgoing: locked fields only, from is the local address, lowercase; no timestamp key.
const out = buildMediaCapsV1({ videoCodecs: ['bjp2'], callId: CALL, sessionId: SESS, from: ME.toUpperCase().replace('0X', '0x'), at: NOW, audio: ['bpcm'], video: 2 })
assert.deepEqual(Object.keys(out).sort(), ['at', 'audioCodecs', 'callId', 'from', 'sessionId', 'type', 'video', 'videoCodecs'])
assert.equal(out.from, ME)
// Positive: peer caps pass; time from `at`.
assert.deepEqual(gateMediaCapsV1(good(), ctx), { ok: true, at: NOW, audio: ['bpcm'], video: 2 })
// Negative: from is not the peer -> reject (§3A.3 requires the peer EOA).
assert.equal(rej(good({ from: ME })), 'caps_from_not_peer')
// Negative: time outside the §8 window.
assert.equal(rej(good({ at: NOW - 61_000 })), 'caps_time_window')
// Negative: legacy audio key.
assert.equal(rej(good({ audio: ['bpcm'] })), 'caps_audio_key_forbidden')
// Negative: wrong session.
assert.equal(rej(good({ sessionId: 'c'.repeat(32) })), 'caps_call_mismatch')
// Positive: old declaration without audioCodecs -> bpcm only; legacy timestamp accepted only without at.
const old = { type: 'voice_media_caps_v1', callId: CALL, sessionId: SESS, from: PEER, timestamp: NOW, video: 2 }
assert.deepEqual(gateMediaCapsV1(old, ctx), { ok: true, at: NOW, audio: ['bpcm'], video: 2 })
// Negative: neither time field.
assert.equal(rej({ ...old, timestamp: undefined }), 'caps_no_time')
// Unknown codec names are dropped item by item; opus only when both advertise and local is ready.
assert.deepEqual(gateMediaCapsV1(good({ audioCodecs: [{ codec: 'zzz' }, { codec: 'opus' }] }), ctx), { ok: true, at: NOW, audio: ['opus'], video: 2 })
assert.equal(chooseAudioMode({ opusReady: true, audio: ['opus', 'bpcm'] }, ['opus', 'bpcm']), 'bopu')
assert.equal(chooseAudioMode({ opusReady: false, audio: ['opus', 'bpcm'] }, ['opus']), 'bpcm')
assert.equal(chooseAudioMode({ opusReady: true, audio: ['opus', 'bpcm'] }, ['bpcm']), 'bpcm')
assert.equal(chooseAudioMode({ opusReady: true, audio: ['opus', 'bpcm'] }, null), 'bpcm')
console.log('voice media caps tests passed')
