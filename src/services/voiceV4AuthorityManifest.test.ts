/**
 * Item 1 (D556c): authority input must be the r7-final-5716bde vectors (SUMS 6107eb19, 24 files).
 * Red when BEAMIO_VOICE_V4_AUTHORITY_DIR still points at a pre-r7 tree or the loader still expects 21 files.
 */
import { acceptV4SchemaOk, offerV4SchemaOk } from './voiceV4Schema'

const R7_SUMS = '6107eb19f8afda023737e903a4183ba21ccc7b5f1f32eddb9952620e50a58e66'

describe('Voice V4 authority input (r7-final-5716bde)', () => {
	const load = () => require('../../test/voiceV4Authority.cjs').load('vectors/wire/offer-accept.json')

	test('SHA256SUMS digest is the r7 SUMS and lists 24 files', () => {
		const fs = require('node:fs')
		const path = require('node:path')
		const crypto = require('node:crypto')
		const root = process.env.BEAMIO_VOICE_V4_AUTHORITY_DIR
		expect(typeof root).toBe('string')
		expect(path.isAbsolute(root!)).toBe(true)
		const bytes = fs.readFileSync(path.join(root!, 'SHA256SUMS'))
		const digest = crypto.createHash('sha256').update(bytes).digest('hex')
		expect(digest).toBe(R7_SUMS)
		const lines = bytes.toString('utf8').trimEnd().split('\n')
		expect(lines).toHaveLength(24)
	})

	test('offer/accept carry relayArmor and accept has no pay', () => {
		const { offer, accept } = load()
		expect(typeof offer.cv.relayArmor).toBe('string')
		expect(typeof offer.cV.relayArmor).toBe('string')
		expect(typeof accept.ev.relayArmor).toBe('string')
		expect(typeof accept.eV.relayArmor).toBe('string')
		expect(accept).not.toHaveProperty('cv_pay')
		expect(accept).not.toHaveProperty('pay')
		expect(offerV4SchemaOk(offer)).toBe(true)
		expect(acceptV4SchemaOk(accept, offer)).toBe(true)
	})
})
