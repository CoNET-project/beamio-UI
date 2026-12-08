/** B6 relay announcement: closed key sets for offer cv/cV (no relay) and accept ev/eV (relay required). */
import { acceptV4SchemaOk, offerV4SchemaOk } from './voiceV4Schema'
import vector from './__fixtures__/voice-v4/vectors/wire/offer-accept.json'

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v))

describe('B6 relay announce schema', () => {
	it('accepts the r6 accept vector whose ev/eV carry relay', () => {
		const offer = clone(vector.offer) as never
		const accept = clone(vector.accept) as never
		expect(offerV4SchemaOk(offer)).toBe(true)
		expect(acceptV4SchemaOk(accept, offer)).toBe(true)
	})

	it('b6_offer_relay_rejected: a relay key on an offer cv channel is outside the closed set', () => {
		const offer = clone(vector.offer) as Record<string, Record<string, unknown>>
		offer.cv.relay = 'TESTRELAY1'
		expect(offerV4SchemaOk(offer)).toBe(false)
	})

	it('accept ev/eV without relay is rejected', () => {
		const offer = clone(vector.offer) as never
		const accept = clone(vector.accept) as unknown as Record<string, Record<string, unknown>>
		delete accept.ev.relay
		expect(acceptV4SchemaOk(accept as never, offer)).toBe(false)
	})

	it('accept relay must be a node domain label', () => {
		const offer = clone(vector.offer) as never
		const accept = clone(vector.accept) as unknown as Record<string, Record<string, unknown>>
		accept.eV.relay = 'bad label'
		expect(acceptV4SchemaOk(accept as never, offer)).toBe(false)
	})
})
