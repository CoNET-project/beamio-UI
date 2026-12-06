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
})
