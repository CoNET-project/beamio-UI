/** B6 / R3-P1: offer and accept channels carry relayArmor (PGP public key), not a domain `relay` label. */
import { acceptV4SchemaOk, offerV4SchemaOk } from './voiceV4Schema'
import vector from './__fixtures__/voice-v4/vectors/wire/offer-accept.json'

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v))

describe('B6 relay announce schema (r7 relayArmor)', () => {
	it('accepts the r7 offer/accept vector whose cv/cV/ev/eV carry relayArmor', () => {
		const offer = clone(vector.offer) as never
		const accept = clone(vector.accept) as never
		expect(offerV4SchemaOk(offer)).toBe(true)
		expect(acceptV4SchemaOk(accept, offer)).toBe(true)
		expect(typeof (vector.offer as { cv: { relayArmor: string } }).cv.relayArmor).toBe('string')
		expect(typeof (vector.accept as { ev: { relayArmor: string } }).ev.relayArmor).toBe('string')
	})

	it('b6_offer_relay_label_rejected: a domain relay key on an offer channel is outside the closed set', () => {
		const offer = clone(vector.offer) as Record<string, Record<string, unknown>>
		offer.cv.relay = 'TESTRELAY1'
		expect(offerV4SchemaOk(offer)).toBe(false)
	})

	it('accept ev/eV without relayArmor is rejected', () => {
		const offer = clone(vector.offer) as never
		const accept = clone(vector.accept) as unknown as Record<string, Record<string, unknown>>
		delete accept.ev.relayArmor
		expect(acceptV4SchemaOk(accept as never, offer)).toBe(false)
	})

	it('accept must not revive the old domain relay label', () => {
		const offer = clone(vector.offer) as never
		const accept = clone(vector.accept) as unknown as Record<string, Record<string, unknown>>
		accept.eV.relay = 'node.example'
		expect(acceptV4SchemaOk(accept as never, offer)).toBe(false)
	})
})
