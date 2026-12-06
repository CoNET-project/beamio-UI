/** @jest-environment node */
/**
 * The browser start hold: a record with no valid mnemonic is not an entry, with or without a private key; a record with a valid
 * mnemonic is not held; a shell build decides elsewhere. SYNTHETIC values only.
 */
import { holdsBrowserStart } from './browserStartHold'

const KEY = `0x${'11'.repeat(32)}`
const addr = '0x1111111111111111111111111111111111111111'
// public BIP39 test vector (zero entropy), not a user's phrase
const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
const withKeyNoPhrase = { profiles: [{ keyID: addr, privateKeyArmor: KEY }] } as unknown as encrypt_keys_object
const addressOnly = { profiles: [{ keyID: addr }], beamio: { accountName: 'synthtag' } } as unknown as encrypt_keys_object
const withPhrase = { profiles: [{ keyID: '0x9858effd232b4033e47d90003d41ec34ecaeda94' }], mnemonicPhrase: PHRASE } as unknown as encrypt_keys_object

describe('holdsBrowserStart', () => {
	it('a private key with no mnemonic, in the browser, is held (not an entry); the gate decides', () => {
		expect(holdsBrowserStart(withKeyNoPhrase, false)).toBe(true)
	})

	it('no key and no mnemonic (the address-only record) is held, so the bar stays hidden', () => {
		expect(holdsBrowserStart(addressOnly, false)).toBe(true)
	})

	it('a record with a valid mnemonic is not held', () => {
		expect(holdsBrowserStart(withPhrase, false)).toBe(false)
	})

	it('a shell build decides elsewhere: never held here', () => {
		expect(holdsBrowserStart(withKeyNoPhrase, true)).toBe(false)
		expect(holdsBrowserStart(addressOnly, true)).toBe(false)
	})

	it('an empty record is held in the browser', () => {
		expect(holdsBrowserStart(null, false)).toBe(true)
	})
})
