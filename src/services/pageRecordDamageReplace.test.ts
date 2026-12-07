/**
 * @jest-environment node
 *
 * F1: a page record whose damage is deterministic (an invalid mnemonic, an unparseable copy, or a record with no mnemonic) is replaced by
 * a valid mnemonic of the same account, on two paths: the adoption of a pre-read mnemonic (persistPageIdbMnemonic with replaceDamaged) and the
 * onboarding import in the shell (persistInitRecord inside the onboarding scope of the owner). The damaged bytes are kept aside first, never
 * deleted; a failed retention writes nothing and keeps the refusal. Every other unknown state (locked, vault_unreadable, timeout, read_failed,
 * derive_unavailable, unrecognized_secret) and a valid record of another account are refused, and the stored bytes do not change.
 * Harness as persistRegression.test.ts (in-memory PouchDB, in-memory device key, test KDF). Synthetic values only (public BIP-39 test phrases).
 */
/* eslint-disable @typescript-eslint/no-var-requires */

jest.mock('@/workers/appDaemon/client', () => ({}))
jest.mock('@/workers/beamioTag/client', () => ({}))
jest.mock('@/services/chatWorkerBridge', () => ({}))
jest.mock('@/services/chatMediaWorkerBridge', () => ({}))
jest.mock('./pwaWalletSyncTransport', () => ({
	...jest.requireActual('./pwaWalletSyncTransport'),
	sendPwaWalletSyncCipher: () => Promise.resolve({ code: 'ok' }),
}))
jest.mock('./shellMnemonicSync', () => ({
	shellMnemonicSync: { sync: jest.fn(async () => ({ kind: 'unavailable', tx: 0 })) },
}))
jest.mock('@/services/argon2WorkerBridge', () => ({}))
jest.mock('./passcode/passcodeWrapStore', () => {
	const actual = jest.requireActual('./passcode/passcodeWrapStore')
	return {
		...actual,
		idbKeyValueDb: () => ((globalThis as { __cooldownDb?: unknown }).__cooldownDb ??= actual.memoryAtomicKeyValueDb()),
	}
})
// a fixture record with a test marker reads as locked or as an unreadable vault (no passcode session exists here); every other record is read as before
jest.mock('./passcode/walletVault', () => {
	const actual = jest.requireActual('./passcode/walletVault')
	return {
		...actual,
		openWalletForStartup: async (stores: unknown, data: { __testLocked?: boolean; __testVaultUnreadable?: boolean }) =>
			data?.__testLocked ? { status: 'locked' } : data?.__testVaultUnreadable ? { status: 'error' } : actual.openWalletForStartup(stores, data),
	}
})
// a fixture record with the undecidable marker derives no verdict (a derivation that did not finish); every other record is judged as before
jest.mock('@/utils/consumerWalletGate', () => {
	const actual = jest.requireActual('@/utils/consumerWalletGate')
	return {
		...actual,
		mnemonicEoaVerdict: (d: unknown) => ((d as { __testUndecidable?: boolean } | null)?.__testUndecidable ? { kind: 'undecidable' } : actual.mnemonicEoaVerdict(d)),
	}
})

// the in-memory PouchDB. Failure injection for the tests: a read of a group document fails with the given error; a write of a retained copy fails
jest.mock('pouchdb', () => {
	const dbs = new Map<string, Map<string, { _id: string; _rev: string; title?: string }>>()
	function PouchDB(name: string) {
		if (!dbs.has(name)) dbs.set(name, new Map())
		const docs = dbs.get(name)!
		return {
			get: async (id: string) => {
				const g = globalThis as { __failGet?: string }
				if (g.__failGet && id.startsWith('wallet-init-')) {
					const e: { status?: number; message?: string } = new Error(g.__failGet)
					e.status = g.__failGet === 'idb_timeout' ? undefined : 500
					throw e
				}
				const d = docs.get(id)
				if (!d) {
					const e: { status?: number; name?: string; message?: string } = new Error('missing')
					e.status = 404
					e.name = 'not_found'
					throw e
				}
				return { ...d }
			},
			put: async (doc: { _id: string; _rev?: string; title?: string }) => {
				const g = globalThis as { __failRetainedPut?: boolean }
				if (g.__failRetainedPut && doc._id.startsWith('wallet-retained-')) {
					const e: { status?: number } = new Error('synthetic_put_failure')
					e.status = 500
					throw e
				}
				const cur = docs.get(doc._id)
				if (cur && doc._rev !== cur._rev) {
					const e: { status?: number; name?: string } = new Error('conflict')
					e.status = 409
					e.name = 'conflict'
					throw e
				}
				const rev = `${cur ? Number(cur._rev.split('-')[0]) + 1 : 1}-m`
				docs.set(doc._id, { _id: doc._id, _rev: rev, title: doc.title })
				return { ok: true, id: doc._id, rev }
			},
			allDocs: async (o: { startkey?: string; endkey?: string } = {}) => ({
				rows: [...docs.keys()].filter((k) => k >= (o.startkey ?? '') && k <= (o.endkey ?? '￿')).sort().map((id) => ({ id })),
			}),
			remove: async (id: string) => {
				docs.delete(id)
			},
			close: async () => undefined,
		}
	}
	return { __esModule: true, default: PouchDB, __dbs: dbs }
})

jest.mock('./idbBlobCompat', () => ({ ...jest.requireActual('./idbBlobCompat'), idbBlobCompatReady: async () => 'ok' }))
jest.mock('./shellContext', () => ({ isShellContext: () => (globalThis as { __shellMode?: boolean }).__shellMode === true }))
jest.mock('./walletEoaAddress', () => ({
	readWalletEoaAddress: async () => ({ kind: 'refused', code: 'error' }),
}))
jest.mock('./shellRecordStore', () => {
	const actual = jest.requireActual('./shellRecordStore')
	return {
		...actual,
		shellRecordWrite: async () => ({ status: 'ok', rev: 1 }),
		shellRecordRead: async () => ({ status: 'absent' }),
		prepareShellFreshWrite: async () => ({ isolated: false }),
	}
})

const nodeUtil = require('util')
Object.assign(globalThis, { TextEncoder: nodeUtil.TextEncoder, TextDecoder: nodeUtil.TextDecoder })

// the in-memory device key store (test double of the IndexedDB device store): a CryptoKey is kept by reference
const deviceStore = new Map<string, unknown>()
function installDeviceKeyShim(): void {
	const dbFor = (): Record<string, unknown> => ({
		objectStoreNames: { contains: () => true },
		createObjectStore: () => undefined,
		close: () => undefined,
		transaction: () => {
			const tx: { oncomplete?: (() => void) | null; onerror?: (() => void) | null; objectStore: () => unknown } = {
				oncomplete: null,
				onerror: null,
				objectStore: () => ({
					get: (key: string) => {
						const r: { result?: unknown; onsuccess?: ((e: unknown) => void) | null } = {}
						queueMicrotask(() => {
							r.result = deviceStore.get(key)
							r.onsuccess?.({ target: r })
						})
						return r
					},
					put: (value: unknown, key: string) => {
						const r: { onsuccess?: ((e: unknown) => void) | null } = {}
						queueMicrotask(() => {
							deviceStore.set(key, value)
							r.onsuccess?.({ target: r })
							tx.oncomplete?.()
						})
						return r
					},
				}),
			}
			return tx
		},
	})
	;(globalThis as { indexedDB?: unknown }).indexedDB = {
		open: (name: string) => {
			const req: { result?: unknown; onupgradeneeded?: (() => void) | null; onsuccess?: ((e: unknown) => void) | null; onerror?: (() => void) | null } = {}
			if (name !== 'beamio-vault-v1') {
				queueMicrotask(() => req.onerror?.())
				return req
			}
			req.result = dbFor()
			queueMicrotask(() => {
				req.onupgradeneeded?.()
				req.onsuccess?.({ target: req })
			})
			return req
		},
	}
}

if (!(globalThis as { window?: unknown }).window) {
	;(globalThis as { window?: unknown }).window = { location: { origin: 'http://localhost' }, addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => true }
}
const E0 = require('ethers')
const { encodeInitRaw } = require('./initRecordCodec')
const PHRASE_A = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
const PHRASE_B = 'legal winner thank year wave sausage worth useful legal winner thank yellow'
const ZOO = 'zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo'
const A = String(E0.Wallet.fromPhrase(PHRASE_A).address).toLowerCase()
const B = String(E0.Wallet.fromPhrase(PHRASE_B).address).toLowerCase()
const KEY = '0x' + '11'.repeat(32)

let beamio: Record<string, any>
let pouchDbs: Map<string, Map<string, { _id?: string; _rev?: string; title?: string }>>
let runOnboardingWriteScope: <T>(owner: string | null, run: () => Promise<T>) => Promise<T>
let groupDocId: (owner: string) => string
let activePointerValue: (doc: string) => string
let ACTIVE_RECORD_DOC: string

beforeAll(async () => {
	const { webcrypto } = require('crypto')
	if (!(globalThis as { crypto?: { subtle?: unknown } }).crypto?.subtle) {
		Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true })
	}
	installDeviceKeyShim()
	beamio = require('./beamio')
	const { argon2id } = require('@noble/hashes/argon2.js')
	const testKdf = async (pw: Uint8Array, salt: Uint8Array) => Uint8Array.from(argon2id(pw, salt, { m: 8, t: 1, p: 1, dkLen: 32 }))
	require('@/services/passcode/mnemonicCipherV3').setMnemonicKdfForTest(testKdf)
	require('@/services/passcode/walletVault').setPasscodeKdfForTest?.(testKdf)
	runOnboardingWriteScope = require('./onboardingWriteScope').runOnboardingWriteScope
	const groups = require('./walletRecordGroups')
	groupDocId = groups.groupDocId
	activePointerValue = groups.activePointerValue
	ACTIVE_RECORD_DOC = groups.ACTIVE_RECORD_DOC
	pouchDbs = require('pouchdb').__dbs
	// the in-memory double registers its database on first use (the seeding helpers read the same one)
	await beamio.readPageIdbInit(groupDocId(A)).catch(() => undefined)
}, 60_000)

afterAll(() => {
	require('@/services/passcode/mnemonicCipherV3').setMnemonicKdfForTest(null)
	require('@/services/passcode/walletVault').setPasscodeKdfForTest?.(null)
})

beforeEach(() => {
	for (const docs of pouchDbs.values()) docs.clear()
	const g = globalThis as { __shellMode?: boolean; __failGet?: string; __failRetainedPut?: boolean }
	g.__shellMode = false
	g.__failGet = undefined
	g.__failRetainedPut = false
})

const docsOf = (): Map<string, { title?: string; _rev?: string }> => [...pouchDbs.values()][0] ?? new Map()
const titleOf = (id: string): string | undefined => docsOf().get(id)?.title
const retainedIds = (): string[] => [...docsOf().keys()].filter((k) => k.startsWith('wallet-retained-'))
/** the record of an account as the page holds it (plaintext secrets for the damage fixtures; the verified write is wrapped) */
const seed = (raw: string): void => {
	docsOf().set(groupDocId(A), { _id: groupDocId(A), _rev: '1-s', title: raw })
}
const damaged = {
	invalid: encodeInitRaw({ profiles: [{ keyID: A }], mnemonicPhrase: ZOO }),
	corrupt: 'not-a-record',
	noMnemonic: encodeInitRaw({ profiles: [{ keyID: A, privateKeyArmor: KEY }] }),
}
const recordFor = (phrase: string, owner: string) => ({ profiles: [{ keyID: owner }], mnemonicPhrase: phrase })

describe('F1 adoption path: persistPageIdbMnemonic with replaceDamaged', () => {
	it.each([
		['invalid', damaged.invalid],
		['corrupt_record', damaged.corrupt],
		['no_mnemonic_record', damaged.noMnemonic],
	])('%s: the valid mnemonic is written, read back equal, and the old bytes are kept aside', async (_name, raw) => {
		seed(raw)
		const verdict = await beamio.persistPageIdbMnemonic(recordFor(PHRASE_A, A), PHRASE_A, A, { replaceDamaged: true })
		expect(verdict).toBe('verified')
		expect(titleOf(groupDocId(A))).not.toBe(raw)
		const retained = retainedIds()
		expect(retained).toHaveLength(1)
		expect(titleOf(retained[0])).toBe(raw)
	})

	it.each([
		['locked', encodeInitRaw({ profiles: [{ keyID: A }], __testLocked: true })],
		['vault_unreadable', encodeInitRaw({ profiles: [{ keyID: A }], __testVaultUnreadable: true })],
		['derive_unavailable', encodeInitRaw({ profiles: [{ keyID: A }], mnemonicPhrase: PHRASE_A, __testUndecidable: true })],
	])('%s: refused, nothing is written and the bytes do not change', async (_name, raw) => {
		seed(raw)
		const verdict = await beamio.persistPageIdbMnemonic(recordFor(PHRASE_A, A), PHRASE_A, A, { replaceDamaged: true })
		expect(verdict).toBe('unknown_before')
		expect(titleOf(groupDocId(A))).toBe(raw)
		expect(retainedIds()).toEqual([])
	})

	it('timeout and read_failed of the page record: refused, the record is not touched', async () => {
		const g = globalThis as { __failGet?: string }
		seed(damaged.corrupt)
		g.__failGet = 'idb_timeout'
		expect(await beamio.persistPageIdbMnemonic(recordFor(PHRASE_A, A), PHRASE_A, A, { replaceDamaged: true })).toBe('unknown_before')
		g.__failGet = 'synthetic_read_failure'
		expect(await beamio.persistPageIdbMnemonic(recordFor(PHRASE_A, A), PHRASE_A, A, { replaceDamaged: true })).toBe('unknown_before')
		g.__failGet = undefined
		expect(titleOf(groupDocId(A))).toBe(damaged.corrupt)
		expect(retainedIds()).toEqual([])
	})

	it('unrecognized_secret: refused (an unrecognised secret field is not an empty record)', async () => {
		const raw = encodeInitRaw({ profiles: [{ keyID: A, mySecret: { synthetic: true } }] })
		seed(raw)
		expect(await beamio.persistPageIdbMnemonic(recordFor(PHRASE_A, A), PHRASE_A, A, { replaceDamaged: true })).toBe('unknown_before')
		expect(titleOf(groupDocId(A))).toBe(raw)
		expect(retainedIds()).toEqual([])
	})

	it('a valid record of another account is refused (nothing written, the other record unchanged)', async () => {
		const other = encodeInitRaw({ profiles: [{ keyID: B }], mnemonicPhrase: PHRASE_B })
		docsOf().set(groupDocId(B), { _id: groupDocId(B), _rev: '1-o', title: other })
		docsOf().set(ACTIVE_RECORD_DOC, { _id: ACTIVE_RECORD_DOC, _rev: '1-p', title: activePointerValue(groupDocId(B)) })
		expect(await beamio.persistPageIdbMnemonic(recordFor(PHRASE_A, A), PHRASE_A, A, { replaceDamaged: true })).toBe('refused_other_account')
		expect(titleOf(groupDocId(B))).toBe(other)
		expect(titleOf(groupDocId(A))).toBeUndefined()
		expect(retainedIds()).toEqual([])
	})

	it('a failed retention writes nothing: the original refusal stands and the damaged bytes are kept', async () => {
		seed(damaged.corrupt)
		;(globalThis as { __failRetainedPut?: boolean }).__failRetainedPut = true
		expect(await beamio.persistPageIdbMnemonic(recordFor(PHRASE_A, A), PHRASE_A, A, { replaceDamaged: true })).toBe('unknown_before')
		expect(titleOf(groupDocId(A))).toBe(damaged.corrupt)
		expect(retainedIds()).toEqual([])
	})

	it('the new phrase must derive this account: a phrase of another account is refused, nothing is written', async () => {
		seed(damaged.corrupt)
		expect(await beamio.persistPageIdbMnemonic(recordFor(PHRASE_B, A), PHRASE_B, A, { replaceDamaged: true })).toBe('unknown_before')
		expect(titleOf(groupDocId(A))).toBe(damaged.corrupt)
		expect(retainedIds()).toEqual([])
	})

	it('control: without replaceDamaged a damaged record is refused as before', async () => {
		seed(damaged.corrupt)
		expect(await beamio.persistPageIdbMnemonic(recordFor(PHRASE_A, A), PHRASE_A, A)).toBe('unknown_before')
		expect(titleOf(groupDocId(A))).toBe(damaged.corrupt)
	})
})

// D142 B1 (J432 Q1): the one device counter is cleared at 4 points. Points 3 (a new account lands) and 4 (a retired record is replaced) are below;
// points 1 and 2 (set and disable a passcode) are in walletVaultDeviceCounter.test.ts. Each test seeds a live lock and expects the clear.
describe('device counter clearing (D142 B1, J432 Q1): a new account landing and a retired record clear the one device counter', () => {
	const deviceDb = (): { raw: Map<string, unknown> } => require('./passcode/passcodeWrapStore').idbKeyValueDb()
	const seedDeviceLock = (): void => {
		deviceDb().raw.set('passcodeAttempt:device', { bucket: 'device', failures: 3, lockedUntilMs: Date.now() + 300_000, lastFailureMs: Date.now() })
	}
	const deviceCounterRaw = (): unknown => deviceDb().raw.get('passcodeAttempt:device')
	beforeEach(() => {
		;(globalThis as { __shellMode?: boolean }).__shellMode = true
		deviceDb().raw.clear()
	})
	afterEach(() => {
		deviceDb().raw.clear()
	})

	it('point 4 (retired old record): the import replaces a damaged record, and the device counter is cleared', async () => {
		seedDeviceLock()
		seed(damaged.corrupt)
		await runOnboardingWriteScope(A, () => beamio.persistInitRecord({ profiles: [{ keyID: A }], mnemonicPhrase: PHRASE_A }))
		expect(titleOf(groupDocId(A))).not.toBe(damaged.corrupt)
		expect(deviceCounterRaw()).toBeUndefined()
	})

	it('point 3 (new account landed): the first record of the page is written, and the device counter is cleared', async () => {
		seedDeviceLock()
		await runOnboardingWriteScope(A, () => beamio.persistInitRecord({ profiles: [{ keyID: A }], mnemonicPhrase: PHRASE_A }))
		expect(docsOf().size).toBeGreaterThan(0)
		expect(deviceCounterRaw()).toBeUndefined()
	})
})

describe('F1 onboarding import path: persistInitRecord in the shell, inside the onboarding scope of the owner', () => {
	beforeEach(() => {
		;(globalThis as { __shellMode?: boolean }).__shellMode = true
	})

	it.each([
		['invalid', damaged.invalid],
		['corrupt_record', damaged.corrupt],
		['no_mnemonic_record', damaged.noMnemonic],
	])('%s: inside the scope the import replaces the record, the old bytes are kept aside', async (_name, raw) => {
		seed(raw)
		await runOnboardingWriteScope(A, () => beamio.persistInitRecord({ profiles: [{ keyID: A }], mnemonicPhrase: PHRASE_A }))
		expect(titleOf(groupDocId(A))).not.toBe(raw)
		const retained = retainedIds()
		expect(retained).toHaveLength(1)
		expect(titleOf(retained[0])).toBe(raw)
	})

	it('outside the onboarding scope: page_idb_unknown, nothing written', async () => {
		seed(damaged.corrupt)
		await expect(beamio.persistInitRecord({ profiles: [{ keyID: A }], mnemonicPhrase: PHRASE_A })).rejects.toThrow('page_idb_unknown')
		expect(titleOf(groupDocId(A))).toBe(damaged.corrupt)
		expect(retainedIds()).toEqual([])
	})

	it('the import without a valid mnemonic of the owner: page_idb_unknown, the damaged record stays', async () => {
		seed(damaged.corrupt)
		await expect(runOnboardingWriteScope(A, () => beamio.persistInitRecord({ profiles: [{ keyID: A }] }))).rejects.toThrow('page_idb_unknown')
		expect(titleOf(groupDocId(A))).toBe(damaged.corrupt)
		expect(retainedIds()).toEqual([])
	})

	it('vault_unreadable inside the scope: refused, nothing written', async () => {
		const raw = encodeInitRaw({ profiles: [{ keyID: A }], __testVaultUnreadable: true })
		seed(raw)
		await expect(runOnboardingWriteScope(A, () => beamio.persistInitRecord({ profiles: [{ keyID: A }], mnemonicPhrase: PHRASE_A }))).rejects.toThrow('page_idb_unknown')
		expect(titleOf(groupDocId(A))).toBe(raw)
		expect(retainedIds()).toEqual([])
	})

	it.each([
		['timeout', 'idb_timeout', damaged.corrupt],
		['read_failed', 'synthetic_read_failure', damaged.corrupt],
	])('%s of the page record inside the scope: page_idb_unknown, the record is not touched', async (_name, failure) => {
		seed(damaged.corrupt)
		;(globalThis as { __failGet?: string }).__failGet = failure
		try {
			await expect(runOnboardingWriteScope(A, () => beamio.persistInitRecord({ profiles: [{ keyID: A }], mnemonicPhrase: PHRASE_A }))).rejects.toThrow('page_idb_unknown')
		} finally {
			;(globalThis as { __failGet?: string }).__failGet = undefined
		}
		expect(titleOf(groupDocId(A))).toBe(damaged.corrupt)
		expect(retainedIds()).toEqual([])
	})

	it('derive_unavailable and unrecognized_secret inside the scope: refused, nothing written', async () => {
		const undecidable = encodeInitRaw({ profiles: [{ keyID: A }], mnemonicPhrase: PHRASE_A, __testUndecidable: true })
		seed(undecidable)
		await expect(runOnboardingWriteScope(A, () => beamio.persistInitRecord({ profiles: [{ keyID: A }], mnemonicPhrase: PHRASE_A }))).rejects.toThrow('page_idb_unknown')
		expect(titleOf(groupDocId(A))).toBe(undecidable)
		const secret = encodeInitRaw({ profiles: [{ keyID: A, mySecret: { synthetic: true } }] })
		seed(secret)
		await expect(runOnboardingWriteScope(A, () => beamio.persistInitRecord({ profiles: [{ keyID: A }], mnemonicPhrase: PHRASE_A }))).rejects.toThrow('page_idb_unknown')
		expect(titleOf(groupDocId(A))).toBe(secret)
		expect(retainedIds()).toEqual([])
	})

	it('a valid mnemonic of another account in the import: page_idb_unknown, the damaged record stays', async () => {
		seed(damaged.corrupt)
		await expect(runOnboardingWriteScope(A, () => beamio.persistInitRecord({ profiles: [{ keyID: A }], mnemonicPhrase: PHRASE_B }))).rejects.toThrow('page_idb_unknown')
		expect(titleOf(groupDocId(A))).toBe(damaged.corrupt)
		expect(retainedIds()).toEqual([])
	})

	it('a failed retention inside the scope: page_idb_unknown, nothing written', async () => {
		seed(damaged.corrupt)
		;(globalThis as { __failRetainedPut?: boolean }).__failRetainedPut = true
		await expect(runOnboardingWriteScope(A, () => beamio.persistInitRecord({ profiles: [{ keyID: A }], mnemonicPhrase: PHRASE_A }))).rejects.toThrow('page_idb_unknown')
		expect(titleOf(groupDocId(A))).toBe(damaged.corrupt)
		expect(retainedIds()).toEqual([])
	})
})
