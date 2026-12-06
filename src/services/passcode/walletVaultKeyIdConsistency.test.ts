/**
 * @jest-environment node
 *
 * The keyID consistency at unlock: the derived address of the opened mnemonic, the envelope eoa and the page record keyID must agree.
 * A disagreement is an account mismatch: no session key is kept, no plaintext is returned, the stored record is unchanged. An envelope
 * whose eoa no longer matches its ciphertext is still refused by the decrypt (the existing refusal). The KDF is a TEST DOUBLE
 * (a fast Argon2id stand-in through the injection points). SYNTHETIC values only; nothing touches real storage.
 */
import { argon2idAsync } from '@noble/hashes/argon2'
import { setPasscodeKdfForTest, type PasscodeKdf } from './walletWrap'
import { setMnemonicKdfForTest } from './mnemonicCipherV3'
import {
	changeWalletPasscode,
	lockWalletSession,
	passcodeSessionUnlocked,
	resetWalletSession,
	setWalletPasscode,
	unlockWalletPasscode,
	type WalletMeta,
	type WalletStores,
} from './walletVault'
import { type AtomicKeyValueDb, memoryAtomicKeyValueDb, passcodeAttemptRecordStore } from './passcodeWrapStore'
import { webcrypto } from 'crypto'

jest.mock('../shellContext', () => ({ isShellContext: () => false }))
// TEST DOUBLE ONLY: a fast Argon2id stand-in through the production injection points
const fastArgon2: PasscodeKdf = (password, salt, opts) => argon2idAsync(password, salt, { ...opts, m: 1024, t: 1, p: 1 })
beforeAll(() => {
	setPasscodeKdfForTest(fastArgon2)
	setMnemonicKdfForTest(fastArgon2)
})
afterAll(() => {
	setPasscodeKdfForTest(null)
	setMnemonicKdfForTest(null)
})
if (!(globalThis as { crypto?: { getRandomValues?: unknown } }).crypto?.getRandomValues) {
	Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true })
}

// The public BIP-39 test phrase and its address (synthetic, not a real account)
const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
const EOA = '0x9858effd232b4033e47d90003d41ec34ecaeda94'
const OTHER = '0x' + '77'.repeat(20)
const PASS = '395784'
const T0 = 1_800_000_000_000

function harness() {
	let initJson: string = JSON.stringify({ profiles: [{ keyID: EOA }], mnemonicPhrase: PHRASE })
	const db: AtomicKeyValueDb & { raw: Map<string, unknown> } = memoryAtomicKeyValueDb()
	const meta = { failures: 0, nextAt: 0 } as WalletMeta
	const stores: WalletStores = {
		readInit: async () => JSON.parse(initJson),
		writeInit: async (d) => {
			initJson = JSON.stringify(d)
		},
		readMeta: async () => meta,
		writeMeta: async () => undefined,
		attemptsFor: (e: string) => passcodeAttemptRecordStore(db, e),
	}
	return {
		stores,
		stored: () => initJson,
		// the attempt count is kept under the page record keyID (the account the vault counts for)
		record: (acct: string) => (db.raw.get(`passcodeAttempt:${acct.toLowerCase()}`) ?? null) as Record<string, number> | null,
	}
}

async function tamper(h: ReturnType<typeof harness>, edit: (d: Record<string, unknown>) => void): Promise<void> {
	const d = JSON.parse(JSON.stringify(await h.stores.readInit())) as Record<string, unknown>
	edit(d)
	await h.stores.writeInit(d)
}

async function setUp(): Promise<ReturnType<typeof harness>> {
	resetWalletSession()
	const h = harness()
	const plain = JSON.parse(JSON.stringify(await h.stores.readInit()))
	expect(await setWalletPasscode(h.stores, PASS, plain)).toEqual({ ok: true })
	lockWalletSession()
	return h
}

beforeEach(() => {
	resetWalletSession()
})

describe('the derived address, the envelope eoa and the page record keyID agree at unlock', () => {
	it('control: the three agree, the passcode opens, the data is returned and the session key is kept', async () => {
		const h = await setUp()
		const r = await unlockWalletPasscode(h.stores, PASS, T0)
		expect(r.ok).toBe(true)
		if (!r.ok) return
		expect(r.identity).toBe('match')
		expect('data' in r && typeof (r as { data?: { mnemonicPhrase?: unknown } }).data?.mnemonicPhrase).toBe('string')
		expect(passcodeSessionUnlocked(EOA)).toBe(true)
	})

	it('keyID differs from the envelope eoa: mismatch, no data, no session key, the stored record unchanged', async () => {
		const h = await setUp()
		await tamper(h, (d) => {
			;(d.profiles as Array<{ keyID: string }>)[0].keyID = OTHER
		})
		const before = h.stored()
		const r = await unlockWalletPasscode(h.stores, PASS, T0)
		expect(r).toEqual({ ok: true, identity: 'mismatch' })
		expect('data' in r).toBe(false)
		expect(passcodeSessionUnlocked(EOA)).toBe(false)
		expect(passcodeSessionUnlocked(OTHER)).toBe(false)
		expect(h.stored()).toBe(before)
	})

	it('a mismatch drops a session key kept by an earlier successful unlock', async () => {
		const h = await setUp()
		expect((await unlockWalletPasscode(h.stores, PASS, T0)).ok).toBe(true)
		expect(passcodeSessionUnlocked(EOA)).toBe(true)
		await tamper(h, (d) => {
			;(d.profiles as Array<{ keyID: string }>)[0].keyID = OTHER
		})
		expect(await unlockWalletPasscode(h.stores, PASS, T0 + 1)).toEqual({ ok: true, identity: 'mismatch' })
		expect(passcodeSessionUnlocked(EOA)).toBe(false)
	})

	it('a mismatch does not clear the attempt count (the passcode is not a success for the account)', async () => {
		const h = await setUp()
		await tamper(h, (d) => {
			;(d.profiles as Array<{ keyID: string }>)[0].keyID = OTHER
		})
		await unlockWalletPasscode(h.stores, PASS, T0)
		expect(h.record(OTHER)?.failures).toBe(1)
	})

	it('the envelope eoa differs from its ciphertext: the existing refusal (wrong passcode, counted), not a mismatch', async () => {
		const h = await setUp()
		await tamper(h, (d) => {
			;(d.mnemonicPhrase as { eoa: string }).eoa = OTHER
		})
		const r = await unlockWalletPasscode(h.stores, PASS, T0)
		expect(r.ok).toBe(false)
		if (r.ok) return
		expect(r.reason).toBe('wrong_passcode')
		expect(passcodeSessionUnlocked(EOA)).toBe(false)
	})

	it('change passcode refuses a mismatch: nothing is read as a passcode to change from, the record is unchanged', async () => {
		const h = await setUp()
		await tamper(h, (d) => {
			;(d.profiles as Array<{ keyID: string }>)[0].keyID = OTHER
		})
		const before = h.stored()
		const r = await changeWalletPasscode(h.stores, PASS, '246810', T0)
		expect(r).toEqual({ ok: false, reason: 'error' })
		expect(h.stored()).toBe(before)
	})
})
