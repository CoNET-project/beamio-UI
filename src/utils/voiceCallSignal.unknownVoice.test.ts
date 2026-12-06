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

	// Case-insensitive voice* prefix; allow-list names stay case-sensitive (SDK).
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

	it('true at depth >= 8 even without a voice* leaf (strict ceiling, same as iOS)', () => {
		// 9 wraps ⇒ visit reaches depth 8 before inspecting the leaf → refuse whole frame.
		let nested: unknown = { type: 'plain_text_ok' }
		for (let i = 0; i < 9; i += 1) nested = { wrap: nested }
		expect(isUnknownVoiceProtocolChatType(nested)).toBe(true)
	})

	it('depth boundary: leaf at depth 7 is inspected (kept), leaf at depth 8 refuses the frame', () => {
		// Serialised chat text: the root string is depth 0 and each object wrap adds one level. The leaf carries only a number,
		// because the walk visits every string value of an object one level deeper (a string leaf at depth 8 already refuses).
		// 6 wraps put the leaf object at depth 7 (kept); 7 wraps put it at depth 8 (refused).
		const wrappedText = (wraps: number): string => {
			let nested: unknown = { n: 1 }
			for (let i = 0; i < wraps; i += 1) nested = { wrap: nested }
			return JSON.stringify(nested)
		}
		expect(isUnknownVoiceProtocolChatType(wrappedText(6))).toBe(false)
		expect(isUnknownVoiceProtocolChatType(wrappedText(7))).toBe(true)
	})

	it('real PWA send shapes stay under depth 8 (per-class evidence, depth counted from the root string = 0)', () => {
		// Mirrors the classifier's JSON walk: a string at depth d that parses adds its object at d+1; object values that are
		// strings or objects and every array item are visited at d+1. The result is the deepest visited node.
		const visitDepth = (value: unknown, depth = 0): number => {
			if (typeof value === 'string') {
				const t = value.trim()
				if (t.startsWith('{') || t.startsWith('[')) {
					try { return visitDepth(JSON.parse(t), depth + 1) } catch { return depth }
				}
				return depth
			}
			if (Array.isArray(value)) return Math.max(depth, ...value.map((v) => visitDepth(v, depth + 1)))
			if (value && typeof value === 'object') {
				const children = Object.values(value).filter((v) => typeof v === 'string' || (v !== null && typeof v === 'object'))
				return Math.max(depth, ...children.map((v) => visitDepth(v, depth + 1)))
			}
			return depth
		}
		const fixtures: Array<{ label: string; wire: string; depth: number; source: string }> = [
			{
				label: 'plain text',
				wire: JSON.stringify({ sendId: 's1', from: 'me', text: 'hello', createdAt: 1 }),
				depth: 2,
				source: 'chat.tsx:7975 payload, sent as JSON.stringify(payload) at chat.tsx:7507 and :7995',
			},
			{
				label: 'voice bar',
				wire: JSON.stringify({
					sendId: 'vb-1', from: 'me', text: '', createdAt: 1,
					voiceMessage: {
						type: 'voice_message_v1', key: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=', iv: 'MDEyMzQ1Njc4OWFiY2RlZg==',
						mime: 'audio/webm', fragmentHash: '0x' + 'ab'.repeat(32), durationMs: 1200, sizeBytes: 40,
					},
				}),
				depth: 3,
				source: 'chat.tsx:7019-7028 wirePayload, wire at chat.tsx:7026, deliverText at chat.tsx:8063, sendMessage body at chat.tsx:6282',
			},
			{
				label: 'quote reply',
				wire: JSON.stringify({ sendId: 's2', from: 'me', text: 'reply', createdAt: 1, quote: { id: 's1', text: 'hello', from: 'them' } }),
				depth: 3,
				source: 'chat.tsx:7945-7950 quoteForSend (text ≤ 240 chars), payload at chat.tsx:7975',
			},
			{
				label: 'receipt inside text',
				wire: JSON.stringify({
					sendId: 'r1', from: 'me', createdAt: 1,
					text: JSON.stringify({ type: 'beamio_chat_delivery_receipt_v1', sendId: 's1', armorHash: '0x' + 'cd'.repeat(32), deliveredAt: 1, from: '0x' + '11'.repeat(20) }),
				}),
				depth: 4,
				source: 'chatDeliveryReceipt.ts:253-261 payload with text JSON(inner); inner = vendor/conet-chat-sdk/dist/wire.js deliveryReceipt',
			},
			{
				label: 'payment card',
				wire: JSON.stringify({
					id: 'p1', from: 'me', text: '', createdAt: 1, status: 'sent',
					paymentCard: { amount: 1, currency: 'USD', title: 'Dinner', timeStamp: 1, usdcAmount: 1, cashcodeUrl: 'https://beamio.ca/x', cardType: 'paymentRequest', requestUrl: 'https://beamio.ca/pay', walletLabel: 'Main', memo: 'Split' },
				}),
				depth: 3,
				source: 'sendMerchantGiftRedeemChat.ts:132-135 JSON.stringify(msg) for card messages; paymentCard scalars per types.d.ts:156-176',
			},
			{
				label: 'group body',
				wire: 'hello group',
				depth: 0,
				source: 'conetGroupChat.ts:239-247 body is plain text (no JSON wrapper built by the PWA)',
			},
		]
		for (const { label, wire, depth, source } of fixtures) {
			expect({ label, unknown: isUnknownVoiceProtocolChatType(wire) }).toEqual({ label, unknown: false })
			expect({ label, source, depth: visitDepth(wire) }).toEqual({ label, source, depth })
			expect(visitDepth(wire)).toBeLessThan(8)
		}
	})

	it('true when unknown voice* is nested in base64 JSON (SDK BeamioVoiceInboundGuard.decodeBase64Utf8)', () => {
		const inner = Buffer.from(JSON.stringify({ type: 'voice_end_v2' }), 'utf8').toString('base64')
		expect(isUnknownVoiceProtocolChatType({ text: inner })).toBe(true)
		expect(isUnknownVoiceProtocolChatType(inner)).toBe(true)
	})
})
