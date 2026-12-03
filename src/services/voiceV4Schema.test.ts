import { acceptV4SchemaOk, offerV4SchemaOk, payV4SchemaOk, rejectReasonOk } from './voiceV4Schema'

const { offer: OFFER, accept: ACCEPT } = require('../../test/voiceV4Authority.cjs').load('vectors/wire/offer-accept.json')
const AUTH = OFFER.cv.auth
const CH = OFFER.cv
const PAY = ACCEPT.cv_pay

describe('v4 key schema (v122 §141)', () => {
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

	test('a pay with a payer key is refused; the six keys are exact', () => {
		expect(payV4SchemaOk(PAY)).toBe(true)
		expect(payV4SchemaOk({ ...PAY, payer: '0x' + '33'.repeat(20) })).toBe(false)
		const { maxSeconds: _m, ...noMax } = PAY
		expect(payV4SchemaOk(noMax)).toBe(false)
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
})
