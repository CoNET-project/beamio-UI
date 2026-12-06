import { isUnknownVoiceProtocolChatType } from './voiceCallSignal'

const SIX = [
	'voice_call_offer_v1',
	'voice_call_accept_v1',
	'voice_call_reject_v1',
	'voice_call_timeout_v1',
	'voice_end_v1',
	'voice_call_ringing_v1',
] as const

describe('isUnknownVoiceProtocolChatType', () => {
	it.each(['voice_call_foo_v1', 'voice_end_v2'] as const)('true for plaintext %s', (type) => {
		expect(isUnknownVoiceProtocolChatType({ type, callId: 'x', sessionId: 'y' })).toBe(true)
		expect(isUnknownVoiceProtocolChatType(JSON.stringify({ type }))).toBe(true)
	})

	it.each(['voice_call_foo_v1', 'voice_end_v2'] as const)('true when nested in pending text (%s)', (type) => {
		const pending = JSON.stringify({ sendId: 's1', from: 'me', text: JSON.stringify({ type }), createdAt: 1 })
		expect(isUnknownVoiceProtocolChatType(pending)).toBe(true)
		expect(isUnknownVoiceProtocolChatType({ text: pending })).toBe(true)
	})

	it.each(SIX)('false for known signal %s', (type) => {
		expect(isUnknownVoiceProtocolChatType({ type, callId: 'c', sessionId: 's' })).toBe(false)
		expect(isUnknownVoiceProtocolChatType(JSON.stringify({ type }))).toBe(false)
	})

	it('false for top-level voice_message_v1', () => {
		expect(isUnknownVoiceProtocolChatType({ type: 'voice_message_v1', fragmentHash: '0xab' })).toBe(false)
	})

	it('false for voice-bar wire (empty text + voiceMessage field)', () => {
		expect(isUnknownVoiceProtocolChatType({
			sendId: 'vb-1',
			text: '',
			voiceMessage: {
				type: 'voice_message_v1',
				fragmentHash: '0x' + 'ab'.repeat(32),
				key: 'k',
				iv: 'i',
				mime: 'audio/webm',
				durationMs: 1200,
				sizeBytes: 40,
			},
		})).toBe(false)
	})

	// B2 / J224: case-insensitive voice* prefix; allow-list names stay case-sensitive (SDK).
	it.each(['Voice_Foo_v1', 'VOICE_END_V2', 'Voice_call_offer_v1'] as const)(
		'true for case-variant unknown/mismatched allow name %s',
		(type) => {
			expect(isUnknownVoiceProtocolChatType({ type })).toBe(true)
		},
	)

	it('Voice_message_v1 (wrong case) is unknown — allow name is case-sensitive like SDK', () => {
		expect(isUnknownVoiceProtocolChatType({ type: 'Voice_message_v1', fragmentHash: '0xab' })).toBe(true)
		expect(isUnknownVoiceProtocolChatType({ type: 'voice_message_v1', fragmentHash: '0xab' })).toBe(false)
	})

	it.each([5, 6, 7, 8] as const)('true when unknown voice* sits at nesting layer %s (depth budget 8)', (layer) => {
		// 1-indexed layer k ⇒ object depth k-1 when visit starts at 0 (Android L33/L46).
		let nested: unknown = { type: 'voice_call_foo_v1' }
		for (let i = 1; i < layer; i += 1) nested = { wrap: nested }
		expect(isUnknownVoiceProtocolChatType(nested)).toBe(true)
	})

	it('true when unknown voice* is nested in base64 JSON (SDK BeamioVoiceInboundGuard.decodeBase64Utf8)', () => {
		const inner = Buffer.from(JSON.stringify({ type: 'voice_end_v2' }), 'utf8').toString('base64')
		expect(isUnknownVoiceProtocolChatType({ text: inner })).toBe(true)
		expect(isUnknownVoiceProtocolChatType(inner)).toBe(true)
	})
})
