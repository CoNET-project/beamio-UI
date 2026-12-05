/**
 * @jest-environment node
 */
// Wallet records are kept per address (walletRecordGroups.ts). Whole chain through the production functions (createRecover, createOrGetWallet, the page writers, the chat
// document stores) over an in-memory PouchDB: a device that holds only A's private key goes to the onboarding, creates or restores B, and A's record and unsent item
// stay byte for byte; B neither sees nor can read them; restoring A brings its history and unsent item back, also after a restart.
// Limits: the store is an in-memory stand-in for PouchDB (no real IndexedDB, one tab); the registry answer and the account POST are test doubles. Synthetic values only (public BIP-39 test phrases).
import { holdShellSessionFromPhrase, releaseShellSessionSignerHold } from './shellSessionSigner'
import { isPersistFailed } from './persistNoticeStatus'
/* eslint-disable @typescript-eslint/no-var-requires */

jest.mock('@/workers/appDaemon/client', () => ({}))
jest.mock('@/workers/beamioTag/client', () => ({}))
jest.mock('@/services/chatWorkerBridge', () => ({}))
jest.mock('@/services/chatMediaWorkerBridge', () => ({}))
// the product sync to the shell (unit f3 follow-up): a recording double, so the product disable path can be seen to call it
// the first pwaWalletSync with the cipher (set passcode): a recording double whose reply is ok (completes the set)
jest.mock('./pwaWalletSyncTransport', () => ({
	...jest.requireActual('./pwaWalletSyncTransport'),
	sendPwaWalletSyncCipher: (command: string, seq: number, cipher: unknown, passcode?: string) => {
		const g = globalThis as { __cipherSyncCalls?: unknown[]; __cipherReply?: string }
		;(g.__cipherSyncCalls ??= []).push({ command, seq, cipher, passcode })
		return Promise.resolve({ code: g.__cipherReply ?? 'ok' })
	},
}))
jest.mock('./shellMnemonicSync', () => ({
	shellMnemonicSync: { sync: jest.fn(async () => ({ kind: 'unavailable', tx: 0 })) },
}))
// 模块加载桩：beamio.ts 静态导入 argon2WorkerBridge（含 import.meta，Jest 无法加载）。KDF 经 setMnemonicKdfForTest / setPasscodeKdfForTest 注入（见 beforeAll）。
// the account password hash of createRecover runs at a test cost (the worker cannot load under jest)
jest.mock('@/services/argon2WorkerBridge', () => ({ argon2idAsync: async (pw: Uint8Array, salt: Uint8Array) => jest.requireActual('@noble/hashes/argon2.js').argon2id(pw, salt, { m: 8, t: 1, p: 1, dkLen: 32 }) }))
// the production cooldown store is IndexedDB; this suite has none, so the cooldown record is the in-memory atomic store (test double)
jest.mock('./passcode/passcodeWrapStore', () => {
	const actual = jest.requireActual('./passcode/passcodeWrapStore')
	return {
		...actual,
		idbKeyValueDb: () => ((globalThis as { __cooldownDb?: unknown }).__cooldownDb ??= actual.memoryAtomicKeyValueDb()),
	}
})

// the in-memory PouchDB (the browser store's I/O boundary); the raw documents are reachable for seeding and inspection
jest.mock('pouchdb', () => {
	const dbs = new Map<string, Map<string, { _id: string; _rev: string; title?: string }>>()
	function PouchDB(name: string) {
		if (!dbs.has(name)) dbs.set(name, new Map())
		const docs = dbs.get(name)!
		return {
			get: async (id: string) => {
				const g = globalThis as { __pouchReadFailures?: Set<string>; __pouchReadIds?: string[] }
				;(g.__pouchReadIds ??= []).push(id)
				if (g.__pouchReadFailures?.has(id)) throw new Error('synthetic_old_wallet_read_failure')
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
				const g = globalThis as { __pouchWriteIds?: string[]; __pouchWriteFailures?: Set<string> }
				;(g.__pouchWriteIds ??= []).push(doc._id)
				if (g.__pouchWriteFailures?.has(doc._id)) throw new Error('synthetic_wallet_route_write_failure')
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
			allDocs: async (o: { startkey?: string; endkey?: string } = {}) => ({ rows: [...docs.keys()].filter((k) => k >= (o.startkey ?? '') && k <= (o.endkey ?? '\uffff')).sort().map((id) => ({ id })) }),
			remove: async (arg: string | { _id: string }) => {
				const id = typeof arg === 'string' ? arg : arg._id
				const g = globalThis as { __pouchRemoveIds?: string[] }
				;(g.__pouchRemoveIds ??= []).push(id)
				docs.delete(id)
			},
			close: async () => undefined,
		}
	}
	return { __esModule: true, default: PouchDB, __dbs: dbs }
})

jest.mock('./idbBlobCompat', () => ({ ...jest.requireActual('./idbBlobCompat'), idbBlobCompatReady: async () => 'ok' }))

// the shell flag is a test switch (the production check reads the native bridge)
jest.mock('./shellContext', () => ({ isShellContext: () => (globalThis as { __shellMode?: boolean }).__shellMode === true }))

// the native account answer (walletEoaAddress): a per-case stub; default is a refusal (no channel in the test)
jest.mock('./walletEoaAddress', () => ({
	readWalletEoaAddress: async () => (globalThis as { __nativeEoa?: unknown }).__nativeEoa ?? { kind: 'refused', code: 'error' },
}))

// the native record store (the shell's I/O boundary). The write follows the real rule: the page copy goes through
// sanitizeForBridge + stripWalletFields (W-class and PGP private never sent, shellRecordStore.ts sanitizedCopy); the native
// side keeps its own W-class fields (mnemonicPhrase and profiles[].privateKeyArmor), merged below.
jest.mock('./shellRecordStore', () => {
	const actual = jest.requireActual('./shellRecordStore')
	const sanitizer = jest.requireActual('./shellRecordSanitizer')
	return {
		...actual,
		shellRecordWrite: async (data: unknown) => {
			const g = globalThis as { __shellStore?: Loose; __shellRev?: number }
			// the real write whitelist first (shellRecordStore buildShellRecordWriteCommand): a PGP public container or private material is refused
			const store = jest.requireActual('./shellRecordStore')
			const command = store.buildShellRecordWriteCommand(0, data as Loose, 0)
			;(globalThis as { __shellLastPayload?: unknown }).__shellLastPayload = JSON.parse(JSON.stringify(command.record))
			const sent = sanitizer.stripWalletFields(sanitizer.sanitizeForBridge(data)) as Loose
			const prev = g.__shellStore
			if (prev) {
				if (prev.mnemonicPhrase !== undefined) sent.mnemonicPhrase = prev.mnemonicPhrase
				for (const p of (sent.profiles ?? []) as Loose[]) {
					const q = ((prev.profiles ?? []) as Loose[]).find((x) => x.keyID === p.keyID)
					if (q && q.privateKeyArmor !== undefined) p.privateKeyArmor = q.privateKeyArmor
				}
			}
			g.__shellStore = JSON.parse(JSON.stringify(sent))
			g.__shellRev = (g.__shellRev ?? 0) + 1
			return { status: 'ok', rev: g.__shellRev }
		},
		shellRecordRead: async () => {
			const g = globalThis as { __shellStore?: unknown; __shellRev?: number }
			if (g.__shellStore === '__unknown__') return { status: 'error', reason: 'not_ready' } // a native read that did not answer
			if (g.__shellStore === undefined) return { status: 'absent' }
			return { status: 'ok', record: JSON.parse(JSON.stringify(g.__shellStore)), rev: g.__shellRev ?? 0, walletFieldsRedacted: false }
		},
		prepareShellFreshWrite: async () => ({ isolated: false }),
	}
})

type Loose = Record<string, any>

// the in-memory device key store (test double of the IndexedDB device store): a CryptoKey is kept by reference
const deviceStore = new Map<string, unknown>()
function installDeviceKeyShim(): void {
	const reqFor = (run: () => void) => {
		const r: { result?: unknown; onsuccess?: ((e: unknown) => void) | null } = {}
		queueMicrotask(() => {
			run()
			r.onsuccess?.({ target: r })
		})
		return r
	}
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
	void reqFor
}

if (!(globalThis as { window?: unknown }).window) {
	// node env: a minimal window (location only), enough for the browser-side URL constants and the iOS bridge probe
	;(globalThis as { window?: unknown }).window = { location: { origin: 'http://localhost' }, addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => true }
}
const E0 = require('ethers')
const PHRASE_A = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
const PHRASE_B = 'legal winner thank year wave sausage worth useful legal winner thank yellow'

describe('wallet records per address: the whole chain from a key-only device', () => {
	let mod: Loose
	let globals: Loose
	let pouchDbs: Map<string, Map<string, { _id?: string; _rev?: string; title?: string }>>
	let encodeInitRaw: (d: unknown) => string
	let parseInitRaw: (b64: string) => Loose | null

	beforeAll(() => {
		const { webcrypto } = require('crypto')
		if (!(globalThis as { crypto?: { subtle?: unknown } }).crypto?.subtle) Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true })
		const util = require('util')
		;(globalThis as { TextEncoder?: unknown }).TextEncoder ??= util.TextEncoder
		;(globalThis as { TextDecoder?: unknown }).TextDecoder ??= util.TextDecoder
		installDeviceKeyShim()
		globals = require('@/utils/globals')
		mod = require('./beamio')
		const { argon2id } = require('@noble/hashes/argon2.js')
		const testKdf = async (pw: Uint8Array, salt: Uint8Array) => Uint8Array.from(argon2id(pw, salt, { m: 8, t: 1, p: 1, dkLen: 32 }))
		require('@/services/passcode/mnemonicCipherV3').setMnemonicKdfForTest(testKdf)
		require('@/services/passcode/walletWrap').setPasscodeKdfForTest(testKdf)
		encodeInitRaw = require('./initRecordCodec').encodeInitRaw
		parseInitRaw = require('./initRecordCodec').parseInitRaw
		pouchDbs = require('pouchdb').__dbs
	})
	afterAll(() => {
		require('@/services/passcode/mnemonicCipherV3').setMnemonicKdfForTest(null)
		require('@/services/passcode/walletWrap').setPasscodeKdfForTest(null)
	})

	const acct = (phrase: string) => { const w = E0.Wallet.fromPhrase(phrase); return { keyID: String(w.address).toLowerCase(), privateKeyArmor: w.privateKey as string } }
	const A = acct(PHRASE_A)
	const B = acct(PHRASE_B)
	const PEER = '0x' + '11'.repeat(20)
	const A_ROW = { address: PEER, messages: [{ id: 'm-a-history', sendId: 's-a-history', from: 'me', text: 'a-history-text', createdAt: 1, status: 'sent' }], chatData: {} }
	const A_ITEM = { v: 1 as const, sendId: 'a-pending-1', peer: PEER, text: 'a-pending-text', createdAt: 2, queuedAt: 2, armor: '-----ARMOR-A-----', armorDigest: '0x' + 'cd'.repeat(32) }
	const db = () => [...pouchDbs.values()][0]!
	const snapshot = () => new Map([...db().entries()].map(([id, d]) => [id, d.title ?? '']))
	/** what a restart reads: the module memory is dropped, the store stays */
	const restart = async () => {
		await mod.flushShellNativeSync()
		globals.setCoNET_Data(null)
		mod.setPageWritePermit(null)
		const read = await mod.checkStorageWithStatus({ probe: true })
		return read as { status: string; data?: Loose; reason?: string }
	}
	const storesOf = (a: { keyID: string; privateKeyArmor: string }) => {
		const { createChatDocStores } = require('./chatDocStores')
		return createChatDocStores({ eoa: a.keyID, privateKey: a.privateKeyArmor, nativeShell: false, doc: mod.chatDraftDocAdapter })
	}
	/** a device that holds only A's private key, with a stored chat row and one unsent item of A */
	const seedKeyOnlyA = async () => {
		await restartEmpty()
		db().set('init', { _id: 'init', _rev: '1-p', title: encodeInitRaw({ isReady: true, profiles: [{ ...A, chats: [A_ROW] }] }) })
		mod.setPageWritePermit('page_valid_mnemonic')
		await storesOf(A).queueStore.put(A_ITEM)
		mod.setPageWritePermit(null)
		globals.setCoNET_Data(null)
	}
	const restartEmpty = async () => {
		await mod.flushShellNativeSync()
		;(globalThis as { __shellMode?: boolean }).__shellMode = false
		globals.setCoNET_Data(clone(full(PHRASE_A, A)))
		await mod.persistInitRecord(clone(full(PHRASE_A, A))).catch(() => undefined)
		db().clear()
		globals.setCoNET_Data(null)
		mod.setPageWritePermit(null)
	}
	/** A was actually authenticated from its mnemonic and used the legacy `init` record before B is restored. */
	const seedAuthenticatedLegacyA = async () => {
		await restartEmpty()
		db().set('init', { _id: 'init', _rev: '1-p', title: encodeInitRaw({ ...full(PHRASE_A, A), profiles: [{ ...A, chats: [A_ROW] }] }) })
		mod.setPageWritePermit('page_valid_mnemonic')
		await storesOf(A).queueStore.put(A_ITEM)
		mod.setPageWritePermit(null)
		globals.setCoNET_Data(null)
	}
	const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v))
	const full = (phrase: string, a: { keyID: string; privateKeyArmor: string }) => ({ mnemonicPhrase: phrase, isReady: true, profiles: [{ ...a }] })
	/** the page's restore: the wallet from the phrase, saved inside the restore write window */
	const restore = async (phrase: string) => {
		mod.allowRestoreWrite()
		try {
			await mod.createOrGetWallet(phrase)
			return await mod.persistAndVerifyLocalWallet()
		} finally {
			mod.endRestoreWriteWindow()
		}
	}
	/** explicit LoadingPage path: a validated restore already supplies `temp`, so init(temp) sets that wallet before the durable save */
	const persistExplicitRestoreTemp = async (phrase: string, account: { keyID: string; privateKeyArmor: string }) => {
		globals.setCoNET_Data(clone(full(phrase, account)))
		mod.allowRestoreWrite()
		try {
			return await mod.persistAndVerifyLocalWallet(undefined, { explicitRecoveryOwnerOnly: true })
		} finally {
			mod.endRestoreWriteWindow()
		}
	}
	const aDocs = (all: Map<string, string>) => [...all].filter(([id]) => id === 'init' || id.startsWith(`chat-queue-v1:${A.keyID}`))
	const unchanged = (before: Map<string, string>) => {
		const now = snapshot()
		for (const [id, bytes] of aDocs(before)) expect([id, now.get(id)]).toEqual([id, bytes])
	}
	const expectCannotSeeA = async (other: { keyID: string; privateKeyArmor: string }, record: Loose) => {
		expect(JSON.stringify(record)).not.toContain('a-history-text')
		expect(JSON.stringify(record).toLowerCase()).not.toContain(A.privateKeyArmor.toLowerCase())
		const mine = storesOf(other)
		expect(await mine.queueStore.list()).toEqual([])
		expect(await mine.queueStore.rawSendIds()).toEqual([])
		expect(await mine.queueStore.get(A_ITEM.sendId)).toBeNull()
		// A's unsent item does not open with the other wallet's key
		expect(await mine.codec.decode(snapshot().get(`chat-queue-v1:${A.keyID}:${A_ITEM.sendId}`)!)).toBeNull()
	}
	const expectAIsBack = async () => {
		const read = await restart()
		expect(read.status).toBe('loaded')
		expect(read.data!.profiles[0].keyID.toLowerCase()).toBe(A.keyID)
		expect(read.data!.mnemonicPhrase).toBe(PHRASE_A)
		expect(JSON.stringify(read.data)).toContain('a-history-text')
		const pending = await storesOf(A).queueStore.list()
		expect(pending).toEqual([A_ITEM]) // the same sendId and the same stored armor: it is continued, not rebuilt
		mod.setPageWritePermit('page_valid_mnemonic')
		await storesOf(A).queueStore.remove(A_ITEM.sendId) // A can act on its own item
		expect(await storesOf(A).queueStore.list()).toEqual([])
		mod.setPageWritePermit(null)
	}

	let fetchCalls: Array<{ url: string; body: string }> = []
	beforeEach(() => {
		fetchCalls = []
		mod.chainIdentityRead.read = async () => ({ status: 'no_account' })
		;(globalThis as { fetch?: unknown }).fetch = async (url: unknown, init?: { body?: string }) => {
			fetchCalls.push({ url: String(url), body: String(init?.body ?? '') })
			return { ok: true, status: 200, json: async () => ({ ok: true }), text: async () => '{"ok":true}' }
		}
	})

	it('create: key-only A -> a new wallet B is created and saved beside A; B sees nothing of A; restoring A after a restart brings back its history and unsent item', async () => {
		await seedKeyOnlyA()
		const before = snapshot()
		const made = await mod.createRecover('synthbob', 'Synthetic-Password-123456')
		expect(made).toBeTruthy()
		const read = await restart()
		expect(read.status).toBe('loaded')
		const created = { keyID: String(read.data!.profiles[0].keyID).toLowerCase(), privateKeyArmor: String(read.data!.profiles[0].privateKeyArmor) }
		expect(created.keyID).not.toBe(A.keyID)
		expect(read.data!.mnemonicPhrase).toBeTruthy()
		unchanged(before)
		await expectCannotSeeA(created, read.data!)
		// nothing of A left the page while B was made
		const sent = fetchCalls.map((c) => c.url + c.body).join('\n').toLowerCase()
		for (const secret of ['a-history-text', 'a-pending-text', A.keyID, A.privateKeyArmor.slice(2).toLowerCase()]) expect(sent).not.toContain(secret.toLowerCase())

		await restore(PHRASE_A)
		await expectAIsBack()
		expect(snapshot().get(`wallet-init-${created.keyID}`)).toBeTruthy() // B stays
	})

	it('a registered mnemonic wallet stays active when the old separate-create action is requested', async () => {
		await seedAuthenticatedLegacyA()
		const before = snapshot()
		mod.chainIdentityRead.read = async (eoa: string) => eoa.toLowerCase() === A.keyID
			? ({ status: 'ok', info: { exists: true } as never })
			: ({ status: 'no_account' })
		await expect(mod.createRecover('synthbob', 'Synthetic-Password-123456')).rejects.toMatchObject({ step: 'existing_wallet_registered' })
		expect(fetchCalls).toHaveLength(0)
		unchanged(before)
		await expect(mod.createRecover('synthbob', 'Synthetic-Password-123456', { createNewAlongside: true })).rejects.toMatchObject({ step: 'local_wallet_unconfirmed' })
		expect(fetchCalls).toHaveLength(0)
		const active = await restart()
		expect(active.status).toBe('loaded')
		expect(active.data!.profiles[0].keyID.toLowerCase()).toBe(A.keyID)
		unchanged(before)
	})

	it('restore: key-only A -> B restored from its phrase -> restart -> A restored -> restart: both records are kept and A continues its own item', async () => {
		await seedKeyOnlyA()
		const before = snapshot()
		await restore(PHRASE_B)
		const read = await restart()
		expect(read.data!.profiles[0].keyID.toLowerCase()).toBe(B.keyID)
		unchanged(before)
		await expectCannotSeeA(B, read.data!)
		const bBytes = snapshot().get(`wallet-init-${B.keyID}`)

		await restore(PHRASE_A)
		await expectAIsBack()
		expect(snapshot().get(`wallet-init-${B.keyID}`)).toBe(bBytes)
		// and back to B: its own record again
		await restore(PHRASE_B)
		expect((await restart()).data!.profiles[0].keyID.toLowerCase()).toBe(B.keyID)
		expect(JSON.stringify(parseInitRaw(db().get('init')!.title!))).toContain('a-history-text')
	})

	it('a base record that does not parse is left byte for byte: another wallet is saved beside it', async () => {
		await seedKeyOnlyA()
		db().set('init', { _id: 'init', _rev: '1-c', title: 'not-a-record' })
		await restore(PHRASE_B)
		expect(db().get('init')!.title).toBe('not-a-record')
		expect((await restart()).data!.profiles[0].keyID.toLowerCase()).toBe(B.keyID)
	})

	it('restore: B uses only its owner document when reads of A and A queue are failing', async () => {
		await seedAuthenticatedLegacyA()
		const authenticatedA = await restart()
		expect(authenticatedA.status).toBe('loaded')
		const aRouteId = `wallet-owner-route-v1:${A.keyID}`
		const aRouteBefore = snapshot().get(aRouteId)
		expect(JSON.parse(aRouteBefore!).doc).toBe('init')
		const before = snapshot()
		const g = globalThis as { __pouchReadFailures?: Set<string>; __pouchReadIds?: string[]; __pouchWriteIds?: string[]; __pouchRemoveIds?: string[] }
		g.__pouchReadIds = []
		g.__pouchWriteIds = []
		g.__pouchRemoveIds = []
		g.__pouchReadFailures = new Set(['init', `chat-queue-v1:${A.keyID}:${A_ITEM.sendId}`])
		try {
			await persistExplicitRestoreTemp(PHRASE_B, B)
			const read = await restart()
			expect(read.status).toBe('loaded')
			expect(read.data!.profiles[0].keyID.toLowerCase()).toBe(B.keyID)
			unchanged(before)
			expect(g.__pouchReadIds).not.toContain('init')
			expect(g.__pouchReadIds).not.toContain(aRouteId)
			expect(g.__pouchReadIds).not.toContain(`chat-queue-v1:${A.keyID}:${A_ITEM.sendId}`)
			expect(g.__pouchWriteIds).not.toContain('init')
			expect(g.__pouchWriteIds).not.toContain(aRouteId)
			expect(g.__pouchWriteIds).not.toContain(`chat-queue-v1:${A.keyID}:${A_ITEM.sendId}`)
			expect(g.__pouchRemoveIds).not.toContain('init')
			expect(g.__pouchRemoveIds).not.toContain(`chat-queue-v1:${A.keyID}:${A_ITEM.sendId}`)
			await expectCannotSeeA(B, read.data!)
			expect(snapshot().get(aRouteId)).toBe(aRouteBefore)
		} finally {
			g.__pouchReadFailures = undefined
			g.__pouchReadIds = undefined
		}
		await persistExplicitRestoreTemp(PHRASE_A, A)
		await expectAIsBack()
	})

	it('M-1: a restore whose owner route is not trusted still writes to the canonical owner group, and A\'s record is left alone', async () => {
		await seedAuthenticatedLegacyA()
		await restart()
		db().set(`wallet-owner-route-v1:${B.keyID}`, { _id: `wallet-owner-route-v1:${B.keyID}`, _rev: '1-r', title: JSON.stringify({ v: 1, eoa: B.keyID, doc: 'wallet-not-a-route-target' }) })
		const aInit = snapshot().get('init')
		await persistExplicitRestoreTemp(PHRASE_B, B)
		const read = await restart()
		expect(read.status).toBe('loaded')
		expect(read.data!.profiles[0].keyID.toLowerCase()).toBe(B.keyID)
		expect(snapshot().get('init')).toBe(aInit)
		await expectCannotSeeA(B, read.data!)
		await persistExplicitRestoreTemp(PHRASE_A, A)
		await expectAIsBack()
	})

	it('M-2: a route that points at another owner\'s record is treated as empty: B is written to its canonical group and A\'s record is not overwritten', async () => {
		await seedAuthenticatedLegacyA()
		await restart()
		db().set(`wallet-owner-route-v1:${B.keyID}`, { _id: `wallet-owner-route-v1:${B.keyID}`, _rev: '1-r', title: JSON.stringify({ v: 1, eoa: B.keyID, doc: 'init' }) })
		const aInit = snapshot().get('init')
		await persistExplicitRestoreTemp(PHRASE_B, B)
		const read = await restart()
		expect(read.status).toBe('loaded')
		expect(read.data!.profiles[0].keyID.toLowerCase()).toBe(B.keyID)
		expect(snapshot().get('init')).toBe(aInit)
		await expectCannotSeeA(B, read.data!)
		await persistExplicitRestoreTemp(PHRASE_A, A)
		await expectAIsBack()
	})

	it('a verified legacy A route write failure is unavailable and retries before A→B→A', async () => {
		await seedAuthenticatedLegacyA()
		const routeId = `wallet-owner-route-v1:${A.keyID}`
		const initBefore = snapshot().get('init')
		const g = globalThis as { __pouchWriteFailures?: Set<string>; __pouchWriteIds?: string[] }
		g.__pouchWriteFailures = new Set([routeId])
		g.__pouchWriteIds = []
		try {
			expect((await restart()).status).toBe('unavailable')
			expect(snapshot().get(routeId)).toBeUndefined()
			expect(snapshot().get('init')).toBe(initBefore)
			expect(g.__pouchWriteIds).toContain(routeId)
		} finally {
			g.__pouchWriteFailures = undefined
		}
		expect((await restart()).status).toBe('loaded')
		expect(JSON.parse(snapshot().get(routeId)!).doc).toBe('init')
		expect(snapshot().get('init')).toBe(initBefore)
		await persistExplicitRestoreTemp(PHRASE_B, B)
		await persistExplicitRestoreTemp(PHRASE_A, A)
		await expectAIsBack()
		expect(snapshot().get('init')).toBe(initBefore)
	})

	it('a created second wallet whose first save failed: a later save inside the restore write window makes it the active one; outside the window it would not', async () => {
		await seedKeyOnlyA()
		const made = await mod.createRecover('synthbob', 'Synthetic-Password-123456', { deps: { persist: async () => { throw new Error('first save failed') } } }) as Loose
		expect(made.persistFailed).toBe(true)
		const created = made.temp as Loose
		const createdId = String(created.profiles[0].keyID).toLowerCase()
		// the account creation is complete: the gate opens (new_account_created), the window is closed
		mod.setPageWritePermit('new_account_created')
		globals.setCoNET_Data(clone(created))
		// without the window the record is written beside A but the app keeps reading A, and the save is reported as failed
		await expect(mod.persistAndVerifyLocalWallet('synthbob')).rejects.toThrow('missing mnemonicPhrase')
		expect(snapshot().get(`wallet-init-${createdId}`)).toBeTruthy()
		// the onboarding save as the modal runs it now
		mod.setPageWritePermit('new_account_created')
		globals.setCoNET_Data(clone(created))
		mod.allowRestoreWrite()
		try {
			await mod.persistAndVerifyLocalWallet('synthbob')
		} finally {
			mod.endRestoreWriteWindow()
		}
		const read = await restart()
		expect(String(read.data!.profiles[0].keyID).toLowerCase()).toBe(createdId)
	})

	it('the other tabs are told when the active wallet changes, and only then; the signal names no wallet', async () => {
		await seedKeyOnlyA()
		const written: string[] = []
		;(globalThis as { localStorage?: unknown }).localStorage = { setItem: (key: string, value: string) => written.push(`${key}=${value}`), getItem: () => null, removeItem: () => undefined }
		try {
			await restore(PHRASE_B)
			expect(written.filter((w) => w.startsWith('beamio:active-wallet-changed='))).toHaveLength(1)
			expect(written.join(' ').toLowerCase()).not.toContain(B.keyID.slice(2))
			written.length = 0
			mod.setPageWritePermit('page_valid_mnemonic')
			globals.setCoNET_Data(clone(full(PHRASE_A, A)))
			await mod.persistInitRecord(clone(full(PHRASE_A, A)))
			expect(written.filter((w) => w.startsWith('beamio:active-wallet-changed='))).toHaveLength(0)
		} finally {
			delete (globalThis as { localStorage?: unknown }).localStorage
		}
	})

	it('a save outside a creation or a restore never moves the active wallet: a late save of A goes to A\'s record only', async () => {
		await seedKeyOnlyA()
		await restore(PHRASE_B)
		const bBytes = snapshot().get(`wallet-init-${B.keyID}`)
		mod.setPageWritePermit('page_valid_mnemonic')
		const lateA = { ...full(PHRASE_A, A), isReady: true }
		globals.setCoNET_Data(clone(lateA))
		await mod.persistInitRecord(clone(lateA))
		expect((await restart()).data!.profiles[0].keyID.toLowerCase()).toBe(B.keyID)
		expect(snapshot().get(`wallet-init-${B.keyID}`)).toBe(bBytes)
		expect(JSON.stringify(parseInitRaw(db().get('init')!.title!))).toContain('a-history-text')
	})

	it('the reset page of one wallet counts and deletes only that wallet\'s documents and record', async () => {
		await seedKeyOnlyA()
		await restore(PHRASE_B)
		const before = snapshot()
		expect(await mod.chatResetDocAdapter.list('chat-queue-v1:')).toEqual([])
		await mod.wipeLocalWalletForRestore({ includeUnsent: true })
		unchanged(before)
		expect(db().has(`wallet-init-${B.keyID}`)).toBe(false)
		await restore(PHRASE_A)
		await expectAIsBack()
	})
})
