/**
 * 0.53.102 (H39-P1): a legacy record's PUBLIC-only PGP key containers are removed before the shell write; the private refusal runs first on the
 * unstripped record; anything not provably public stays and is refused with its fixed code (pgp_field_not_allowed / pgp_private_in_payload).
 */
import { stripPublicPgpKeyContainers } from './shellRecordSanitizer'
import { buildShellRecordWriteCommand } from './shellRecordStore'

const PUB = '-----BEGIN PGP PUBLIC KEY BLOCK-----\nxjMEZAAAA\n-----END PGP PUBLIC KEY BLOCK-----'
const PRIV = '-----BEGIN PGP PRIVATE KEY BLOCK-----\nxcMGBAAA\n-----END PGP PRIVATE KEY BLOCK-----'

const record = (profile: Record<string, unknown>): Record<string, unknown> => ({
	keyID: '0xabc',
	profiles: [{ keyID: '0xabc', ...profile }],
})

const writeOf = (r: Record<string, unknown>) => buildShellRecordWriteCommand(1, r, 1)

describe('stripPublicPgpKeyContainers: public-only containers are removed, the rest stays refused', () => {
	it('positive: a bare public key string in profiles[].pgpKey is removed and the record writes', () => {
		const r = record({ pgpKey: PUB })
		const stripped = stripPublicPgpKeyContainers(r)
		expect((stripped.profiles as Array<Record<string, unknown>>)[0].pgpKey).toBeUndefined()
		expect(() => writeOf(stripped)).not.toThrow()
	})

	it('positive: an object holding only public attributes (keyID, publicKey, routes, origin) is removed and the record writes', () => {
		const r = record({ chatManager: { pgpKey: { keyID: '0xabc', publicKey: PUB, routes: 'r1', origin: 'auto' } } })
		const stripped = stripPublicPgpKeyContainers(r)
		expect(((stripped.profiles as Array<Record<string, unknown>>)[0].chatManager as Record<string, unknown>).pgpKey).toBeUndefined()
		expect(() => writeOf(stripped)).not.toThrow()
	})

	it('negative: an object with an unknown attribute is kept and the write is refused with pgp_field_not_allowed', () => {
		const r = record({ pgpKey: { publicKey: PUB, unexpectedAttr: 'x' } })
		const stripped = stripPublicPgpKeyContainers(r)
		expect((stripped.profiles as Array<Record<string, unknown>>)[0].pgpKey).toBeDefined()
		expect(() => writeOf(stripped)).toThrow(/^pgp_field_not_allowed/)
	})

	it('negative: a mixed public and private object is refused first with pgp_private_in_payload (never stripped)', () => {
		const r = record({ pgpKey: { publicKey: PUB, privateKeyArmor: PRIV } })
		expect(() => stripPublicPgpKeyContainers(r)).toThrow(/^pgp_private_in_payload/)
	})

	it('negative: an object whose content carries a private key block is refused with pgp_private_in_payload', () => {
		const r = record({ chatManager: { pgpKey: { keyID: '0xabc', publicKey: PUB, note: PRIV } } })
		expect(() => stripPublicPgpKeyContainers(r)).toThrow(/^pgp_private_in_payload/)
	})

	it('negative: an undecidable container (no public armor) is kept and refused with pgp_field_not_allowed', () => {
		const r = record({ pgpKey: { keyID: '0xabc' } })
		const stripped = stripPublicPgpKeyContainers(r)
		expect((stripped.profiles as Array<Record<string, unknown>>)[0].pgpKey).toBeDefined()
		expect(() => writeOf(stripped)).toThrow(/^pgp_field_not_allowed/)
	})

	it('does not change the input record', () => {
		const r = record({ pgpKey: PUB })
		stripPublicPgpKeyContainers(r)
		expect((r.profiles as Array<Record<string, unknown>>)[0].pgpKey).toBe(PUB)
	})
})
