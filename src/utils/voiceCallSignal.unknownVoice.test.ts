import { readFileSync } from 'fs'
import { join } from 'path'
import { isUnknownVoiceProtocolChatType, UNKNOWN_VOICE_HARD_CAP } from './voiceCallSignal'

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

	it.each([5, 6, 7, 8] as const)('true when unknown voice* sits at nesting layer %s (whole-line walk)', (layer) => {
		// 1-indexed layer k ⇒ object depth k-1 when the walk starts at 0.
		let nested: unknown = { type: 'voice_call_foo_v1' }
		for (let i = 1; i < layer; i += 1) nested = { wrap: nested }
		expect(isUnknownVoiceProtocolChatType(nested)).toBe(true)
	})

	it('keeps a frame whose deep layer holds no voice* name (depth is not a refusal reason)', () => {
		// 9 wraps ⇒ the plain leaf sits at depth 9 and its string is visited at depth 10: nothing to refuse, the line is kept.
		let nested: unknown = { type: 'plain_text_ok' }
		for (let i = 0; i < 9; i += 1) nested = { wrap: nested }
		expect(isUnknownVoiceProtocolChatType(nested)).toBe(false)
	})

	/**
	 * A real decrypted line: the envelope string is layer 0, the envelope object layer 1, its `text` layer 2. `text` holds the
	 * user body (or the object wraps) as JSON. With `wraps` object wraps the leaf sits at layer 3 + wraps.
	 */
	const envelopeLine = (text: string): string => JSON.stringify({
		timestamp: 1_700_000_000_000,
		text,
		from: '0x' + '11'.repeat(20),
		signMessage: '0x' + '22'.repeat(65),
	})
	const envelopeWithWraps = (wraps: number, leaf: unknown = { n: 1 }): string => {
		let nested: unknown = leaf
		for (let i = 0; i < wraps; i += 1) nested = { wrap: nested }
		return envelopeLine(JSON.stringify(nested))
	}

	it('hard cap: a leaf at layer 31 keeps the line, a leaf at layer 32 refuses the whole line', () => {
		// wraps 28 ⇒ leaf at layer 31 (kept); wraps 29 ⇒ leaf at layer 32 (refused). The leaf carries only a number.
		expect(isUnknownVoiceProtocolChatType(envelopeWithWraps(28))).toBe(false)
		expect(isUnknownVoiceProtocolChatType(envelopeWithWraps(29))).toBe(true)
	})

	it('an unknown voice* name at layer 31 is still refused by name', () => {
		expect(isUnknownVoiceProtocolChatType(envelopeWithWraps(28, { type: 'voice_call_foo_v1' }))).toBe(true)
	})

	it('an unknown voice* name at depth >= 8 drops the line', () => {
		// wraps 6 ⇒ the named leaf sits at layer 9.
		expect(isUnknownVoiceProtocolChatType(envelopeWithWraps(6, { type: 'voice_end_v2' }))).toBe(true)
	})

	it('a JSON null array item is a layer: at layer 32 it refuses the line, at layer 31 it is kept (as the Android guard)', () => {
		// wraps 28 ⇒ the array sits at layer 31, its null item at layer 32 (refused); wraps 27 ⇒ the null item is at layer 31 (kept).
		expect(isUnknownVoiceProtocolChatType(envelopeWithWraps(28, [null]))).toBe(true)
		expect(isUnknownVoiceProtocolChatType(envelopeWithWraps(27, [null]))).toBe(false)
		expect(isUnknownVoiceProtocolChatType(envelopeWithWraps(28, [1]))).toBe(true)
	})

	it('a JSON null object value is not a layer: it is never visited, so a leaf object at layer 31 with null values is kept', () => {
		expect(isUnknownVoiceProtocolChatType(envelopeWithWraps(28, { n: null }))).toBe(false)
	})

	it('keeps the user JSON {"a":{"b":{"c":"x"}}} inside a real envelope', () => {
		expect(isUnknownVoiceProtocolChatType(envelopeLine('{"a":{"b":{"c":"x"}}}'))).toBe(false)
	})

	it('keeps a user JSON nested 20 layers deep', () => {
		let user: unknown = 'x'
		for (let i = 0; i < 20; i += 1) user = { l: user }
		expect(isUnknownVoiceProtocolChatType(envelopeLine(JSON.stringify(user)))).toBe(false)
	})

	it('voice_message_v1 is allowed as a type only, not as a command', () => {
		expect(isUnknownVoiceProtocolChatType({ type: 'voice_message_v1' })).toBe(false)
		expect(isUnknownVoiceProtocolChatType({ command: 'voice_message_v1' })).toBe(true)
	})

	it('real PWA send shapes are kept, with the deepest visited layer under the hard cap (layer 0 = the envelope string)', () => {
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
				depth: 4,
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
				depth: 5,
				source: 'chat.tsx:7019-7028 wirePayload, wire at chat.tsx:7026, deliverText at chat.tsx:8063, sendMessage body at chat.tsx:6282',
			},
			{
				label: 'quote reply',
				wire: JSON.stringify({ sendId: 's2', from: 'me', text: 'reply', createdAt: 1, quote: { id: 's1', text: 'hello', from: 'them' } }),
				depth: 5,
				source: 'chat.tsx:7945-7950 quoteForSend (text ≤ 240 chars), payload at chat.tsx:7975',
			},
			{
				label: 'receipt inside text',
				wire: JSON.stringify({
					sendId: 'r1', from: 'me', createdAt: 1,
					text: JSON.stringify({ type: 'beamio_chat_delivery_receipt_v1', sendId: 's1', armorHash: '0x' + 'cd'.repeat(32), deliveredAt: 1, from: '0x' + '11'.repeat(20) }),
				}),
				depth: 6,
				source: 'chatDeliveryReceipt.ts:253-261 payload with text JSON(inner); inner = vendor/conet-chat-sdk/src/wire.ts:34 deliveryReceipt',
			},
			{
				label: 'payment card',
				wire: JSON.stringify({
					id: 'p1', from: 'me', text: '', createdAt: 1, status: 'sent',
					paymentCard: { amount: 1, currency: 'USD', title: 'Dinner', timeStamp: 1, usdcAmount: 1, cashcodeUrl: 'https://beamio.ca/x', cardType: 'paymentRequest', requestUrl: 'https://beamio.ca/pay', walletLabel: 'Main', memo: 'Split' },
				}),
				depth: 5,
				source: 'sendMerchantGiftRedeemChat.ts:132-135 JSON.stringify(msg) for card messages; paymentCard scalars per types.d.ts:156-176',
			},
			{
				label: 'group body',
				wire: 'hello group',
				depth: 2,
				source: 'conetGroupChat.ts:239-247 body is plain text (no JSON wrapper built by the PWA)',
			},
		]
		for (const { label, wire, depth, source } of fixtures) {
			// The decrypted line of this send: the envelope string that carries `text: wire`.
			const line = envelopeLine(wire)
			expect({ label, unknown: isUnknownVoiceProtocolChatType(line) }).toEqual({ label, unknown: false })
			expect({ label, source, depth: visitDepth(line) }).toEqual({ label, source, depth })
			expect(visitDepth(line)).toBeLessThan(UNKNOWN_VOICE_HARD_CAP)
		}
	})

	it('true when unknown voice* is nested in base64 JSON (SDK BeamioVoiceInboundGuard.decodeBase64Utf8)', () => {
		const inner = Buffer.from(JSON.stringify({ type: 'voice_end_v2' }), 'utf8').toString('base64')
		expect(isUnknownVoiceProtocolChatType({ text: inner })).toBe(true)
		expect(isUnknownVoiceProtocolChatType(inner)).toBe(true)
	})

	// Shared non-offer admission vectors are produced by the Android review and copied byte-for-byte, with their sha256
	// pinned, in a later dispatch once that review passes. The copy has not landed in this change, so the case is skipped.
	it.skip('matches every shared non-offer admission vector (skipped: the shared vector file is not copied yet)', () => {
		// Placeholder for the loader: read the copied vector file, run each case through the guard, compare the expected discard.
	})
})

describe('the whole-line start is wired at each call site (static)', () => {
	const read = (...parts: string[]) => readFileSync(join(__dirname, ...parts), 'utf8')

	it('the live inbound path walks the whole decrypted line (layer 0 = the envelope string)', () => {
		const app = read('..', 'App.tsx')
		expect(app).toContain('isUnknownVoiceProtocolChatType(raw)')
		expect(app).not.toContain('isUnknownVoiceProtocolChatType(displayText)')
	})

	it('the history path walks the stored message body string (layer 0 = the body)', () => {
		const mirror = read('..', 'services', 'chatHistoryMirror.ts')
		expect(mirror).toContain('isUnknownVoiceProtocolChatType(entry.body)')
		expect(mirror).not.toContain('isUnknownVoiceProtocolChatType(parsed.text)')
	})
})

describe('byte-order mark and strict UTF-8 on the inbound walk (Android parity)', () => {
	const BOM = '﻿'
	const unknownJson = JSON.stringify({ type: 'voice_call_foo_v1' })
	const b64 = (text: string) => Buffer.from(text, 'utf8').toString('base64')
	const envelopeLine = (text: string): string => JSON.stringify({
		timestamp: 1_700_000_000_000,
		text,
		from: '0x' + '11'.repeat(20),
		signMessage: '0x' + '22'.repeat(65),
	})
	// A base64 JSON whose string value holds a malformed UTF-8 byte (0xFF). Lenient decoding would read the unknown name.
	const malformedB64 = Buffer.concat([Buffer.from('{"type":"voice_call_foo_v1","x":"'), Buffer.from([0xff]), Buffer.from('"}')]).toString('base64')

	it('a BOM before an unknown voice* string is removed before the parse: the line is dropped', () => {
		expect(isUnknownVoiceProtocolChatType(BOM + unknownJson)).toBe(true)
		expect(isUnknownVoiceProtocolChatType(envelopeLine(BOM + unknownJson))).toBe(true)
	})

	it('a BOM in base64-decoded JSON (bytes EF BB BF) is removed: the unknown voice* line is dropped', () => {
		expect(isUnknownVoiceProtocolChatType(b64(BOM + unknownJson))).toBe(true)
		expect(isUnknownVoiceProtocolChatType(envelopeLine(b64(BOM + unknownJson)))).toBe(true)
	})

	it('a BOM before a six-signal frame is removed and the frame is kept (the BOM adds no refusal)', () => {
		const sixJson = JSON.stringify({ type: 'voice_end_v1' })
		expect(isUnknownVoiceProtocolChatType(BOM + sixJson)).toBe(false)
		expect(isUnknownVoiceProtocolChatType(b64(BOM + sixJson))).toBe(false)
	})

	it('base64 JSON with a malformed UTF-8 byte is not text: it is not walked and the line is kept (Android strict decoder)', () => {
		expect(isUnknownVoiceProtocolChatType(malformedB64)).toBe(false)
	})

	it('base64 JSON with valid multi-byte UTF-8 is still walked: the unknown voice* name is dropped', () => {
		expect(isUnknownVoiceProtocolChatType(b64('{"type":"voice_call_foo_v1","x":"中文"}'))).toBe(true)
	})

	describe('with a fatal TextDecoder present (the browser path)', () => {
		let saved: unknown
		beforeAll(() => {
			saved = (globalThis as { TextDecoder?: unknown }).TextDecoder
			;(globalThis as { TextDecoder?: unknown }).TextDecoder = require('util').TextDecoder
		})
		afterAll(() => {
			;(globalThis as { TextDecoder?: unknown }).TextDecoder = saved
		})

		it('malformed UTF-8 is still not text with the fatal decoder', () => {
			expect(isUnknownVoiceProtocolChatType(malformedB64)).toBe(false)
		})

		it('valid multi-byte UTF-8 is still walked with the fatal decoder', () => {
			expect(isUnknownVoiceProtocolChatType(b64('{"type":"voice_call_foo_v1","x":"中文"}'))).toBe(true)
		})

		it('a BOM in base64-decoded JSON is still removed with the fatal decoder', () => {
			expect(isUnknownVoiceProtocolChatType(b64(BOM + unknownJson))).toBe(true)
		})
	})
})

describe('base64 text: ASCII whitespace, leading BOM and failed decodes (protocol §5A)', () => {
	const unknownJson = JSON.stringify({ type: 'voice_call_foo_v1', pad: 'x'.repeat(60) })
	const b64 = (text: string) => Buffer.from(text, 'utf8').toString('base64')
	const sample = b64(unknownJson)
	// insert `eol` after every `every` characters (MIME-style line breaks)
	const wrap = (s: string, every: number, eol: string) => s.replace(new RegExp(`(.{${every}})`, 'g'), `$1${eol}`)
	const envelopeLine = (text: string): string => JSON.stringify({
		timestamp: 1_700_000_000_000,
		text,
		from: '0x' + '11'.repeat(20),
		signMessage: '0x' + '22'.repeat(65),
	})

	it('precondition: the sample base64 is longer than 76 characters', () => {
		expect(sample.length).toBeGreaterThan(76)
	})

	it('LF every 76 characters (MIME line breaks): the unknown voice* line is dropped', () => {
		const text = wrap(sample, 76, '\n')
		expect(text).toContain('\n')
		expect(isUnknownVoiceProtocolChatType(text)).toBe(true)
	})

	it('CRLF every 76 characters: the unknown voice* line is dropped', () => {
		const text = wrap(sample, 76, '\r\n')
		expect(text).toContain('\r\n')
		expect(isUnknownVoiceProtocolChatType(text)).toBe(true)
	})

	it('a space in the middle of the base64 text: dropped', () => {
		expect(isUnknownVoiceProtocolChatType(sample.slice(0, 40) + ' ' + sample.slice(40))).toBe(true)
	})

	it('a non-breaking space (U+00A0) in the middle of the base64 text: removed as whitespace, dropped (Kotlin isWhitespace agrees)', () => {
		expect(isUnknownVoiceProtocolChatType(sample.slice(0, 40) + '\u00a0' + sample.slice(40))).toBe(true)
	})

	it('a tab in the middle of the base64 text: dropped', () => {
		expect(isUnknownVoiceProtocolChatType(sample.slice(0, 40) + '\t' + sample.slice(40))).toBe(true)
	})

	it('the same breaks inside a real envelope: dropped', () => {
		expect(isUnknownVoiceProtocolChatType(envelopeLine(wrap(sample, 76, '\n')))).toBe(true)
	})

	it('a hyphen in the middle is not base64: not decoded, the string is kept', () => {
		expect(isUnknownVoiceProtocolChatType(sample.slice(0, 40) + '-' + sample.slice(40))).toBe(false)
	})

	it('a leading BOM before the base64 text is not decoded: the string is kept', () => {
		expect(isUnknownVoiceProtocolChatType('﻿' + sample)).toBe(false)
	})

	it('url-safe base64 is not decoded: the string is kept', () => {
		const std = b64(JSON.stringify({ type: 'voice_call_foo_v1', p: '??>' }))
		expect(/[+/]/.test(std)).toBe(true)
		const urlSafe = std.replace(/\+/g, '-').replace(/\//g, '_')
		expect(isUnknownVoiceProtocolChatType(urlSafe)).toBe(false)
	})

	it('unpadded base64 is not decoded: the string is kept', () => {
		const unpadded = b64(JSON.stringify({ type: 'voice_call_foo_v1' })).replace(/=+$/, '')
		expect(isUnknownVoiceProtocolChatType(unpadded)).toBe(false)
	})

	it('a base64 text whose length is not a multiple of 4 fails to decode: an ordinary string, kept', () => {
		expect(isUnknownVoiceProtocolChatType(sample.slice(0, -1))).toBe(false)
	})

	it('base64 of text that is not JSON: an ordinary string, kept', () => {
		expect(isUnknownVoiceProtocolChatType(b64('voice_call_foo_v1 is not JSON'))).toBe(false)
	})

	it('base64 of truncated JSON: an ordinary string, kept', () => {
		expect(isUnknownVoiceProtocolChatType(b64('{"type":"voice_call_foo_v1"'))).toBe(false)
	})
})
