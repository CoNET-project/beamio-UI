/**
 * @jest-environment node
 *
 * D142 B2 clear retry (J432 Q1, J468): a failed device-counter clear only logs. The count stays (fail closed), and the clear it owes is
 * retried at the next clearing point (set, disable, new account, retired record) or at the next cold start.
 * - (a) a failed clear at set is logged and owed; the next clearing point (disable) clears the count and the owed mark.
 * - (b) a failed clear at set is retried at the next cold start (openWalletForStartup).
 * - (c) a failed clear at disable only logs: the disable still succeeds and the clear is owed.
 * The KDF here is a TEST DOUBLE (a fast Argon2id stand-in through the production injection points). SYNTHETIC values only.
 */
import { argon2idAsync } from '@noble/hashes/argon2'
import { setPasscodeKdfForTest, type PasscodeKdf } from './walletWrap'
import { setMnemonicKdfForTest } from './mnemonicCipherV3'
import {
	disableWalletPasscode,
	lockWalletSession,
	openWalletForStartup,
	resetWalletSession,
	setWalletPasscode,
	unlockWalletPasscode,
	type Loose,
	type WalletMeta,
	type WalletStores,
} from './walletVault'
import { LOCK_MS } from './passcodeBackoff'
import { CLEAR_OWED_KEY, type AtomicKeyValueDb, clearOwedStore, memoryAtomicKeyValueDb, passcodeAttemptRecordStore } from './passcodeWrapStore'
import { publishNativePwaLog } from '@/utils/cashTreesNativePwaLog'
import { webcrypto } from 'crypto'

jest.mock('../shellContext', () => ({ isShellContext: () => false }))
jest.mock('@/utils/cashTreesNativePwaLog', () => ({ publishNativePwaLog: jest.fn() }))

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
const KEY = '0x' + '11'.repeat(32)
const PASS = '395784'
const T0 = 1_800_000_000_000
/** The one device-wide counter bucket (B1). Written as a literal here so the test states the design. */
const DEVICE = 'device'
const PLAIN_INIT = { profiles: [{ keyID: EOA, privateKeyArmor: KEY }], mnemonicPhrase: MNEMONIC }

/** Fails the clear of the device counter (an update that would delete the record) while `failClears` is set; `failAllDevice` fails every device-counter write (the owed partial write too). Every other write is real. */
function harness() {
	let initJson: string = JSON.stringify(PLAIN_INIT)
	const db: AtomicKeyValueDb & { raw: Map<string, unknown> } = memoryAtomicKeyValueDb()
	const flaky = { failClears: false, failAllDevice: false }
	const meta = { failures: 0, nextAt: 0 } as WalletMeta
	const stores: WalletStores = {
		readInit: async () => JSON.parse(initJson),
		writeInit: async (d) => {
			initJson = JSON.stringify(d)
		},
		readMeta: async () => meta,
		writeMeta: async () => undefined,
		attemptsFor: (bucket: string) => {
			const real = passcodeAttemptRecordStore(db, bucket)
			return {
				read: () => real.read(),
				update: async (fn) => {
					if (bucket === DEVICE && (flaky.failAllDevice || (flaky.failClears && fn(await real.read()) === null))) throw new Error('injected_clear_failure')
					return real.update(fn)
				},
			}
		},
		clearOwed: () => clearOwedStore(db),
	}
	return { stores, db, flaky, stored: (): Loose => JSON.parse(initJson) }
}

/** A lock as the device counter holds it (the same record shape the store writes). */
const seedLock = (db: AtomicKeyValueDb, bucket: string) =>
	passcodeAttemptRecordStore(db, bucket).update(() => ({ failures: 3, lockedUntilMs: T0 + LOCK_MS, lastFailureMs: T0 }))

beforeEach(() => {
	resetWalletSession()
})

describe('D142 B2 clear retry: a failed device-counter clear only logs; the owed clear runs at the next clearing point or cold start', () => {
	it('(a) clearing retry at the next clearing point: a failed clear at set is logged and owed; the disable clears the count and the owed mark', async () => {
		const h = harness()
		await seedLock(h.db, DEVICE)
		h.flaky.failClears = true
		const plain = JSON.parse(JSON.stringify(await h.stores.readInit()))
		expect(await setWalletPasscode(h.stores, PASS, plain)).toEqual({ ok: true })
		expect(await passcodeAttemptRecordStore(h.db, DEVICE).read()).not.toBeNull()
		expect(publishNativePwaLog).toHaveBeenCalledWith('warn', expect.stringContaining('device counter not cleared'))
		expect(await clearOwedStore(h.db).read()).toBe(true)

		h.flaky.failClears = false
		lockWalletSession()
		// the lock is still counted (fail closed): the disable is judged after the lock time
		expect(await disableWalletPasscode(h.stores, PASS, T0 + LOCK_MS + 1)).toEqual({ ok: true })
		expect(await passcodeAttemptRecordStore(h.db, DEVICE).read()).toBeNull()
		expect(await clearOwedStore(h.db).read()).toBe(false)
	})

	it('(b) clearing retry at the next cold start: a failed clear at set is retried by openWalletForStartup', async () => {
		const h = harness()
		await seedLock(h.db, DEVICE)
		h.flaky.failClears = true
		const plain = JSON.parse(JSON.stringify(await h.stores.readInit()))
		expect(await setWalletPasscode(h.stores, PASS, plain)).toEqual({ ok: true })
		expect(await passcodeAttemptRecordStore(h.db, DEVICE).read()).not.toBeNull()

		h.flaky.failClears = false
		// the next cold start: the page record is read and opened (its status is not the point here; the owed clear is)
		await openWalletForStartup(h.stores, h.stored())
		expect(await passcodeAttemptRecordStore(h.db, DEVICE).read()).toBeNull()
	})

	it('(c) a failed clear at disable only logs: the disable still succeeds and the clear is owed', async () => {
		const h = harness()
		const plain = JSON.parse(JSON.stringify(await h.stores.readInit()))
		expect(await setWalletPasscode(h.stores, PASS, plain)).toEqual({ ok: true })
		lockWalletSession()

		h.flaky.failClears = true
		expect(await disableWalletPasscode(h.stores, PASS, T0)).toEqual({ ok: true })
		expect(publishNativePwaLog).toHaveBeenCalledWith('warn', expect.stringContaining('device counter not cleared'))
		expect(await clearOwedStore(h.db).read()).toBe(true)
	})
})

/** D142 C6 (J484 第 1 条): the owed mark records the device counter at the failed clear. The cold-start retry clears only the errors it counted;
 * the errors counted after it stay, and so does their cooldown. */
describe('D142 C6 owed clear: the cold-start retry clears only the errors counted up to its mark', () => {
	/** Sets the device counter to `failures` (errors counted after a mark are the count above the mark). */
	const seedCount = (db: AtomicKeyValueDb, failures: number) =>
		passcodeAttemptRecordStore(db, DEVICE).update(() => ({ failures, lockedUntilMs: T0 + LOCK_MS + 1_000, lastFailureMs: T0 + 1_000 }))
	const countOf = async (db: AtomicKeyValueDb) => (await passcodeAttemptRecordStore(db, DEVICE).read())?.failures ?? null

	it('R1: a cold start clears the errors counted up to the mark and keeps the two counted after it (count 2)', async () => {
		const h = harness()
		await seedLock(h.db, DEVICE)
		h.flaky.failClears = true
		const plain = JSON.parse(JSON.stringify(await h.stores.readInit()))
		expect(await setWalletPasscode(h.stores, PASS, plain)).toEqual({ ok: true })
		await seedCount(h.db, 5)
		h.flaky.failClears = false
		await openWalletForStartup(h.stores, h.stored())
		expect(await countOf(h.db)).toBe(2)
		expect(await clearOwedStore(h.db).read()).toBe(false)
	})

	it('R2: a cold start whose clear keeps failing keeps the mark and the count, however many cold starts run', async () => {
		const h = harness()
		await seedLock(h.db, DEVICE)
		h.flaky.failClears = true
		const plain = JSON.parse(JSON.stringify(await h.stores.readInit()))
		expect(await setWalletPasscode(h.stores, PASS, plain)).toEqual({ ok: true })
		h.flaky.failAllDevice = true
		await openWalletForStartup(h.stores, h.stored())
		await openWalletForStartup(h.stores, h.stored())
		await openWalletForStartup(h.stores, h.stored())
		expect(await clearOwedStore(h.db).read()).toBe(true)
		expect(await countOf(h.db)).toBe(3)
		h.flaky.failClears = false
		h.flaky.failAllDevice = false
		await openWalletForStartup(h.stores, h.stored())
		expect(await countOf(h.db)).toBeNull()
		expect(await clearOwedStore(h.db).read()).toBe(false)
	})

	it('R3: a malformed mark (the old shape, with no count) reads as not owed: the cold start does not clear the count', async () => {
		const h = harness()
		await seedLock(h.db, DEVICE)
		h.db.raw.set(CLEAR_OWED_KEY, { owed: true })
		await openWalletForStartup(h.stores, h.stored())
		expect(await countOf(h.db)).toBe(3)
	})

	it('R4: a landed clear (a correct unlock clears the count) removes the mark, so a later cold start does not clear the errors counted after it', async () => {
		const h = harness()
		await seedLock(h.db, DEVICE)
		h.flaky.failClears = true
		const plain = JSON.parse(JSON.stringify(await h.stores.readInit()))
		expect(await setWalletPasscode(h.stores, PASS, plain)).toEqual({ ok: true })
		h.flaky.failClears = false
		expect(await unlockWalletPasscode(h.stores, PASS, T0 + LOCK_MS + 1)).toMatchObject({ ok: true })
		expect(await clearOwedStore(h.db).read()).toBe(false)
		await seedCount(h.db, 5)
		await openWalletForStartup(h.stores, h.stored())
		expect(await countOf(h.db)).toBe(5)
	})
})

/** D142 c8 (J493 第五清零点, Peter 2026-12-07): a correct unlock clears the whole device counter bucket (walletVault.ts, unlockCore, the clear
 * that lands on success). Deleting that clear turns this case red (the mutation control). */
describe('D142 c8 fifth clearing point: a correct unlock clears the whole device counter', () => {
	it('a correct unlock with errors counted on the device counter clears the whole bucket and the owed mark', async () => {
		const h = harness()
		const plain = JSON.parse(JSON.stringify(await h.stores.readInit()))
		expect(await setWalletPasscode(h.stores, PASS, plain)).toEqual({ ok: true })
		await passcodeAttemptRecordStore(h.db, DEVICE).update(() => ({ failures: 2, lockedUntilMs: 0, lastFailureMs: T0 }))
		expect(await passcodeAttemptRecordStore(h.db, DEVICE).read()).not.toBeNull()
		expect(await unlockWalletPasscode(h.stores, PASS, T0 + 1_000_000)).toMatchObject({ ok: true })
		expect(await passcodeAttemptRecordStore(h.db, DEVICE).read()).toBeNull()
		expect(await clearOwedStore(h.db).read()).toBe(false)
	})
})
