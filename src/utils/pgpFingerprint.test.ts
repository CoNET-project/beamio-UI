/**
 * @jest-environment node
 */
/**
 * (non-blocking): the OpenPGP fingerprint, its display, and the stored scheme of the baseline. A value stored by
 * an earlier build (an armor SHA-256, no scheme) is no baseline. SYNTHETIC keys generated here.
 */
import { readFileSync } from 'fs'
import { join } from 'path'
import { generateKey } from 'openpgp'
import { assertVerifiableKeyOfArmor, formatFingerprintForCompare, openPgpFingerprintOfArmor, readStoredKeyFingerprint, storedKeyFingerprint } from './pgpFingerprint'

// The public keys outside the verifiable set, from the shared key file (the same bytes the SDKs use).
const KEY_FILE = JSON.parse(readFileSync(join(__dirname, '../services/vectors/callKeyVectorKeys.v3.json'), 'utf8')) as { keys: Record<string, { armor: string }> }
const keyOutsideSet = (name: string): string => KEY_FILE.keys[name].armor

let KEY = ''
let OTHER = ''

beforeAll(async () => {
	KEY = (await generateKey({ type: 'ecc', curve: 'curve25519', userIDs: [{ name: 'fp' }], format: 'armored' })).publicKey.trim()
	OTHER = (await generateKey({ type: 'ecc', curve: 'curve25519', userIDs: [{ name: 'other' }], format: 'armored' })).publicKey.trim()
}, 60_000)

describe('openPgpFingerprintOfArmor: the OpenPGP standard fingerprint', () => {
	it('is lowercase hex of 40 characters for a v4 key, the same for the same key with other line endings', async () => {
		const fp = await openPgpFingerprintOfArmor(KEY)
		expect(fp).toMatch(/^[0-9a-f]{40}$/)
		expect(await openPgpFingerprintOfArmor(KEY.replace(/\n/g, '\r\n'))).toBe(fp)
	})

	it('differs for a different key', async () => {
		expect(await openPgpFingerprintOfArmor(OTHER)).not.toBe(await openPgpFingerprintOfArmor(KEY))
	})
})

describe('assertVerifiableKeyOfArmor: the verifiable set (negative controls)', () => {
	it('positive control: an Ed25519 primary with a Curve25519 ECDH subkey and SHA-2 hashes passes', async () => {
		await expect(assertVerifiableKeyOfArmor(KEY)).resolves.toBeUndefined()
	})

	it('an EdDSA signing subkey is refused: FC-69, the only subkey signs', async () => {
		await expect(assertVerifiableKeyOfArmor(keyOutsideSet('signOnly'))).rejects.toThrow('unverifiable subkey')
	})

	it('an EdDSA signing subkey beside a valid encryption subkey is refused: FC-68, the newest subkey signs', async () => {
		await expect(assertVerifiableKeyOfArmor(keyOutsideSet('signNewest'))).rejects.toThrow('unverifiable subkey')
	})

	it('a P-256 ECDH encryption subkey is refused: FC-75', async () => {
		await expect(assertVerifiableKeyOfArmor(keyOutsideSet('p256Subkey'))).rejects.toThrow('unverifiable subkey')
	})

	it('an RFC 9580 shape key, an Ed25519 primary of algorithm 27, is refused at the primary: FC-76', async () => {
		await expect(assertVerifiableKeyOfArmor(keyOutsideSet('rfc9580Shape'))).rejects.toThrow('unverifiable primary key')
	})

	it('an EdDSA primary with an X25519 subkey (algorithm 25) is refused at the subkey, generated here', async () => {
		const { publicKey } = await generateKey({ type: 'ecc', curve: 'curve25519', userIDs: [{ name: 'x25519 subkey' }], format: 'armored', subkeys: [{ type: 'curve25519' }] })
		await expect(assertVerifiableKeyOfArmor(publicKey.trim())).rejects.toThrow('unverifiable subkey')
	})
})

describe('formatFingerprintForCompare: the comparison view', () => {
	it('groups the fingerprint in fours, in upper case', () => {
		expect(formatFingerprintForCompare('abcd1234ef')).toBe('ABCD 1234 EF')
	})
})

describe('the stored baseline carries its scheme', () => {
	it('a value written with the scheme reads back as the fingerprint', () => {
		const fp = 'a'.repeat(40)
		expect(readStoredKeyFingerprint(storedKeyFingerprint(fp))).toBe(fp)
	})

	it('a value stored by an earlier build (an armor SHA-256, no scheme) is no baseline', () => {
		expect(readStoredKeyFingerprint('f'.repeat(64))).toBeUndefined()
		expect(readStoredKeyFingerprint('')).toBeUndefined()
		expect(readStoredKeyFingerprint(undefined)).toBeUndefined()
	})

	it('a value with the scheme but not a fingerprint is no baseline', () => {
		expect(readStoredKeyFingerprint('openpgp:not-hex')).toBeUndefined()
	})
})
