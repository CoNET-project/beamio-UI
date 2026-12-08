/**
 * @jest-environment node
 *
 * J823 (D305 p3), page side: the own PGP backup judgements (behaviours 1 to 4, and the cleanup of 5 and 6). Pure cases on
 * classifyOwnPgp and pageRequestsRotate, the private-key check with a mocked openpgp, and source checks of the chat.ts wiring.
 * SYNTHETIC values only.
 */
import { readFileSync } from 'fs'
import { join } from 'path'
import type { OwnChainRead } from './chatOwnRoutePlan'
import { classifyOwnPgp, pageRequestsRotate } from './pgpRestore'
import { publicArmorOfPrivateKey } from './pgpPrivateArmor'

jest.mock('openpgp', () => ({
	readKey: async ({ armoredKey }: { armoredKey: string }) => {
		if (armoredKey.includes('BROKEN')) throw new Error('armor checksum')
		const isPrivate = armoredKey.includes('PRIVATE')
		return {
			isPrivate: () => isPrivate,
			toPublic: () => ({ armor: () => 'DERIVED-PUBLIC-ARMOR' }),
		}
	},
}))

const ACCOUNT_ID = 'ABCDEF0123456789'
const ok = (privateBlob: 'ok' | 'missing' | 'error' | 'undecryptable', userKeyID = ACCOUNT_ID): OwnChainRead => ({
	status: 'ok',
	userKeyID,
	routeKeyID: 'R',
	routeArmor: 'ARMOR',
	privateBlob,
})
const ERR: OwnChainRead = { status: 'error', reason: 'rpc' }
const PRIVATE_ARMOR = '-----BEGIN PGP PRIVATE KEY BLOCK-----\nPRIVATE-SYNTH\n-----END PGP PRIVATE KEY BLOCK-----'
const PUBLIC_ARMOR = '-----BEGIN PGP PUBLIC KEY BLOCK-----\nPUBLIC-SYNTH\n-----END PGP PUBLIC KEY BLOCK-----'
const chatSource = readFileSync(join(__dirname, 'chat.ts'), 'utf8')

describe('J823 行为 1: a chain user key that differs from the local key is silently rotated (no notice, no failure page)', () => {
	it('the mismatch is classified as pgp_fingerprint_mismatch and sets the rotate flag', () => {
		const c = classifyOwnPgp({ read: ok('ok', 'FFFFFFFFFFFFFFFF'), localKeyID: ACCOUNT_ID, hasLocalKey: true })
		expect(c).toEqual({ kind: 'failure', code: 'pgp_fingerprint_mismatch' })
		expect(pageRequestsRotate(c)).toBe(true)
	})

	it('反例: a matching key sets no flag, and a working account with a missing backup keeps its key', () => {
		expect(pageRequestsRotate(classifyOwnPgp({ read: ok('ok'), localKeyID: ACCOUNT_ID, hasLocalKey: true }))).toBe(false)
		expect(pageRequestsRotate(classifyOwnPgp({ read: ok('missing'), localKeyID: ACCOUNT_ID, hasLocalKey: true }))).toBe(false)
	})

	it('the initChat branch asks the worker to rotate and returns; the stop branch is kept for the other failures (source)', () => {
		const silent = chatSource.indexOf('silent rotation by the worker (rotateOwnPgp), no notice')
		const stop = chatSource.indexOf('initChat stopped: ${pgpState.code}')
		expect(silent).toBeGreaterThan(0)
		expect(stop).toBeGreaterThan(silent)
		expect(chatSource).toMatch(/if \(pgpState\.kind === 'failure' && pageRequestsRotate\(pgpState\)\) \{[\s\S]{0,900}await firstOpenAnswer\(profile, allNodes \?\? \[\], true, await ownKeySnapshotOf\([\s\S]{0,300}\n\t+return\n/)
	})
})

describe('J823 行为 2: a missing chain registration is no history (no write, no rotation, no wait); a derived public key continues', () => {
	it('a registration that is missing (no chain user key) is pgp_registration_missing and sets no flag, restore and working account alike', () => {
		const noRegistration = ok('ok', '')
		const restore = classifyOwnPgp({ read: noRegistration, localKeyID: '', hasLocalKey: false })
		expect(restore).toEqual({ kind: 'failure', code: 'pgp_registration_missing' })
		expect(pageRequestsRotate(restore)).toBe(false)
		const working = classifyOwnPgp({ read: noRegistration, localKeyID: ACCOUNT_ID, hasLocalKey: true })
		expect(working).toEqual({ kind: 'failure', code: 'pgp_registration_missing' })
		expect(pageRequestsRotate(working)).toBe(false)
	})

	it('反例: a present registration keeps the decision (no registration_missing)', () => {
		expect(classifyOwnPgp({ read: ok('ok'), localKeyID: '', hasLocalKey: false })).toEqual({ kind: 'ok' })
	})

	it('a usable private key with a missing public armor derives the public key; the no-history result is returned, not null (source)', async () => {
		expect(await publicArmorOfPrivateKey(PRIVATE_ARMOR)).toBe('DERIVED-PUBLIC-ARMOR')
		expect(chatSource).toMatch(/return 'no_history'/)
		expect(chatSource).toMatch(/if \(pgpData === 'no_history'\) \{/)
		const derive = chatSource.indexOf('J823 行为 2: a readable record whose backup opens')
		expect(derive).toBeGreaterThan(0)
		expect(chatSource.slice(derive, derive + 700)).toContain('publicKey: derivedPublic')
		expect(chatSource).toMatch(/publicKey: keyInfo\.publicArmored \|\| derivedPublic/)
	})
})

describe('J823 行为 3 and 4: the decrypted backup is a private key, or it is invalid_private and silently rotated; other armor is never a pgpKey', () => {
	it('a public key armor, plain text, an empty text and a broken armor are not private keys', async () => {
		expect(await publicArmorOfPrivateKey(PUBLIC_ARMOR)).toBeNull()
		expect(await publicArmorOfPrivateKey('not a key at all')).toBeNull()
		expect(await publicArmorOfPrivateKey('   ')).toBeNull()
		expect(await publicArmorOfPrivateKey('-----BEGIN PGP PRIVATE KEY BLOCK-----\nBROKEN\n')).toBeNull()
	})

	it('a decrypted text that is not a private key is invalid_private and sets the flag', () => {
		const c = classifyOwnPgp({ read: ok('ok'), localKeyID: '', hasLocalKey: false, privateKeyValid: false })
		expect(c).toEqual({ kind: 'failure', code: 'pgp_invalid_private' })
		expect(pageRequestsRotate(c)).toBe(true)
	})

	it('反例: a usable private key is not judged invalid, and a failed blob read or a failed chain read still waits and never rotates', () => {
		expect(classifyOwnPgp({ read: ok('ok'), localKeyID: '', hasLocalKey: false, privateKeyValid: true })).toEqual({ kind: 'ok' })
		const blobError = classifyOwnPgp({ read: ok('error'), localKeyID: '', hasLocalKey: false, privateKeyValid: false })
		expect(blobError.kind).toBe('read_error')
		expect(pageRequestsRotate(blobError)).toBe(false)
		expect(pageRequestsRotate(classifyOwnPgp({ read: ERR, localKeyID: '', hasLocalKey: false, privateKeyValid: false }))).toBe(false)
	})

	it('the private-key check gates every key the page returns, both the chain path and the own record (source)', () => {
		expect(chatSource).toMatch(/publicArmorOfPrivateKey\(keyInfo\.privateArmored\)/)
		expect(chatSource).toMatch(/const privateKeyValid = own\.privateArmored \? \(await publicArmorOfPrivateKey\(own\.privateArmored\)\) !== null : undefined/)
	})
})

describe('J823 行为 5 and 6: the boolean regiestChatRoute and the replace_not_supported key are removed', () => {
	it('chat.ts exports no boolean regiestChatRoute; the outcome and native forms stay', () => {
		expect(chatSource).not.toMatch(/export const regiestChatRoute = /)
		expect(chatSource).toMatch(/export const regiestChatRouteOutcome = /)
		expect(chatSource).toMatch(/export const regiestChatRouteNative = /)
	})

	it('the locale key is gone from both locales and from the i18n test, and pgp_restore_not_ready is gone from pgpRestore.ts', () => {
		const locale = (name: string) => readFileSync(join(__dirname, '..', 'locale', name), 'utf8')
		expect(locale('en.json')).not.toContain('chat.replace_not_supported')
		expect(locale('zh-CN.json')).not.toContain('chat.replace_not_supported')
		expect(locale('chatCopy.i18n.test.ts')).not.toContain('chat.replace_not_supported')
		expect(readFileSync(join(__dirname, 'pgpRestore.ts'), 'utf8')).not.toContain('pgp_restore_not_ready')
	})
})
