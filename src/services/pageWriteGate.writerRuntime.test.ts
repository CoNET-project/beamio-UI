/**
 * @jest-environment node
 */
/**
 * Runtime checks of the page write gate with the production module: the save path (storeSystemData, storeSystemDataAndWait) and the page
 * writer (persistPageIdbMnemonic). Only the storage primitives are doubled, as in the persistInitRecord refusal-floor suite.
 * FIXTURE values only: the public BIP-39 test phrases below and the addresses derived from them. No real account, device or credential.
 */
/* eslint-disable @typescript-eslint/no-var-requires */

/* eslint-disable @typescript-eslint/no-var-requires */

jest.mock('@/workers/appDaemon/client', () => ({}))
jest.mock('@/workers/beamioTag/client', () => ({}))
jest.mock('@/services/chatWorkerBridge', () => ({}))
jest.mock('@/services/chatMediaWorkerBridge', () => ({}))
// 模块加载桩：beamio.ts 静态导入 argon2WorkerBridge（含 import.meta，Jest 无法加载）。KDF 经 setMnemonicKdfForTest / setPasscodeKdfForTest 注入（见 beforeAll）。
jest.mock('@/services/argon2WorkerBridge', () => ({}))

// the in-memory PouchDB (the browser store's I/O boundary; unused in shell mode, kept so the production module loads)
jest.mock('pouchdb', () => {
	const dbs = new Map<string, Map<string, { _id: string; _rev: string; title?: string }>>()
	function PouchDB(name: string) {
		if (!dbs.has(name)) dbs.set(name, new Map())
		const docs = dbs.get(name)!
		return {
			get: async (id: string) => {
				const d = docs.get(id)
				if (!d) {
					const e: { status?: number; name?: string } = new Error('missing')
					e.status = 404
					e.name = 'not_found'
					throw e
				}
				return { ...d }
			},
			put: async (doc: { _id: string; _rev?: string; title?: string }) => {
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
			remove: async (id: string) => {
				docs.delete(id)
			},
			close: async () => undefined,
		}
	}
	return { __esModule: true, default: PouchDB, __dbs: dbs }
})

jest.mock('./idbBlobCompat', () => ({ ...jest.requireActual('./idbBlobCompat'), idbBlobCompatReady: async () => 'ok' }))
jest.mock('./shellContext', () => ({ isShellContext: () => true }))
jest.mock('./walletEoaAddress', () => ({
	readWalletEoaAddress: async () => ({ kind: 'refused', code: 'error' }),
}))

// The native record store (the storage primitive). The write keeps the native W-class fields the way the production sync does.
// Counters are kept so the tests can prove that a refused save never reaches the write, and how many reads it made.
jest.mock('./shellRecordStore', () => {
	const actual = jest.requireActual('./shellRecordStore')
	const sanitizer = jest.requireActual('./shellRecordSanitizer')
	return {
		...actual,
		shellRecordWrite: async (data: unknown) => {
			const g = globalThis as { __shellStore?: Loose; __shellRev?: number; __shellWrites?: number }
			g.__shellWrites = (g.__shellWrites ?? 0) + 1
			const store = jest.requireActual('./shellRecordStore')
			store.buildShellRecordWriteCommand(0, data as Loose, 0)
			const sent = sanitizer.stripWalletFields(sanitizer.sanitizeForBridge(data)) as Loose
			const prev = g.__shellStore
			if (prev) {
				if (prev.mnemonicPhrase !== undefined) sent.mnemonicPhrase = prev.mnemonicPhrase
				for (const p of (sent.profiles ?? []) as Loose[]) {
					const q = ((prev.profiles ?? []) as Loose[]).find((x) => x.keyID === p.keyID)
					if (q && q.privateKeyArmor !== undefined) p.privateKeyArmor = q.privateKeyArmor
				}
			}
			;(globalThis as { __lastWrite?: unknown }).__lastWrite = JSON.parse(JSON.stringify(data))
			g.__shellStore = JSON.parse(JSON.stringify(sent))
			g.__shellRev = (g.__shellRev ?? 0) + 1
			return { status: 'ok', rev: g.__shellRev }
		},
		shellRecordRead: async () => {
			const g = globalThis as { __shellStore?: unknown; __shellRev?: number; __shellReads?: number }
			g.__shellReads = (g.__shellReads ?? 0) + 1
			if (g.__shellStore === undefined) return { status: 'absent' }
			return { status: 'ok', record: JSON.parse(JSON.stringify(g.__shellStore)), rev: g.__shellRev ?? 0, walletFieldsRedacted: false }
		},
		// the native fresh-write isolation is a native command; these cases do not exercise it (the key-only isolation is covered elsewhere)
		prepareShellFreshWrite: async () => ({ isolated: false }),
	}
})

type Loose = Record<string, any>

// FIXTURE: the in-memory device key store (test double of the IndexedDB device store)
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

const ethersLib = require('ethers')
// FIXTURE: public BIP-39 test phrases (not a wallet)
const PHRASE_A = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
const PHRASE_B = 'legal winner thank year wave sausage worth useful legal winner thank yellow'

describe('the page write gate at the save path and the page writer (runtime, FIXTURE values)', () => {
	let mod: Loose
	let globals: Loose
	const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v))
	const acct = (phrase: string) => {
		const w = ethersLib.Wallet.fromPhrase(phrase)
		return { keyID: String(w.address).toLowerCase(), privateKeyArmor: w.privateKey as string }
	}
	const A = acct(PHRASE_A)
	const g = globalThis as { __shellStore?: unknown; __shellRev?: number; __shellWrites?: number; __shellReads?: number }
	const storeBytes = () => JSON.stringify(g.__shellStore ?? null)
	const pageDocs = () => JSON.stringify(Array.from((require('pouchdb').__dbs as Map<string, Map<string, unknown>>).entries()).map(([n, m]) => [n, Array.from(m.entries())]))
	const fullRecord = (phrase: string, a: { keyID: string; privateKeyArmor: string }) => ({
		mnemonicPhrase: phrase,
		isReady: true,
		profiles: [{ keyID: a.keyID, privateKeyArmor: a.privateKeyArmor, userName: 'fixture' }],
	})

	beforeAll(() => {
		const { webcrypto } = require('crypto')
		if (!(globalThis as { crypto?: { subtle?: unknown } }).crypto?.subtle) {
			Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true })
		}
		const util = require('util')
		;(globalThis as { TextEncoder?: unknown }).TextEncoder ??= util.TextEncoder
		;(globalThis as { TextDecoder?: unknown }).TextDecoder ??= util.TextDecoder
		installDeviceKeyShim()
		globals = require('@/utils/globals')
		mod = require('./beamio')
		// the KDF is injected with the test cost (the production KDF goes through the bridge, which this suite does not use)
		const { argon2id } = require('@noble/hashes/argon2.js')
		const testKdf = async (pw: Uint8Array, salt: Uint8Array) => Uint8Array.from(argon2id(pw, salt, { m: 8, t: 1, p: 1, dkLen: 32 }))
		require('@/services/passcode/mnemonicCipherV3').setMnemonicKdfForTest(testKdf)
		require('@/services/passcode/walletWrap').setPasscodeKdfForTest(testKdf)
	})

	afterAll(() => {
		require('@/services/passcode/mnemonicCipherV3').setMnemonicKdfForTest(null)
		require('@/services/passcode/walletWrap').setPasscodeKdfForTest(null)
	})

	beforeEach(async () => {
		await mod.flushShellNativeSync()
		mod.setPageWritePermit(null)
		g.__shellStore = undefined
		g.__shellRev = 0
		g.__shellWrites = 0
		g.__shellReads = 0
		require('pouchdb').__dbs.clear()
	})

	it('a save while the gate is closed is discarded and counted: the code is recorded and neither the shell store nor the page document changes', async () => {
		globals.setCoNET_Data(clone(fullRecord(PHRASE_A, A)))
		const discardedBefore = mod.pageWriteGateStatus().discarded
		const storeBefore = storeBytes()
		const docsBefore = pageDocs()
		await mod.storeSystemData()
		await new Promise((resolve) => setTimeout(resolve, 400))
		expect(mod.pageWriteGateStatus().open).toBe(false)
		expect(mod.pageWriteGateStatus().discarded - discardedBefore).toBe(1)
		expect(mod.pageWriteGateStatus().lastDiscardCode).toBe('closed_at_call')
		expect(g.__shellWrites).toBe(0)
		expect(storeBytes()).toBe(storeBefore)
		expect(pageDocs()).toBe(docsBefore)
	})

	it('the same save while the gate is open reaches the writer: the shell store gets one write and nothing is discarded', async () => {
		globals.setCoNET_Data(clone(fullRecord(PHRASE_A, A)))
		mod.setPageWritePermit('page_valid_mnemonic')
		const discardedBefore = mod.pageWriteGateStatus().discarded
		await expect(mod.storeSystemDataAndWait()).resolves.toBe(true)
		await mod.flushShellNativeSync()
		expect(mod.pageWriteGateStatus().discarded - discardedBefore).toBe(0)
		expect(g.__shellWrites).toBe(1)
		expect(JSON.stringify(g.__shellStore)).toContain(A.keyID)
	})

	it('the page writer runs with the gate closed: the real write reads back as verified, and only then does native_restore open the gate', async () => {
		expect(mod.pageWriteGateStatus().open).toBe(false)
		const verdict = await mod.persistPageIdbMnemonic(clone(fullRecord(PHRASE_A, A)), PHRASE_A, A.keyID)
		expect(verdict).toBe('verified')
		expect(mod.pageWriteGateStatus().open).toBe(false)
		mod.setPageWritePermit('native_restore')
		expect(mod.pageWriteGateStatus().permit).toBe('native_restore')
		expect(mod.pageWriteGateStatus().open).toBe(true)
	})
})
