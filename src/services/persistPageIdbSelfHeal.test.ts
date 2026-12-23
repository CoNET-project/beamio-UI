/**
 * @jest-environment node
 */
/* eslint-disable @typescript-eslint/no-var-requires */
/**
 * H47 (PWA local-save self-heal, shell path): bounded local IndexedDB steps, one retry for transient failures, verify-after-timeout,
 * and a fixed four-field log. Synthetic values only (public BIP-39 test phrases, no real account, no device, no credential).
 * Fake time (legacy timers) drives the 5 s bound and the 200 ms backoff: nothing waits for real time.
 */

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
jest.mock('@/services/argon2WorkerBridge', () => ({ argon2idAsync: async (_p: Uint8Array, _s: Uint8Array, o: { dkLen: number }) => new Uint8Array(o.dkLen), warmArgon2Worker: () => undefined }))
jest.mock('./passcode/passcodeWrapStore', () => {
	const actual = jest.requireActual('./passcode/passcodeWrapStore')
	return {
		...actual,
		idbKeyValueDb: () => ((globalThis as { __cooldownDb?: unknown }).__cooldownDb ??= actual.memoryAtomicKeyValueDb()),
	}
})

type PouchFault = { op: 'get' | 'put'; name: string; status?: number; reason?: string; skip?: number; staleTitle?: string; times: number; hang?: 'none' | 'nothing' | 'land' | 'other' | 'late' | 'hold'; docId?: string }

// the in-memory PouchDB with fault injection (the browser store's I/O boundary). Faults are set per test on globalThis.__pouchFault.
jest.mock('pouchdb', () => {
	const dbs = new Map<string, Map<string, { _id: string; _rev: string; title?: string }>>()
	const stats = { putAttempts: 0, puts: 0, closes: 0 }
	const failure = (f: { name: string; status?: number }) => {
		const e: { status?: number; name?: string; message?: string; reason?: string } = new Error(f.name)
		e.name = f.name
		if (f.status !== undefined) e.status = f.status
		// M3: PouchDB 9 IDB adapter errors carry a reason next to the name (shape taken from the real PouchDB 9.0.0 run, tmp/review/pouch-real.js)
		if (f.reason !== undefined) e.reason = f.reason
		return e
	}
	const heldOps = (): Array<() => void> => ((globalThis as { __held?: Array<() => void> }).__held ??= [])
	function PouchDB(name: string) {
		if (!dbs.has(name)) dbs.set(name, new Map())
		const docs = dbs.get(name)!
		const fault = (op: 'get' | 'put', docId: string): PouchFault | null => {
			const f = (globalThis as { __pouchFault?: PouchFault | null }).__pouchFault
			if (!f || f.op !== op || f.times <= 0 || (f.docId && f.docId !== docId)) return null
			// skip: let the first matching calls through (the unchecked write reads the document once before it puts it)
			if (f.skip && f.skip > 0) {
				f.skip -= 1
				return null
			}
			f.times -= 1
			;(globalThis as { __onFault?: () => void }).__onFault?.()
			return f
		}
		const writeDoc = (doc: { _id: string; _rev?: string; title?: string }) => {
			stats.puts += 1
			const cur = docs.get(doc._id)
			if (cur && doc._rev !== cur._rev) throw failure({ name: 'conflict', status: 409 })
			const rev = `${cur ? Number(cur._rev.split('-')[0]) + 1 : 1}-m`
			docs.set(doc._id, { _id: doc._id, _rev: rev, title: doc.title })
			return { ok: true, id: doc._id, rev }
		}
		return {
			get: async (id: string) => {
				const f = fault('get', id)
				if (f && f.hang === 'hold') return new Promise((resolve, reject) => { heldOps().push(() => { const d = docs.get(id); if (d) resolve({ ...d }); else { const e: { status?: number; name?: string } = new Error('missing'); e.status = 404; e.name = 'not_found'; reject(e) } }) })
				if (f && f.hang === 'nothing') return new Promise(() => undefined)
				// L3: the read answers late, with the value it held when it started (a stale continuation)
				if (f && f.hang === 'late') {
					// staleTitle: the value the read held when it started (another account's pointer); otherwise the stored doc at that time
					const stale = f.staleTitle !== undefined ? { _id: id, _rev: '1-stale', title: f.staleTitle } : docs.get(id) ? { ...docs.get(id)! } : null
					return new Promise((resolve, reject) =>
						setTimeout(() => {
							if (stale) resolve(stale)
							else {
								const e: { status?: number; name?: string } = new Error('missing')
								e.status = 404
								e.name = 'not_found'
								reject(e)
							}
						}, 20_000),
					)
				}
				if (f) throw failure(f)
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
				stats.putAttempts += 1
				const f = fault('put', doc._id)
				if (f) {
					if (f.status === 409 || f.name === 'conflict') throw failure(f)
					if (f.hang === 'land') {
						writeDoc(doc)
						return new Promise(() => undefined)
					}
					if (f.hang === 'other') {
						// another writer lands first (a different revision and content); this put never answers
						const cur = docs.get(doc._id)
						docs.set(doc._id, { _id: doc._id, _rev: `${cur ? Number(cur._rev.split('-')[0]) + 1 : 1}-o`, title: 'OTHER-WRITER' })
						return new Promise(() => undefined)
					}
					if (f.hang === 'hold') return new Promise((resolve) => { heldOps().push(() => resolve(writeDoc(doc))) })
					if (f.hang === 'nothing') return new Promise(() => undefined)
					throw failure(f)
				}
				return writeDoc(doc)
			},
			remove: async (id: string) => {
				docs.delete(id)
			},
			close: async () => {
				stats.closes += 1
			},
		}
	}
	return { __esModule: true, default: PouchDB, __dbs: dbs, __stats: stats }
})

jest.mock('./idbBlobCompat', () => ({ ...jest.requireActual('./idbBlobCompat'), idbBlobCompatReady: async () => 'ok' }))
jest.mock('./shellContext', () => ({ isShellContext: () => (globalThis as { __shellMode?: boolean }).__shellMode === true }))
jest.mock('./walletEoaAddress', () => ({
	readWalletEoaAddress: async () => ({ kind: 'refused', code: 'error' }),
}))
jest.mock('./shellRecordStore', () => {
	const actual = jest.requireActual('./shellRecordStore')
	const sanitizer = jest.requireActual('./shellRecordSanitizer')
	return {
		...actual,
		shellRecordWrite: async (data: unknown) => {
			const g = globalThis as { __shellStore?: Loose; __shellRev?: number }
			const sent = sanitizer.stripWalletFields(sanitizer.sanitizeForBridge(data)) as Loose
			g.__shellStore = JSON.parse(JSON.stringify(sent))
			g.__shellRev = (g.__shellRev ?? 0) + 1
			return { status: 'ok', rev: g.__shellRev }
		},
		shellRecordRead: async () => {
			const g = globalThis as { __shellStore?: unknown; __shellRev?: number }
			if (g.__shellStore === undefined) return { status: 'absent' }
			return { status: 'ok', record: JSON.parse(JSON.stringify(g.__shellStore)), rev: g.__shellRev ?? 0, walletFieldsRedacted: false }
		},
		prepareShellFreshWrite: async () => ({ isolated: false }),
	}
})

type Loose = Record<string, any>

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
const PHRASE_A = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
const PHRASE_B = 'legal winner thank year wave sausage worth useful legal winner thank yellow'

/** Lets pending work settle under legacy fake timers: microtasks first, then the timers (5 s bound, 200 ms backoff) move on. */
async function settle<T>(p: Promise<T>, stepMs = 500, maxSteps = 400): Promise<{ ok: true; value: T } | { ok: false; error: unknown }> {
	let done: { ok: true; value: T } | { ok: false; error: unknown } | null = null
	p.then(
		(value) => {
			done = { ok: true, value }
		},
		(error) => {
			done = { ok: false, error }
		},
	)
	for (let i = 0; i < maxSteps && done === null; i++) {
		for (let k = 0; k < 40; k++) await Promise.resolve()
		jest.advanceTimersByTime(stepMs)
	}
	for (let k = 0; k < 40; k++) await Promise.resolve()
	if (done === null) throw new Error('settle: still pending after the fake-time budget')
	return done
}

describe('H47 shell page save: bounded steps, one transient retry, verify after timeout, fixed log (synthetic)', () => {
	let mod: Loose
	let globals: Loose
	let pouchDbs: Map<string, Map<string, { _id: string; _rev: string; title?: string }>>
	let stats: { putAttempts: number; puts: number; closes: number }
	let persistNotice: Loose
	const g = globalThis as { __shellMode?: boolean; __pouchFault?: PouchFault | null; __onFault?: (() => void) | null; __shellStore?: unknown; __shellRev?: number }

	beforeAll(() => {
		const { webcrypto } = require('crypto')
		if (!(globalThis as { crypto?: { subtle?: unknown } }).crypto?.subtle) Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true })
		const util = require('util')
		;(globalThis as { TextEncoder?: unknown }).TextEncoder ??= util.TextEncoder
		;(globalThis as { TextDecoder?: unknown }).TextDecoder ??= util.TextDecoder
		installDeviceKeyShim()
		globals = require('@/utils/globals')
		mod = require('./beamio')
		persistNotice = require('./persistNoticeStatus')
		const { argon2id } = require('@noble/hashes/argon2.js')
		const testKdf = async (pw: Uint8Array, salt: Uint8Array) => Uint8Array.from(argon2id(pw, salt, { m: 8, t: 1, p: 1, dkLen: 32 }))
		require('@/services/passcode/mnemonicCipherV3').setMnemonicKdfForTest(testKdf)
		require('@/services/passcode/walletWrap').setPasscodeKdfForTest(testKdf)
		pouchDbs = require('pouchdb').__dbs
		stats = require('pouchdb').__stats
	})

	const A = (() => { const w = E0.Wallet.fromPhrase(PHRASE_A); return { keyID: String(w.address).toLowerCase(), privateKeyArmor: w.privateKey as string } })()
	const rec = { mnemonicPhrase: PHRASE_A, isReady: true, profiles: [{ ...A }] }
	const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v))

	const reset = async () => {
		await mod.flushShellNativeSync()
		pouchDbs.clear()
		stats.putAttempts = 0
		stats.puts = 0
		stats.closes = 0
		g.__pouchFault = null
		g.__onFault = null
		g.__shellStore = undefined
		g.__shellRev = 0
		persistNotice.clearPersistFailed()
		mod.setPageWritePermit('page_valid_mnemonic')
		globals.setCoNET_Data(clone(rec))
		g.__shellMode = false
		await mod.persistInitRecord(clone(rec)) // creates the account record of the page (browser path): the stored record the save below is compared with
		stats.putAttempts = 0
		stats.puts = 0
		stats.closes = 0
		g.__shellMode = true
		jest.useFakeTimers('legacy')
	}
	const teardown = () => {
		g.__pouchFault = null
		g.__onFault = null
		g.__shellMode = false
		jest.useRealTimers()
	}
	const pageDocTitle = (): string | undefined => [...pouchDbs.values()][0]?.get('init')?.title
	/** The record stored in the 'init' document (the harness stores its title as base64 of the record JSON). */
	const storedRecord = (): Loose | null => {
		const t = pageDocTitle()
		return t ? JSON.parse(Buffer.from(t, 'base64').toString('utf8')) : null
	}
	/** A record that differs from the one already stored, so the save must write (the encoding is deterministic). */
	const recWith = (tag: string): Loose => ({ ...clone(rec), profiles: [{ ...A, nickname: tag }] })
	const docCount = (): number => [...pouchDbs.values()].reduce((n, docs) => n + docs.size, 0)

	afterEach(teardown)

	it('(1) a transient read failure closes the faulty connection, retries once, saves, and shows no notice', async () => {
		await reset()
		g.__pouchFault = { op: 'get', name: 'InvalidStateError', times: 1 }
		const res = await settle(mod.persistInitRecord(recWith('case1')))
		expect(res.ok).toBe(true)
		expect(stats.closes).toBeGreaterThanOrEqual(1)
		expect(persistNotice.isPersistFailed()).toBe(false)
		expect(pageDocTitle()).toBeDefined()
	})

	it('(2) a write that never answers: the bounded step releases the save queue, the notice shows; a later Try again saves and clears it', async () => {
		await reset()
		g.__pouchFault = { op: 'put', name: 'UnknownError', times: Number.POSITIVE_INFINITY, hang: 'nothing' }
		globals.setCoNET_Data(recWith('case2'))
		const first = await settle(mod.storeSystemDataAndWait())
		expect(first.ok).toBe(true)
		expect(first.ok && first.value).toBe(false)
		expect(persistNotice.isPersistFailed()).toBe(true)
		// the queue is released: a later save is not stuck behind the hung one
		g.__pouchFault = null
		const retried = await settle(persistNotice.retryPersist())
		expect(retried.ok && retried.value).toBe(true)
		expect(storedRecord()?.profiles?.[0]?.nickname).toBe('case2')
		expect(persistNotice.isPersistFailed()).toBe(false)
	})

	it('(3) a second transient failure: page_idb_unknown, no write and no delete, and exactly one log with the four controlled fields', async () => {
		await reset()
		g.__pouchFault = { op: 'get', name: 'InvalidStateError', times: Number.POSITIVE_INFINITY }
		const putsBefore = stats.puts
		const docsBefore = docCount()
		const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined)
		const res = await settle(mod.persistInitRecord(recWith('case3')))
		expect(res.ok).toBe(false)
		expect(!res.ok && (res.error as Error).message).toBe('page_idb_unknown')
		expect(stats.puts).toBe(putsBefore)
		expect(docCount()).toBe(docsBefore)
		const lines = warn.mock.calls.map((c) => String(c[0])).filter((t) => t.startsWith('[persistInitRecord] page_idb_unknown'))
		expect(lines.length).toBe(1)
		expect(lines[0]).toMatch(/^\[persistInitRecord\] page_idb_unknown stage=(docForRecord|readPageIdb|persistCopyRead|putDocDurable) reason=(timeout|read_failed) retried=(true|false) sameDoc=(true|false)$/)
		warn.mockRestore()
	})

	it('(5) a write that timed out but landed is recognised by the re-read: the save succeeds without a second write', async () => {
		await reset()
		g.__pouchFault = { op: 'put', name: 'UnknownError', times: 1, hang: 'land' }
		const res = await settle(mod.persistInitRecord(clone(rec)))
		expect(res.ok).toBe(true)
		expect(stats.puts).toBe(1)
		expect(persistNotice.isPersistFailed()).toBe(false)
	})

	it('(6) a write that timed out while another writer moved the record: refused, the other writer is not overwritten', async () => {
		await reset()
		g.__pouchFault = { op: 'put', name: 'UnknownError', times: 1, hang: 'other' }
		const res = await settle(mod.persistInitRecord(recWith('case6')))
		expect(res.ok).toBe(false)
		expect(!res.ok && (res.error as Error).message).toBe('page_idb_target_changed')
		// the other writer's record is what is stored: the save did not overwrite it
		expect(pageDocTitle()).toBe('OTHER-WRITER')
	})

	it('(7) a business refusal (409 conflict) is thrown as it is: not retried, and the database is not closed', async () => {
		await reset()
		g.__pouchFault = { op: 'put', name: 'conflict', status: 409, times: Number.POSITIVE_INFINITY }
		const closesBefore = stats.closes
		const putsBefore = stats.putAttempts
		const res = await settle(mod.persistInitRecord(recWith('case7')))
		expect(res.ok).toBe(false)
		expect(!res.ok && (res.error as Error).message).toBe('page_idb_target_changed')
		expect(stats.closes).toBe(closesBefore)
		expect(stats.putAttempts - putsBefore).toBe(1)
	})

	it('(8) a retry after the active account changed: the save still writes only its own account record', async () => {
		await reset()
		// another account's record and the active pointer are in the same database; they must not be touched by this save
		pouchDbs.get('conet')!.set('B-record-doc', { _id: 'B-record-doc', _rev: '1-b', title: 'UNTOUCHED' })
		g.__onFault = () => {
			// the active account changes while the first attempt has failed, before the retry
			pouchDbs.get('conet')!.set('active-pointer-probe', { _id: 'active-pointer-probe', _rev: '1-p', title: '{"v":1,"doc":"B-record-doc"}' })
		}
		g.__pouchFault = { op: 'get', name: 'InvalidStateError', times: 1 }
		const res = await settle(mod.persistInitRecord(recWith('case8')))
		expect(res.ok).toBe(true)
		expect(pouchDbs.get('conet')!.get('B-record-doc')?.title).toBe('UNTOUCHED')
		expect(storedRecord()?.profiles?.[0]?.nickname).toBe('case8')
	})

	// H47 browser path (the page without the shell): the same bounded reads and one retry; the record write is not retried
	const resetBrowser = async () => {
		await reset()
		g.__shellMode = false
	}

	it('(M3a) indexed_db_went_bad (PouchDB 9 shape of a transaction that went bad) on a read is transient: closed, retried once, saved', async () => {
		await reset()
		g.__pouchFault = { op: 'get', name: 'indexed_db_went_bad', reason: 'unknown_error', times: 1 }
		const res = await settle(mod.persistInitRecord(recWith('m3a')))
		expect(res.ok).toBe(true)
		expect(stats.closes).toBeGreaterThanOrEqual(1)
		expect(persistNotice.isPersistFailed()).toBe(false)
	})

	it('(M3b) a quota failure (indexed_db_went_bad with a quota reason) is not transient: not retried, not closed, one log line with retried=false', async () => {
		await reset()
		g.__pouchFault = { op: 'get', name: 'indexed_db_went_bad', reason: 'QuotaExceededError: storage is full', times: Number.POSITIVE_INFINITY }
		const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined)
		const res = await settle(mod.persistInitRecord(recWith('m3b')))
		expect(res.ok).toBe(false)
		expect(!res.ok && (res.error as Error).message).toBe('page_idb_unknown')
		expect(stats.closes).toBe(0)
		const lines = warn.mock.calls.map((c) => String(c[0])).filter((t) => t.startsWith('[persistInitRecord] page_idb_unknown'))
		expect(lines.length).toBe(1)
		expect(lines[0]).toMatch(/ retried=false /)
		warn.mockRestore()
	})

	it('(M1s) file send at the sendId level: the queue write landed, its read-back failed transiently; one fresh read decides, enqueue is ok (no Not saved) and one item is stored', async () => {
		await reset()
		const { createQueueStore, createSendQueue, queueDocId, queueDocPrefix } = require('./sendQueue')
		const { base64JsonCodec } = require('./chatDraftStore')
		const EOA = '0xaaaa000000000000000000000000000000000001'
		// production wiring: the queue store writes through chatDraftDocAdapter (the unchecked putDocDurable)
		const store = createQueueStore({ eoa: EOA, doc: mod.chatDraftDocAdapter, codec: base64JsonCodec() })
		const q = createSendQueue({ store, peer: '0xpeer', resume: async () => ({ kind: 'waiting' }), persistConfirmed: async () => true, heartbeatMs: 0 })
		// the first read is the existence check (skip 1); the read-back after the landed put is the one that fails
		g.__pouchFault = { op: 'get', name: 'InvalidStateError', times: 1, skip: 1, docId: queueDocId(EOA, 'file-send-1') }
		const res = await settle(q.enqueue({ v: 1, sendId: 'file-send-1', peer: '0xpeer', text: 'synthetic only', createdAt: 1, queuedAt: 1 }))
		expect(res.ok && res.value.ok).toBe(true)
		const stored = [...[...pouchDbs.values()][0].keys()].filter((k) => k.startsWith(queueDocPrefix(EOA)))
		expect(stored).toEqual([queueDocId(EOA, 'file-send-1')])
		q.dispose()
	})

	it('(M1t) file send at the sendId level: the queue write did not land; the failure is reported (Not saved) and no item is stored', async () => {
		await reset()
		const { createQueueStore, createSendQueue, queueDocId, queueDocPrefix } = require('./sendQueue')
		const { base64JsonCodec } = require('./chatDraftStore')
		const EOA = '0xaaaa000000000000000000000000000000000001'
		const store = createQueueStore({ eoa: EOA, doc: mod.chatDraftDocAdapter, codec: base64JsonCodec() })
		const q = createSendQueue({ store, peer: '0xpeer', resume: async () => ({ kind: 'waiting' }), persistConfirmed: async () => true, heartbeatMs: 0 })
		g.__pouchFault = { op: 'put', name: 'InvalidStateError', times: 1, docId: queueDocId(EOA, 'file-send-2') }
		const res = await settle(q.enqueue({ v: 1, sendId: 'file-send-2', peer: '0xpeer', text: 'synthetic only', createdAt: 1, queuedAt: 1 }))
		expect(res.ok && res.value.ok).toBe(false)
		const stored = [...[...pouchDbs.values()][0].keys()].filter((k) => k.startsWith(queueDocPrefix(EOA)))
		expect(stored).toEqual([])
		q.dispose()
	})

	it('(M1a) an unchecked queue write that landed, whose read-back fails transiently: one fresh read decides, the write is a success and is not repeated', async () => {
		await reset()
		// the unchecked write reads the document once before the put (skip 1); the read-back after the landed put is the one that fails
		g.__pouchFault = { op: 'get', name: 'InvalidStateError', times: 1, skip: 1, docId: 'chatdraft-m1a' }
		const putsBefore = stats.puts
		const res = await settle(mod.chatDraftDocAdapter.put('chatdraft-m1a', 'queued-item'))
		expect(res.ok).toBe(true)
		expect(stats.puts).toBe(putsBefore + 1)
		expect([...pouchDbs.values()][0]?.get('chatdraft-m1a')?.title).toBe('queued-item')
	})

	it('(M1b) an unchecked queue write that did not land: the failure is reported as before and no item is stored', async () => {
		await reset()
		g.__pouchFault = { op: 'put', name: 'InvalidStateError', times: 1, docId: 'chatdraft-m1b' }
		const res = await settle(mod.chatDraftDocAdapter.put('chatdraft-m1b', 'never-landed'))
		expect(res.ok).toBe(false)
		expect([...pouchDbs.values()][0]?.get('chatdraft-m1b')).toBeUndefined()
	})

	it('(L3) a late pointer continuation after its timeout writes nothing: the pointer another account set meanwhile stays', async () => {
		await reset()
		mod.allowRestoreWrite()
		try {
			// the first read of the account pointer hangs; it answers 20 s later with the stale value it held
			// the read held the previous account's pointer when it started; it answers with that value 20 s later
			g.__pouchFault = { op: 'get', name: 'UnknownError', times: 1, hang: 'late', docId: 'wallet-active', staleTitle: JSON.stringify({ v: 1, doc: 'PREVIOUS-ACCOUNT-DOC' }) }
			const res = await settle(mod.persistInitRecord(recWith('l3')))
			expect(res.ok).toBe(true)
			// precondition: the late read was really the one hung (the fault is spent), so the late continuation exists
			expect(g.__pouchFault?.times).toBe(0)
			// another account now owns the pointer
			const OTHER = JSON.stringify({ v: 1, doc: 'OTHER-ACCOUNT-DOC' })
			;[...pouchDbs.values()][0].set('wallet-active', { _id: 'wallet-active', _rev: '99-x', title: OTHER })
			// the late continuation runs now: its pointer write is refused (the save abandoned it), so the other account's pointer stays
			jest.advanceTimersByTime(25_000)
			// the late continuation is a chain of awaits (pointer read, then the pointer put): flush it fully
			for (let k = 0; k < 2000; k++) await Promise.resolve()
			expect([...pouchDbs.values()][0].get('wallet-active')?.title).toBe(OTHER)
		} finally {
			mod.endRestoreWriteWindow()
		}
	})

	it('(B1) browser: a transient read failure closes the connection, retries once, and writes the record once', async () => {
		await resetBrowser()
		g.__pouchFault = { op: 'get', name: 'InvalidStateError', times: 1 }
		const res = await settle(mod.persistInitRecord(recWith('bcase1')))
		expect(res.ok).toBe(true)
		expect(stats.closes).toBeGreaterThanOrEqual(1)
		expect(stats.puts).toBe(1)
		expect(storedRecord()?.profiles?.[0]?.nickname).toBe('bcase1')
		expect(persistNotice.isPersistFailed()).toBe(false)
	})

	it('(B2) browser: both reads hang; the second try only shows the notice and waits (no page_idb_unknown); after unlock it saves once, the notice clears', async () => {
		await resetBrowser()
		g.__pouchFault = { op: 'get', name: 'UnknownError', times: 2, hang: 'hold' }
		const putsBefore = stats.puts
		const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined)
		const box = track(mod.persistInitRecord(recWith('bcase2')))
		await pump(12_000)
		expect(box.done).toBe(false)
		expect(stats.closes).toBeGreaterThanOrEqual(1)
		expect(persistNotice.isPersistFailed()).toBe(true)
		releaseHeld()
		await pump(3_000)
		expect(box.done && box.ok).toBe(true)
		expect(stats.puts).toBe(putsBefore + 1)
		expect(storedRecord()?.profiles?.[0]?.nickname).toBe('bcase2')
		expect(persistNotice.isPersistFailed()).toBe(false)
		expect(warn.mock.calls.map((c) => String(c[0])).filter((t) => t.startsWith('[persistInitRecord] page_idb_unknown'))).toHaveLength(0)
		warn.mockRestore()
	})

	it('(B3) browser: a record write that fails after it started is not replayed by the save', async () => {
		await resetBrowser()
		g.__pouchFault = { op: 'put', name: 'InvalidStateError', times: 1 }
		const res = await settle(mod.persistInitRecord(recWith('bcase3')))
		expect(res.ok).toBe(false)
		expect(!res.ok && (res.error as { name?: string }).name).toBe('InvalidStateError')
		expect(stats.putAttempts).toBe(1)
		expect(storedRecord()?.profiles?.[0]?.nickname).not.toBe('bcase3')
	})
	// H47-106 (late write, r6): helpers for the held operations, the notice and the account record. Synthetic values only.
	const realImmediate: (cb: () => void) => unknown = require('timers').setImmediate
	const releaseHeld = (): void => {
		g.__pouchFault = null
		const held = (globalThis as { __held?: Array<() => void> }).__held ?? []
		;(globalThis as { __held?: Array<() => void> }).__held = []
		held.forEach((release) => release())
	}
	const track = <T,>(p: Promise<T>) => {
		const box: { done: boolean; ok: boolean; value?: T; error?: unknown } = { done: false, ok: false }
		p.then(
			(value) => {
				box.done = true
				box.ok = true
				box.value = value
			},
			(error) => {
				box.done = true
				box.error = error
			},
		)
		return box
	}
	/** Advances fake time in 100 ms steps, letting the awaited chains run between steps. */
	const pump = async (ms: number): Promise<void> => {
		for (let t = 0; t < ms; t += 100) {
			for (let k = 0; k < 100; k++) await Promise.resolve()
			// WebCrypto (AES-GCM in the create flow) answers from the thread pool: a real macrotask turn lets it land
			for (let k = 0; k < 3; k++) await new Promise<void>((resolve) => realImmediate(resolve))
			jest.advanceTimersByTime(100)
		}
		for (let k = 0; k < 200; k++) await Promise.resolve()
	}
	/** Account keyIDs of every stored record (the page database holds the init document and the account group documents). */
	const storedKeyIds = (): string[] => {
		const out: string[] = []
		for (const docs of pouchDbs.values()) {
			for (const d of docs.values()) {
				try {
					const rec = JSON.parse(Buffer.from(String(d.title ?? ''), 'base64').toString('utf8'))
					const keyID = rec?.profiles?.[0]?.keyID
					if (keyID) out.push(String(keyID).toLowerCase())
				} catch {
					// not a stored account record
				}
			}
		}
		return out
	}
	/** accountName of every stored record (H47-106 r1: the first account's record carries the name the create was given). */
	const storedAccountNames = (): string[] => {
		const out: string[] = []
		for (const docs of pouchDbs.values()) {
			for (const d of docs.values()) {
				try {
					const rec = JSON.parse(Buffer.from(String(d.title ?? ''), 'base64').toString('utf8'))
					const name = rec?.beamio?.accountName
					if (name) out.push(String(name))
				} catch {
					// not a stored account record
				}
			}
		}
		return out
	}
	/** A save whose reads hang on both tries: the first try is released by the 5 s bound and reconnects; the second try only shows the notice. */
	const lockedSave = async (tag: string, releaseAtMs: number) => {
		await resetBrowser()
		g.__pouchFault = { op: 'get', name: 'UnknownError', times: 2, hang: 'hold' }
		const putsBefore = stats.puts
		const box = track(mod.persistInitRecord(recWith(tag)))
		await pump(12_000)
		expect(box.done).toBe(false)
		expect(persistNotice.isPersistFailed()).toBe(true)
		await pump(releaseAtMs - 12_000)
		expect(box.done).toBe(false)
		releaseHeld()
		await pump(3_000)
		expect(box.done && box.ok).toBe(true)
		expect(stats.puts).toBe(putsBefore + 1)
		expect(storedRecord()?.profiles?.[0]?.nickname).toBe(tag)
		expect(persistNotice.isPersistFailed()).toBe(false)
	}
	const W = E0.Wallet.fromPhrase(PHRASE_B) as { address: string; privateKey: string }
	const newWalletStub = async () => ({ mnemonicPhrase: PHRASE_B, profiles: [{ keyID: String(W.address).toLowerCase(), privateKeyArmor: W.privateKey }] })
	const emptyStub = async () => ({ status: 'empty' })
	const posts: string[] = []
	const installFetch = (): void => {
		posts.length = 0
		;(globalThis as { fetch?: unknown }).fetch = jest.fn(async (url: unknown) => {
			if (String(url).includes('/api/addUser')) posts.push(String(url))
			return { ok: true, status: 200, json: async () => ({ ok: true }) }
		})
	}
	const recoverFirst = (extra: Record<string, unknown>) =>
		mod.createRecover('synthtag', '123456', { deps: { checkStatus: emptyStub, createWallet: newWalletStub, ...extra } as never })

	it('(B1-r6) browser: a read that never answers is released by the 5 s bound, the reconnect saves it once, and no notice is left', async () => {
		await resetBrowser()
		g.__pouchFault = { op: 'get', name: 'UnknownError', times: 1, hang: 'nothing' }
		const res = await settle(mod.persistInitRecord(recWith('nb1')))
		expect(res.ok).toBe(true)
		expect(stats.closes).toBeGreaterThanOrEqual(1)
		expect(stats.puts).toBe(1)
		expect(storedRecord()?.profiles?.[0]?.nickname).toBe('nb1')
		expect(persistNotice.isPersistFailed()).toBe(false)
	})

	it('(C-r6) browser: both reads hang for 30 s: the notice shows at once, nothing is given up, and the save lands after the unlock', async () => {
		await lockedSave('nc30', 30_000)
	})

	it('(B2-r6) browser: both reads hang for 16 s: the save waits and lands at the unlock, with no give-up', async () => {
		await lockedSave('nb16', 16_000)
	})

	it('(later-r6) browser: after the reconnect a later read (after the first try) holds past 5 s: no refusal, the save lands after the unlock', async () => {
		await resetBrowser()
		// the first read of the first try (the group document) never answers: the bound releases it and the connection is replaced
		g.__pouchFault = { op: 'get', name: 'UnknownError', times: 1, hang: 'nothing' }
		const box = track(mod.persistInitRecord(recWith('nls')))
		await pump(5_050)
		expect(stats.closes).toBeGreaterThanOrEqual(1)
		// the retry's own record-document read passes (skip 1); the read after it, a later step, never answers
		g.__pouchFault = { op: 'get', name: 'UnknownError', times: 1, hang: 'hold', docId: 'init', skip: 1 }
		await pump(6_000)
		expect(box.done).toBe(false)
		expect(persistNotice.isPersistFailed()).toBe(true)
		releaseHeld()
		await pump(3_000)
		expect(box.done && box.ok).toBe(true)
		expect(storedRecord()?.profiles?.[0]?.nickname).toBe('nls')
		expect(persistNotice.isPersistFailed()).toBe(false)
	})

	it('(reject-r6) browser: a real rejection on the second try is still page_idb_unknown, one log line, nothing written', async () => {
		await resetBrowser()
		g.__pouchFault = { op: 'get', name: 'UnknownError', times: 1, hang: 'nothing' }
		const putsBefore = stats.puts
		const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined)
		const box = track(mod.persistInitRecord(recWith('nsr')))
		await pump(5_050)
		expect(stats.closes).toBeGreaterThanOrEqual(1)
		g.__pouchFault = { op: 'get', name: 'InvalidStateError', times: Number.POSITIVE_INFINITY }
		await pump(3_000)
		expect(box.done && !box.ok).toBe(true)
		expect((box.error as Error).message).toBe('page_idb_unknown')
		expect(stats.puts).toBe(putsBefore)
		const lines = warn.mock.calls.map((c) => String(c[0])).filter((t) => t.startsWith('[persistInitRecord] page_idb_unknown'))
		expect(lines).toHaveLength(1)
		expect(lines[0]).toMatch(/^\[persistInitRecord\] page_idb_unknown stage=docForRecord reason=read_failed retried=true sameDoc=(true|false)$/)
		warn.mockRestore()
	})

	it('(tryagain-r6) a Try again pressed while the save is held queues a second save; both land after the unlock, no concurrent write, the notice clears', async () => {
		await resetBrowser()
		globals.setCoNET_Data(recWith('nta'))
		g.__pouchFault = { op: 'get', name: 'UnknownError', times: 2, hang: 'hold' }
		const first = track(mod.storeSystemDataAndWait())
		await pump(12_000)
		expect(first.done).toBe(false)
		expect(persistNotice.isPersistFailed()).toBe(true)
		const again = track(persistNotice.retryPersist())
		await pump(1_000)
		expect(again.done).toBe(false)
		expect(stats.putAttempts).toBe(0)
		releaseHeld()
		await pump(5_000)
		expect(first.done && first.value).toBe(true)
		expect(again.done && again.value).toBe(true)
		expect(storedRecord()?.profiles?.[0]?.nickname).toBe('nta')
		expect(persistNotice.isPersistFailed()).toBe(false)
	})

	it('(bar-flush-r6) the flush path: held, the notice shows; after the unlock the save lands and the notice clears', async () => {
		await resetBrowser()
		globals.setCoNET_Data(recWith('bf'))
		g.__pouchFault = { op: 'get', name: 'UnknownError', times: 2, hang: 'hold' }
		const box = track(mod.flushStoreSystemData())
		await pump(12_000)
		expect(box.done).toBe(false)
		expect(persistNotice.isPersistFailed()).toBe(true)
		releaseHeld()
		await pump(3_000)
		expect(box.done && box.value).toBe(true)
		expect(storedRecord()?.profiles?.[0]?.nickname).toBe('bf')
		expect(persistNotice.isPersistFailed()).toBe(false)
	})

	it('(memory-r6) the late account save does not overwrite the memory copy: a new object set while held stays', async () => {
		await resetBrowser()
		globals.setCoNET_Data(recWith('nv1'))
		g.__pouchFault = { op: 'get', name: 'UnknownError', times: 2, hang: 'hold' }
		const box = track(mod.persistAndVerifyLocalWallet(undefined, { keepMemory: () => true } as never))
		await pump(12_000)
		globals.setCoNET_Data({ ...recWith('nv2') })
		releaseHeld()
		await pump(3_000)
		expect(box.done && box.ok).toBe(true)
		expect(globals.CoNET_Data?.profiles?.[0]?.nickname).toBe('nv2')
	})

	it('(first-r6) a first account whose save is held: the create returns persistFailed at about 11 s, and the save still lands after the unlock', async () => {
		await resetBrowser()
		installFetch()
		mod.chainIdentityRead.read = async () => ({ status: 'no_account' })
		g.__pouchFault = { op: 'get', name: 'UnknownError', times: 2, hang: 'hold' }
		const box = track(recoverFirst({ readActivePointer: async () => 'init' }))
		await pump(12_000)
		expect(box.done).toBe(true)
		expect(box.ok && (box.value as { persistFailed?: boolean }).persistFailed).toBe(true)
		// the create went on with its memory copy; a new object set now must survive the late save (createRecover passes keepMemory)
		const cur = globals.CoNET_Data as Loose
		globals.setCoNET_Data({ ...cur, profiles: [{ ...cur.profiles[0], nickname: 'mem-new' }] })
		releaseHeld()
		await pump(10_000)
		expect(storedKeyIds()).toContain(String(W.address).toLowerCase())
		expect(storedAccountNames()).toContain('synthtag')
		expect(globals.CoNET_Data?.profiles?.[0]?.nickname).toBe('mem-new')
	})

	it('(keep-r6) createRecover hands the first account\'s save the account name and a keepMemory that reads true after the early release', async () => {
		await resetBrowser()
		installFetch()
		mod.chainIdentityRead.read = async () => ({ status: 'no_account' })
		let seen: { tag?: unknown; opts?: { keepMemory?: () => boolean } } = {}
		const persist = (tag?: unknown, opts?: { keepMemory?: () => boolean }) => {
			seen = { tag, opts }
			return new Promise<never>(() => undefined)
		}
		const box = track(recoverFirst({ readActivePointer: async () => 'init', persist }))
		await pump(12_000)
		expect(box.done).toBe(true)
		expect(seen.tag).toBe('synthtag')
		expect(typeof seen.opts?.keepMemory).toBe('function')
		expect(seen.opts?.keepMemory?.()).toBe(true)
	})

	it('(shell-15s-r6) shell build: a first account whose save is slow is not released at 11 s; the create waits for the save and returns no persistFailed', async () => {
		await resetBrowser()
		installFetch()
		mod.chainIdentityRead.read = async () => ({ status: 'no_account' })
		g.__shellMode = true
		const slowSave = (tag: string | undefined, o: unknown) =>
			new Promise<void>((resolve) => setTimeout(resolve, 30_000)).then(() => { void tag; void o })
		const box = track(mod.createRecover('synthtag', '123456', { deps: { checkStatus: emptyStub, createWallet: newWalletStub, readActivePointer: async () => 'init', persist: slowSave as never } as never }))
		await pump(15_000)
		expect(box.done).toBe(false)
		expect(persistNotice.isPersistFailed()).toBe(false)
		await pump(20_000)
		expect(box.done && box.ok).toBe(true)
		expect((box.value as { persistFailed?: boolean }).persistFailed).toBeUndefined()
	})

	it('(nonfirst-r6) a non-first account whose save is held is not released at 11 s: it waits for the unlock', async () => {
		await resetBrowser()
		installFetch()
		mod.chainIdentityRead.read = async () => ({ status: 'no_account' })
		const box = track(mod.createRecover('synthtag', '123456', { deps: { checkStatus: async () => ({ status: 'loaded', data: clone(rec) }), createWallet: newWalletStub } as never }))
		g.__pouchFault = { op: 'get', name: 'UnknownError', times: 2, hang: 'hold' }
		await pump(15_000)
		expect(box.done).toBe(false)
		releaseHeld()
		await pump(3_000)
		expect(box.done && box.ok).toBe(true)
		expect((box.value as { persistFailed?: boolean }).persistFailed).toBeUndefined()
	})

	it('(pointer-hang-r6) the account pointer read never answers: after 5 s the create goes on (newUser runs), and it is not released early', async () => {
		await resetBrowser()
		installFetch()
		mod.chainIdentityRead.read = async () => ({ status: 'no_account' })
		g.__pouchFault = { op: 'get', name: 'UnknownError', times: 2, hang: 'hold' }
		const box = track(recoverFirst({ readActivePointer: () => new Promise<string | null>(() => undefined) }))
		await pump(5_500)
		expect(posts).toHaveLength(1)
		await pump(20_000)
		expect(box.done).toBe(false)
		releaseHeld()
		await pump(3_000)
		expect(box.done && box.ok).toBe(true)
		expect((box.value as { persistFailed?: boolean }).persistFailed).toBeUndefined()
	})

	it('(pointer-other-r6) an account pointer naming another document: the create is not released early and waits for the unlock', async () => {
		await resetBrowser()
		installFetch()
		mod.chainIdentityRead.read = async () => ({ status: 'no_account' })
		g.__pouchFault = { op: 'get', name: 'UnknownError', times: 2, hang: 'hold' }
		const box = track(recoverFirst({ readActivePointer: async () => 'GROUP_DOC_OTHER' }))
		await pump(15_000)
		expect(box.done).toBe(false)
		releaseHeld()
		await pump(3_000)
		expect(box.done && box.ok).toBe(true)
		expect((box.value as { persistFailed?: boolean }).persistFailed).toBeUndefined()
	})
})
