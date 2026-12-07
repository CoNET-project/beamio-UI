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
	type Loose,
	type WalletMeta,
	type WalletStores,
} from './walletVault'
import { LOCK_MS } from './passcodeBackoff'
import { type AtomicKeyValueDb, clearOwedStore, memoryAtomicKeyValueDb, passcodeAttemptRecordStore } from './passcodeWrapStore'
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

/** Fails the clear of the device counter (an update that would delete the record) while `failClears` is set. Every other write is real. */
function harness() {
	let initJson: string = JSON.stringify(PLAIN_INIT)
	const db: AtomicKeyValueDb & { raw: Map<string, unknown> } = memoryAtomicKeyValueDb()
	const flaky = { failClears: false }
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
					if (flaky.failClears && bucket === DEVICE && fn(await real.read()) === null) throw new Error('injected_clear_failure')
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
