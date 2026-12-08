/**
 * @jest-environment node
 *
 * J832 (D305 p3a): the decrypted account-key blob is strict UTF-8. A plaintext that is not valid UTF-8 is not text: the own read is
 * unknown (state error), nothing is judged invalid_private, nothing rotates and nothing is written. Valid UTF-8 that is not a private
 * key still rotates as invalid_private (p3 behaviour 4). SYNTHETIC values only.
 */
if (!(globalThis as { crypto?: unknown }).crypto) Object.defineProperty(globalThis, 'crypto', { value: require('crypto').webcrypto, configurable: true })
jest.mock('openpgp', () => ({
	readKey: async ({ armoredKey }: { armoredKey: string }) => ({
		isPrivate: () => armoredKey.includes('PRIVATE'),
		toPublic: () => ({ armor: () => 'DERIVED-PUBLIC-ARMOR' }),
	}),
}))
import { PgpTextError, openLegacyPgpBlob } from './pgpBlob'
import { readOwnPgpPrivateArmored, type OwnPgpBlobDeps } from './ownPgpBlob'
import { accountKeyOf, walletCore } from './walletCore'
import { classifyOwnPgp, pageRequestsRotate } from './pgpRestore'
import { publicArmorOfPrivateKey } from './pgpPrivateArmor'

const KEY_HEX = '11'.repeat(32) // synthetic account key, 32 bytes as lower-case hex
const EOA = '0x' + 'a'.repeat(40)
const PASSWORD = '0x' + KEY_HEX // the canonical legacy password form (walletCore legacyPasswordForms)
const NOT_UTF8 = new Uint8Array([0xc3, 0x28])
const PRIVATE_TEXT = '-----BEGIN PGP PRIVATE KEY BLOCK-----\nPRIVATE-SYNTH\n-----END PGP PRIVATE KEY BLOCK-----'

/** A legacy blob (base64 of IV || AES-GCM, key SHA-256(password)) over raw bytes, so a non-text plaintext can be sealed. */
async function sealRawLegacy(bytes: Uint8Array, password: string): Promise<string> {
	const keyBytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(Buffer.from(password, 'utf8'))))
	const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'AES-GCM' }, false, ['encrypt'])
	const iv = crypto.getRandomValues(new Uint8Array(12))
	const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes))
	const raw = new Uint8Array(12 + ct.length)
	raw.set(iv, 0)
	raw.set(ct, 12)
	return Buffer.from(raw).toString('base64')
}

const sealText = (text: string) => sealRawLegacy(new Uint8Array(Buffer.from(text, 'utf8')), PASSWORD)

/** Stubs for the write and state paths of the own read: each must stay untouched for a text failure. */
function readDeps(blob: string, over: Partial<OwnPgpBlobDeps> = {}) {
	const readChain = jest.fn(async () => blob)
	const writeChain = jest.fn(async () => true)
	const saveState = jest.fn(async () => undefined)
	const deps: OwnPgpBlobDeps = {
		core: walletCore,
		accountKey: accountKeyOf(EOA),
		readChain,
		writeChain,
		loadState: jest.fn(async () => null),
		saveState,
		now: () => 1,
		writesEnabled: true,
		...over,
	}
	return { deps, readChain, writeChain, saveState }
}

describe('J832: the decrypted account-key blob is strict UTF-8', () => {
	beforeAll(() => {
		expect(walletCore.unlock(KEY_HEX, EOA)).toBe(true)
	})
	afterAll(() => {
		walletCore.lock()
	})

	it('a plaintext that is not valid UTF-8 raises PgpTextError (the key was right), never a replacement character', async () => {
		await expect(openLegacyPgpBlob(await sealRawLegacy(NOT_UTF8, PASSWORD), PASSWORD)).rejects.toBeInstanceOf(PgpTextError)
	})

	it('the strictness covers overlong, surrogate, out-of-range and truncated sequences', async () => {
		const cases = [[0xc0, 0xaf], [0xed, 0xa0, 0x80], [0xf4, 0x90, 0x80, 0x80], [0xe2, 0x82]]
		for (const bytes of cases) {
			await expect(openLegacyPgpBlob(await sealRawLegacy(new Uint8Array(bytes), PASSWORD), PASSWORD)).rejects.toBeInstanceOf(PgpTextError)
		}
	})

	it('valid UTF-8 opens unchanged: text that is not a key is still text', async () => {
		await expect(openLegacyPgpBlob(await sealText('not a key'), PASSWORD)).resolves.toBe('not a key')
	})

	it('through the wallet module the text error is kept (not pgp_failed); a wrong account key still fails as pgp_failed', async () => {
		await expect(walletCore.pgpBlobLegacyOpen(accountKeyOf(EOA), await sealRawLegacy(NOT_UTF8, PASSWORD))).rejects.toBeInstanceOf(PgpTextError)
		const other = await sealRawLegacy(new Uint8Array(Buffer.from('x', 'utf8')), '0x' + '22'.repeat(32))
		await expect(walletCore.pgpBlobLegacyOpen(accountKeyOf(EOA), other)).rejects.toMatchObject({ code: 'pgp_failed' })
	})

	it('the own read of such a blob is unknown (state error): no write, no state record, and the read does not rotate', async () => {
		const { deps, readChain, writeChain, saveState } = readDeps(await sealRawLegacy(NOT_UTF8, PASSWORD))
		const result = await readOwnPgpPrivateArmored(deps)
		expect(result).toEqual({ state: 'error', armored: '', migrated: false })
		expect(readChain).toHaveBeenCalledTimes(1)
		expect(writeChain).not.toHaveBeenCalled()
		expect(saveState).not.toHaveBeenCalled()
		// The page judges a read state 'error' as an unreadable blob, not an unopenable one: no invalid_private, no rotation.
		const restore = classifyOwnPgp({
			read: { status: 'ok', userKeyID: 'K', routeKeyID: 'R', routeArmor: 'A', privateBlob: 'error' },
			localKeyID: '',
			hasLocalKey: false,
		})
		expect(restore.kind).toBe('read_error')
		expect(pageRequestsRotate(restore)).toBe(false)
	})

	it('valid UTF-8 text that is not a private key still reads ok and is judged invalid_private, which rotates (behaviour 4 holds)', async () => {
		const { deps, writeChain, saveState } = readDeps(await sealText('not a key'), { writesEnabled: false })
		const result = await readOwnPgpPrivateArmored(deps)
		expect(result.state).toBe('ok')
		expect(result.armored).toBe('not a key')
		const privateKeyValid = (await publicArmorOfPrivateKey(result.armored)) !== null
		const restore = classifyOwnPgp({
			read: { status: 'ok', userKeyID: 'K', routeKeyID: 'R', routeArmor: 'A', privateBlob: result.state },
			localKeyID: '',
			hasLocalKey: false,
			privateKeyValid,
		})
		expect(restore).toEqual({ kind: 'failure', code: 'pgp_invalid_private' })
		expect(pageRequestsRotate(restore)).toBe(true)
		expect(writeChain).not.toHaveBeenCalled()
		expect(saveState).not.toHaveBeenCalled()
	})

	it('reverse case: a usable private key in the decrypted text is not judged invalid', async () => {
		const { deps } = readDeps(await sealText(PRIVATE_TEXT), { writesEnabled: false })
		const result = await readOwnPgpPrivateArmored(deps)
		expect(result.state).toBe('ok')
		expect(await publicArmorOfPrivateKey(result.armored)).toBe('DERIVED-PUBLIC-ARMOR')
	})
})
