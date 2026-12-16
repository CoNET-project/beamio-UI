import { buildVoiceMediaCapsV1, parseVoiceMediaCapsV1 } from './voiceMediaCapsV1'

describe('voice_media_caps_v1 addendum 8390c5e55013', () => {
	test('rule 1 positive: at is used even when a legacy timestamp is present', () => {
		const r = parseVoiceMediaCapsV1({ at: 1000, timestamp: 9999, audioCodecs: [{ codec: 'bpcm' }], video: 2 })
		expect(r).toEqual({ ok: true, at: 1000, audioCodecs: ['bpcm'], video: 2 })
	})
	test('rule 1 positive: legacy timestamp accepted only when at is absent', () => {
		const r = parseVoiceMediaCapsV1({ timestamp: 1000, video: 2 })
		expect(r).toMatchObject({ ok: true, at: 1000 })
	})
	test('rule 1 negative: neither at nor timestamp -> rejected', () => {
		expect(parseVoiceMediaCapsV1({ video: 2, audioCodecs: [{ codec: 'bpcm' }] })).toEqual({ ok: false, reason: 'caps_no_time' })
	})
	test('rule 2 positive: no audioCodecs is an old declaration, bpcm only', () => {
		const r = parseVoiceMediaCapsV1({ at: 1000, video: 2 })
		expect(r).toEqual({ ok: true, at: 1000, audioCodecs: ['bpcm'], video: 2 })
	})
	test('rule 2 negative: old declaration never yields bopu', () => {
		const r = parseVoiceMediaCapsV1({ timestamp: 5, video: 0 })
		expect(r.ok && r.audioCodecs.includes('bopu')).toBe(false)
	})
	test('rule 3 positive: declaration without the audio key is accepted', () => {
		expect(parseVoiceMediaCapsV1({ at: 1, audioCodecs: [{ codec: 'bpcm' }], video: 2 }).ok).toBe(true)
	})
	test('rule 3 negative: legacy audio key -> rejected', () => {
		expect(parseVoiceMediaCapsV1({ at: 1, audio: ['bpcm'], video: 2 })).toEqual({ ok: false, reason: 'caps_audio_key_forbidden' })
	})
	test('rule 4 positive: outgoing declaration carries only the locked r16 fields', () => {
		const m = buildVoiceMediaCapsV1({ callId: 'c', sessionId: 's', at: 7, video: 2 })
		expect(Object.keys(m).sort()).toEqual(['at', 'audioCodecs', 'callId', 'sessionId', 'type', 'video', 'videoCodecs'])
		expect(m.at).toBe(7)
		expect(m.video).toBe(2)
	})
	test('rule 4 negative: outgoing declaration never includes timestamp', () => {
		const m = buildVoiceMediaCapsV1({ callId: 'c', sessionId: 's', at: 7, video: 2 })
		expect(Object.prototype.hasOwnProperty.call(m, 'timestamp')).toBe(false)
	})
})
