/**
 * Authority input must be the r16 voice-v4 vectors (SUMS 4107cacd…, 32 files).
 * Red when BEAMIO_VOICE_V4_AUTHORITY_DIR still points at a pre-r16 tree or the loader still expects 24 files.
 */
import { acceptV4SchemaOk, offerV4SchemaOk } from './voiceV4Schema'

const R16_SUMS = '4107cacda4da019fd3f15feba0adb2143e067b7e9ca8c688f047de85c5422a2f'

describe('Voice V4 authority input (r16)', () => {
	const load = () => require('../../test/voiceV4Authority.cjs').load('vectors/wire/offer-accept.json')

	test('SHA256SUMS digest is the r16 SUMS and lists 32 files', () => {
		const fs = require('node:fs')
		const path = require('node:path')
		const crypto = require('node:crypto')
		const root = process.env.BEAMIO_VOICE_V4_AUTHORITY_DIR
		expect(typeof root).toBe('string')
		expect(path.isAbsolute(root!)).toBe(true)
		const bytes = fs.readFileSync(path.join(root!, 'SHA256SUMS'))
		const digest = crypto.createHash('sha256').update(bytes).digest('hex')
		expect(digest).toBe(R16_SUMS)
		const lines = bytes.toString('utf8').trimEnd().split('\n')
		expect(lines).toHaveLength(32)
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
