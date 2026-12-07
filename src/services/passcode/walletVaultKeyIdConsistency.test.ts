/**
 * @jest-environment node
 *
 * D142 B1 (A-02, A-03, R5, J432 Q1): the account is the address of the opened mnemonic. No keyID, envelope eoa or record field is compared at unlock.
 * A keyID that no longer matches the mnemonic still unlocks, returns the data and keeps the session key, which is bound to the envelope salt.
 * The attempt counter is one device bucket, so a keyID rewrite neither moves nor clears it. The KDF is a TEST DOUBLE (a fast Argon2id stand-in
 * through the injection points). SYNTHETIC values only; nothing touches real storage.
 */
import { argon2idAsync } from '@noble/hashes/argon2'
import { setPasscodeKdfForTest, type PasscodeKdf } from './walletWrap'
import { setMnemonicKdfForTest } from './mnemonicCipherV3'
import {
	changeWalletPasscode,
	passcodeSessionUnlockedFor,
	lockWalletSession,
	resetWalletSession,
	sessionAccountOf,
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
const NEW_PASS = '581329'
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
		attemptsFor: (bucket: string) => passcodeAttemptRecordStore(db, bucket),
	}
	return {
		stores,
		stored: () => initJson,
		// the one device counter (J432 Q1): the same record for every account and every keyID
		record: () => (db.raw.get('passcodeAttempt:device') ?? null) as Record<string, number> | null,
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

describe('the account is the address of the opened mnemonic; no record field is compared at unlock', () => {
	it('control: the keyID agrees, the passcode opens, the data is returned and the session key is kept', async () => {
		const h = await setUp()
		const r = await unlockWalletPasscode(h.stores, PASS, T0)
		expect(r.ok).toBe(true)
		if (!r.ok) return
		expect('data' in r && typeof (r as { data?: { mnemonicPhrase?: unknown } }).data?.mnemonicPhrase).toBe('string')
		expect(passcodeSessionUnlockedFor(await h.stores.readInit())).toBe(true)
		expect(await sessionAccountOf(await h.stores.readInit())).toBe(EOA)
	})

	it('a keyID that no longer matches the mnemonic still unlocks: data returned, session kept, stored record unchanged', async () => {
		const h = await setUp()
		await tamper(h, (d) => {
			;(d.profiles as Array<{ keyID: string }>)[0].keyID = OTHER
		})
		const before = h.stored()
		const r = await unlockWalletPasscode(h.stores, PASS, T0)
		expect(r.ok).toBe(true)
		if (!r.ok) return
		expect('data' in r && typeof (r as { data?: { mnemonicPhrase?: unknown } }).data?.mnemonicPhrase).toBe('string')
		expect(passcodeSessionUnlockedFor(await h.stores.readInit())).toBe(true)
		expect(h.stored()).toBe(before)
	})

	it('the session key from an earlier unlock survives a keyID rewrite (the session is bound to the envelope salt, not the keyID)', async () => {
		const h = await setUp()
		expect((await unlockWalletPasscode(h.stores, PASS, T0)).ok).toBe(true)
		expect(passcodeSessionUnlockedFor(await h.stores.readInit())).toBe(true)
		await tamper(h, (d) => {
			;(d.profiles as Array<{ keyID: string }>)[0].keyID = OTHER
		})
		expect(passcodeSessionUnlockedFor(await h.stores.readInit())).toBe(true)
	})

	it('a keyID rewrite does not move or clear the attempt count: a wrong passcode is counted on the device bucket', async () => {
		const h = await setUp()
		await tamper(h, (d) => {
			;(d.profiles as Array<{ keyID: string }>)[0].keyID = OTHER
		})
		await unlockWalletPasscode(h.stores, '000000', T0)
		expect(h.record()?.failures).toBe(1)
	})

	it('an envelope eoa field that no longer matches is not read (a V4 envelope carries none): the unlock succeeds and the account is the mnemonic address', async () => {
		const h = await setUp()
		await tamper(h, (d) => {
			;(d.mnemonicPhrase as { eoa: string }).eoa = OTHER
		})
		const r = await unlockWalletPasscode(h.stores, PASS, T0)
		expect(r.ok).toBe(true)
		expect(passcodeSessionUnlockedFor(await h.stores.readInit())).toBe(true)
		expect(await sessionAccountOf(await h.stores.readInit())).toBe(EOA)
	})

	it('change passcode after a keyID rewrite works: the account comes from the mnemonic, and the new passcode opens the record', async () => {
		const h = await setUp()
		await tamper(h, (d) => {
			;(d.profiles as Array<{ keyID: string }>)[0].keyID = OTHER
		})
		expect(await changeWalletPasscode(h.stores, PASS, NEW_PASS, T0)).toEqual({ ok: true })
		lockWalletSession()
		const r = await unlockWalletPasscode(h.stores, NEW_PASS, T0 + 1)
		expect(r.ok).toBe(true)
	})
})
