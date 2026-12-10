/** @jest-environment node */
import { acceptV4SchemaOk, offerV4SchemaOk, controlV4SchemaOk } from './voiceV4Schema'
import { verifyOfferV4, verifyAcceptV4 } from './voiceV4Verification'
const wire = require('../../test/voiceV4Authority.cjs').load('vectors/wire/offer-accept.json')
const canonical = require('../../test/voiceV4Authority.cjs').load('vectors/crypto/canonical.json')
const offer = wire.offer
const accept = wire.accept

describe('frozen Voice V4 vectors', () => {
  test('the exact wire offer and accept validate', async () => {
    expect(offerV4SchemaOk(offer)).toBe(true)
    expect(acceptV4SchemaOk(accept, offer)).toBe(true)
    expect(await verifyOfferV4(offer, offer.to, offer.createdAt)).toBe(true)
    expect(await verifyAcceptV4(accept, offer, accept.createdAt)).toBe(true)
  })
  test.each([
    ['missing proto', { ...offer, proto: undefined }],
    ['old proto', { ...offer, proto: 3 }],
    ['old caller field', { ...offer, callerPgp: 'legacy' }],
    ['tk', { ...offer, cv: { ...offer.cv, tk: 'legacy' } }],
    ['hex key', { ...offer, cv: { ...offer.cv, key: '01'.repeat(32) } }],
    ['non integer time', { ...offer, createdAt: '1796256000000' }],
    ['reused sid', { ...offer, cV: { ...offer.cV, sid: offer.cv.sid } }],
  ])('rejects mutated offer: %s', async (_name, bad) => {
    expect(offerV4SchemaOk(bad)).toBe(false)
    expect(await verifyOfferV4(bad, offer.to, offer.createdAt)).toBe(false)
  })
  test.each([
    ['legacy cv_pay', { ...accept, cv_pay: { role: 'cv', maxBytes: 1 } }],
    ['legacy eV_pay', { ...accept, eV_pay: { role: 'eV', maxBytes: 1 } }],
    ['legacy top-level pay', { ...accept, pay: { role: 'cv' } }],
    ['old codec', { ...accept, codec: offer.codec }],
  ])('rejects mutated accept: %s', async (_name, bad) => {
    expect(acceptV4SchemaOk(bad, offer)).toBe(false)
    expect(await verifyAcceptV4(bad, offer, accept.createdAt)).toBe(false)
  })
  test('P1′ accept closed set has no pay; signature still binds the retained offer and channels', async () => {
    for (const role of ['cv', 'cV', 'ev', 'eV'] as const) {
      expect(accept).not.toHaveProperty(`${role}_pay`)
    }
    expect(accept).not.toHaveProperty('pay')
    expect(await verifyAcceptV4(accept, { ...offer, sig: '0x' + '00'.repeat(65) }, accept.createdAt)).toBe(false)
    expect(await verifyAcceptV4({ ...accept, cv_pay: { role: 'cv', maxBytes: 1 } }, offer, accept.createdAt)).toBe(false)
    expect(await verifyOfferV4({ ...offer, cv: { ...offer.cv, tempPgpArmor: offer.cV.tempPgpArmor } }, offer.to, offer.createdAt)).toBe(false)
  })

  test('oversized serialized signal is refused before cryptography', () => {
    expect(offerV4SchemaOk({...offer, codec:'a'.repeat(16_385)})).toBe(false)
  })
  test('canonical examples have the expected account signatures', () => {
    expect(canonical.offer.sig).toBe(offer.sig)
    expect(canonical.accept.sig).toBe(accept.sig)
  })
  test('connection control is a closed proto 4 form', () => {
    const ring = { type: 'voice_call_ringing_v1', proto: 4, callId: offer.callId, sessionId: offer.sessionId, from: accept.from, to: offer.from, createdAt: accept.createdAt, expiresAt: offer.expiresAt, timestamp: accept.createdAt }
    expect(controlV4SchemaOk(ring)).toBe(true)
    expect(controlV4SchemaOk({ ...ring, proto: 3 })).toBe(false)
    expect(controlV4SchemaOk({ ...ring, extra: true })).toBe(false)
  })
})
