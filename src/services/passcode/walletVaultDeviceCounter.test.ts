/**
 * @jest-environment node
 *
 * D142 B1 (J432 Q1/Q2; outline T1-4, T1-5, T1-6, the session binding and clearing points 1 and 2).
 * - One device-wide counter bucket. A keyID rewrite does not move the count; the count is cleared only by a completed passcode set and a completed
 *   passcode disable (and the other clearing points, which are tested where they live).
 * - The unlock decides by the mnemonic only. A keyID that differs from the derived address does not block it; the result carries the derived address.
 * - A non-mnemonic slot whose AAD names the old keyID does not block the unlock; it keeps its stored bytes.
 * - The unlocked session is bound to the record's wrap salt, not to a keyID.
 * The KDF here is a TEST DOUBLE (a fast Argon2id stand-in through the production injection points). SYNTHETIC values only.
 */
import { argon2idAsync } from '@noble/hashes/argon2'
import { setPasscodeKdfForTest, type PasscodeKdf } from './walletWrap'
import { setMnemonicKdfForTest } from './mnemonicCipherV3'
import {
	disableWalletPasscode,
	lockWalletSession,
	openWalletForStartup,
	passcodeSessionUnlockedFor,
	resetWalletSession,
	sessionAccountOf,
	setWalletPasscode,
	unlockWalletPasscode,
	type Loose,
	type WalletMeta,
	type WalletStores,
} from './walletVault'
import { LOCK_MS } from './passcodeBackoff'
import { type AtomicKeyValueDb, memoryAtomicKeyValueDb, passcodeAttemptRecordStore } from './passcodeWrapStore'
import { webcrypto } from 'crypto'

jest.mock('../shellContext', () => ({ isShellContext: () => false }))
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

const MNEMONIC = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
const EOA = '0x9858effd232b4033e47d90003d41ec34ecaeda94' // the address derived from MNEMONIC
const OTHER = '0x' + '22'.repeat(20) // a keyID that is not the derived address
const KEY = '0x' + '11'.repeat(32)
const PASS = '395784'
const WRONG = '571936'
const T0 = 1_800_000_000_000
/** The one device-wide counter bucket (B1). Written as a literal here so the test states the design. */
const DEVICE = 'device'

const PLAIN_INIT = { profiles: [{ keyID: EOA, privateKeyArmor: KEY }], mnemonicPhrase: MNEMONIC }

function harness(initObj: Loose = PLAIN_INIT) {
	let initJson: string = JSON.stringify(initObj)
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
		db,
		stored: (): Loose => JSON.parse(initJson),
		setStored: (d: Loose) => {
			initJson = JSON.stringify(d)
		},
	}
}

async function setUp(h: ReturnType<typeof harness>) {
	const plain = JSON.parse(JSON.stringify(await h.stores.readInit()))
	const r = await setWalletPasscode(h.stores, PASS, plain)
	expect(r).toEqual({ ok: true })
	lockWalletSession()
}

/** A lock as the counter holds it (the same record shape the store writes). */
const seedLock = (db: AtomicKeyValueDb, bucket: string) =>
	passcodeAttemptRecordStore(db, bucket).update(() => ({ failures: 3, lockedUntilMs: T0 + LOCK_MS, lastFailureMs: T0 }))

beforeEach(() => {
	resetWalletSession()
})

describe('B1 device counter: the mnemonic decides, no account field does', () => {
	it('T1-1: a V4 record without any keyID: the unlock opens the session, the session check holds and the account is the derived address (no re-lock)', async () => {
		const h = harness()
		await setUp(h)
		const d = h.stored()
		delete d.profiles[0].keyID
		h.setStored(d)

		const r = await unlockWalletPasscode(h.stores, PASS, T0)
		expect(r).toMatchObject({ ok: true, eoa: EOA })
		expect(passcodeSessionUnlockedFor(h.stored())).toBe(true)
		expect(await sessionAccountOf(h.stored())).toBe(EOA)
	})

	it('T1-4: a keyID that differs from the derived address still unlocks; the result carries the derived address and no identity field', async () => {
		const h = harness()
		await setUp(h)
		const d = h.stored()
		d.profiles[0].keyID = OTHER
		h.setStored(d)

		const r = await unlockWalletPasscode(h.stores, PASS, T0)
		expect(r).toMatchObject({ ok: true, eoa: EOA })
		expect(r).not.toHaveProperty('identity')
	})

	it('T1-5: rewriting the keyID does not move the failed-attempt count; the count continues and locks on the third wrong input', async () => {
		const h = harness()
		await setUp(h)
		expect(await unlockWalletPasscode(h.stores, WRONG, T0)).toMatchObject({ ok: false, reason: 'wrong_passcode', attempts: 1 })
		expect(await unlockWalletPasscode(h.stores, WRONG, T0 + 1)).toMatchObject({ ok: false, reason: 'wrong_passcode', attempts: 2 })

		const d = h.stored()
		d.profiles[0].keyID = OTHER
		h.setStored(d)

		expect(await unlockWalletPasscode(h.stores, WRONG, T0 + 2)).toMatchObject({ ok: false, reason: 'wrong_passcode', attempts: 3, retryAfterMs: LOCK_MS })
	})

	it('T1-6: a slot whose AAD names the old keyID does not block the unlock, and that slot keeps its stored bytes', async () => {
		const h = harness()
		await setUp(h)
		const before = h.stored().profiles[0].privateKeyArmor
		const d = h.stored()
		d.profiles[0].keyID = OTHER
		h.setStored(d)

		const r = await unlockWalletPasscode(h.stores, PASS, T0)
		expect(r.ok).toBe(true)
		if (!r.ok) return
		expect(r.data.profiles[0].privateKeyArmor).toEqual(before)
	})

	it('the open of the same record at startup loads after a successful unlock, even when the keyID was rewritten', async () => {
		const h = harness()
		await setUp(h)
		expect((await unlockWalletPasscode(h.stores, PASS, T0)).ok).toBe(true)
		const d = h.stored()
		d.profiles[0].keyID = OTHER
		h.setStored(d)

		expect((await openWalletForStartup(h.stores, h.stored())).status).toBe('loaded')
	})

	it('the unlocked session is bound to the record salt: a keyID change keeps it, another record’s salt does not match it', async () => {
		const h = harness()
		await setUp(h)
		expect((await unlockWalletPasscode(h.stores, PASS, T0)).ok).toBe(true)
		expect(passcodeSessionUnlockedFor(h.stored())).toBe(true)
		const renamed = h.stored()
		renamed.profiles[0].keyID = OTHER
		expect(passcodeSessionUnlockedFor(renamed)).toBe(true)

		// another record (its own salt) while this record's session is live: the session key must not match it (no setUp here: it would drop the session)
		const foreign = h.stored()
		;(foreign.mnemonicPhrase as { salt?: string }).salt = 'AAAAAAAAAAAAAAAAAAAAAA=='
		expect(passcodeSessionUnlockedFor(foreign)).toBe(false)
	})

	it('clearing point 1: a completed passcode set clears the device counter (a lock left in it does not survive the set)', async () => {
		const h = harness()
		// the counter the old and the new design read: both hold a lock, so the test is red before the change and red again if the clear is removed
		await seedLock(h.db, EOA)
		await seedLock(h.db, DEVICE)
		const plain = JSON.parse(JSON.stringify(await h.stores.readInit()))
		expect(await setWalletPasscode(h.stores, PASS, plain)).toEqual({ ok: true })
		lockWalletSession()

		expect(await unlockWalletPasscode(h.stores, PASS, T0 + 1000)).toMatchObject({ ok: true })
	})

	it('clearing point 2: a completed passcode disable clears the device counter', async () => {
		const h = harness()
		await setUp(h)
		await passcodeAttemptRecordStore(h.db, EOA).update(() => ({ failures: 2, lockedUntilMs: 0, lastFailureMs: T0 - 1000 }))
		await passcodeAttemptRecordStore(h.db, DEVICE).update(() => ({ failures: 2, lockedUntilMs: 0, lastFailureMs: T0 - 1000 }))

		expect(await disableWalletPasscode(h.stores, PASS, T0)).toEqual({ ok: true })
		expect(await passcodeAttemptRecordStore(h.db, DEVICE).read()).toBeNull()
	})
})
