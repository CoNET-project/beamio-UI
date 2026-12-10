import { acceptV4SchemaOk, offerV4SchemaOk, rejectReasonOk } from './voiceV4Schema'

const { offer: OFFER, accept: ACCEPT } = require('../../test/voiceV4Authority.cjs').load('vectors/wire/offer-accept.json')
const AUTH = OFFER.cv.auth
const CH = OFFER.cv
const LISTEN_PAY = require('../../test/voiceV4Authority.cjs').load('vectors/wire/listen-pay.json')
const PAY = LISTEN_PAY.listen.cv.command.pay

describe('v4 key schema (CONTRACT-V4 r7 / P1′)', () => {
	test('a well-formed offer v4 and accept v4 pass', () => {
		expect(offerV4SchemaOk(OFFER)).toBe(true)
		expect(acceptV4SchemaOk(ACCEPT)).toBe(true)
	})

	test('an offer v4 with callerTag, callerPgp, callerRoute or callerSignature is refused', () => {
		for (const k of ['callerTag', 'callerPgp', 'callerRoute', 'callerSignature']) {
			expect(offerV4SchemaOk({ ...OFFER, [k]: 'x' })).toBe(false)
		}
	})

	test('an accept v4 with codec or timestamp is refused', () => {
		expect(acceptV4SchemaOk({ ...ACCEPT, codec: 'audio/pcm;rate=16000' })).toBe(false)
		expect(acceptV4SchemaOk({ ...ACCEPT, timestamp: 1 })).toBe(false)
	})

	test('P1′: accept must not carry pay; pay lives only on the listener voice_listen command', () => {
		expect(ACCEPT).not.toHaveProperty('pay')
		expect(ACCEPT).not.toHaveProperty('cv_pay')
		expect(acceptV4SchemaOk({ ...ACCEPT, pay: PAY } as never)).toBe(false)
		expect(typeof PAY.payer).toBe('string')
		expect(typeof PAY.notAfter).toBe('number')
	})

	test('an auth with a field beyond from, validUntil, sig is refused inside a channel', () => {
		expect(offerV4SchemaOk({ ...OFFER, cv: { ...CH, auth: { ...AUTH, tempPgpFpr: 'c'.repeat(40) } } })).toBe(false)
	})

	test('the reject reason is declined or busy only', () => {
		expect(rejectReasonOk('declined')).toBe(true)
		expect(rejectReasonOk('busy')).toBe(true)
		expect(rejectReasonOk('timeout')).toBe(false)
		expect(rejectReasonOk(undefined)).toBe(false)
	})

	test('callId == sessionId is refused (aligned with native)', () => {
		expect(offerV4SchemaOk({ ...OFFER, callId: OFFER.sessionId })).toBe(false)
		expect(offerV4SchemaOk({ ...OFFER, sessionId: OFFER.callId })).toBe(false)
	})

	test('codec containing LF or CR is refused (aligned with native)', () => {
		expect(offerV4SchemaOk({ ...OFFER, codec: 'audio/pcm\nrate=16000' })).toBe(false)
		expect(offerV4SchemaOk({ ...OFFER, codec: 'audio/pcm\rrate=16000' })).toBe(false)
		expect(offerV4SchemaOk({ ...OFFER, codec: 'audio/pcm;rate=16000' })).toBe(true)
	})

	test('R3-P1: every channel requires relayArmor; a bare relay label is refused', () => {
		const { relayArmor: _drop, ...noArmor } = CH
		expect(offerV4SchemaOk({ ...OFFER, cv: { ...noArmor, relay: 'node.example' } })).toBe(false)
		expect(offerV4SchemaOk({ ...OFFER, cv: { ...CH, relay: 'node.example' } })).toBe(false)
	})
})
