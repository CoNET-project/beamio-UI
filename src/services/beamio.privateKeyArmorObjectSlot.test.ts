/**
 * @jest-environment node
 */
/* eslint-disable @typescript-eslint/no-var-requires */
/**
 * 口令封装的 `privateKeyArmor` 对象槽（wrap 对象）不是私钥字符串。
 * 签名用钥由助记词派生，只进模块内存缓存（derivedSigningArmor.ts）；档案与存储保持对象槽原样，不写回。
 * 合成数据：公开 BIP-39 测试助记词，无真实账户、设备或凭据。
 * 替身沿用 persistRegression.test.ts 的 I/O 替身（内存 PouchDB、设备密钥 shim、KDF 注入）。
 */
jest.mock('@/workers/appDaemon/client', () => ({}))
jest.mock('@/workers/beamioTag/client', () => ({}))
jest.mock('@/services/chatWorkerBridge', () => ({}))
jest.mock('@/services/chatMediaWorkerBridge', () => ({}))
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
jest.mock('@/services/argon2WorkerBridge', () => ({}))
jest.mock('./passcode/passcodeWrapStore', () => {
	const actual = jest.requireActual('./passcode/passcodeWrapStore')
	return {
		...actual,
		idbKeyValueDb: () => ((globalThis as { __cooldownDb?: unknown }).__cooldownDb ??= actual.memoryAtomicKeyValueDb()),
	}
})
jest.mock('pouchdb', () => {
	const dbs = new Map<string, Map<string, { _id: string; _rev: string; title?: string }>>()
	function PouchDB(name: string) {
		if (!dbs.has(name)) dbs.set(name, new Map())
		const docs = dbs.get(name)!
		return {
			get: async (id: string) => {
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
jest.mock('./shellContext', () => ({ isShellContext: () => (globalThis as { __shellMode?: boolean }).__shellMode === true }))
jest.mock('./walletEoaAddress', () => ({
	readWalletEoaAddress: async () => (globalThis as { __nativeEoa?: unknown }).__nativeEoa ?? { kind: 'refused', code: 'error' },
}))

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
const PASS = '482159'

describe('sealed privateKeyArmor slot: derived into memory only', () => {
	let mod: Loose
	let globals: Loose
	let derived: Loose
	let resolver: Loose
	let walletWrap: Loose
	let pouchDbs: Map<string, Map<string, { _id?: string; _rev?: string; title?: string }>>
	let encodeInitRaw: (d: unknown) => string
	let parseInitRaw: (b64: string) => Loose | null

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
		derived = require('./derivedSigningArmor')
		resolver = require('@/utils/resolveSigningPrivateKeyArmor')
		walletWrap = require('./passcode/walletWrap')
		// KDF test double (the real parameters are covered by walletVaultF3Legacy.test.ts)
		const { argon2id } = require('@noble/hashes/argon2.js')
		const testKdf = async (pw: Uint8Array, salt: Uint8Array) => Uint8Array.from(argon2id(pw, salt, { m: 8, t: 1, p: 1, dkLen: 32 }))
		require('@/services/passcode/mnemonicCipherV3').setMnemonicKdfForTest(testKdf)
		walletWrap.setPasscodeKdfForTest(testKdf)
		encodeInitRaw = require('./initRecordCodec').encodeInitRaw
		parseInitRaw = require('./initRecordCodec').parseInitRaw
		pouchDbs = require('pouchdb').__dbs
	})

	afterAll(() => {
		require('@/services/passcode/mnemonicCipherV3').setMnemonicKdfForTest(null)
		walletWrap.setPasscodeKdfForTest(null)
	})

	beforeEach(() => {
		derived.clearDerivedSigningArmor()
		globals.setCoNET_Data(null)
		// A case that locks the chat must not leave the lock for the next case.
		require('./passcode/chatAccessGuard').unlockChatAccess()
	})

	const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v))
	const acct = (phrase: string) => {
		const w = E0.Wallet.fromPhrase(phrase)
		return { keyID: String(w.address).toLowerCase(), privateKeyArmor: w.privateKey as string }
	}
	const A = acct(PHRASE_A)
	const B = acct(PHRASE_B)
	/** A genuine sealed slot: the passcode wrap record of the account's key (AAD bound to keyID and field). */
	const sealed = async (a: { keyID: string; privateKeyArmor: string }): Promise<Loose> => {
		const salt = walletWrap.newSalt()
		const key = await walletWrap.passcodeWrapKey(PASS, salt)
		return walletWrap.wrapField(key, a.privateKeyArmor, 'privateKeyArmor', a.keyID, salt)
	}
	/** The browser 'init' document as stored, decoded. */
	const rawBrowser = (): Loose | null => {
		const db = [...pouchDbs.values()][0]
		const doc = db?.get('init')
		return doc?.title ? parseInitRaw(doc.title) : null
	}

	/** C4: opens a stored object slot under a passcode; resolves to the armor, rejects when the passcode is wrong. */
	const openSlot = async (slot: Loose, pass: string): Promise<string> => {
		const key = await walletWrap.passcodeWrapKey(pass, walletWrap.b64dec(slot.salt))
		return walletWrap.unwrapField(key, slot, 'privateKeyArmor')
	}

	it('T-B1: a sealed slot is derived into memory; the profile and its slot object are returned unchanged', async () => {
		const w = await sealed(A)
		const data: Loose = { mnemonicPhrase: PHRASE_A, isReady: true, profiles: [{ keyID: A.keyID, privateKeyArmor: w }] }
		const out = mod.ensureProfilePrivateKeyArmorFromMnemonic(data)
		expect(out).toBe(data)
		expect(out.profiles[0].privateKeyArmor).toBe(w)
		expect(derived.derivedSigningArmorFor(A.keyID)).toBe(A.privateKeyArmor)
	})

	it('T-B2: derived address differs from the stored keyID: nothing derived, data unchanged', async () => {
		const w = await sealed(A)
		const data: Loose = { mnemonicPhrase: PHRASE_A, isReady: true, profiles: [{ keyID: B.keyID, privateKeyArmor: w }] }
		const out = mod.ensureProfilePrivateKeyArmorFromMnemonic(data)
		expect(out).toBe(data)
		expect(out.profiles[0].privateKeyArmor).toBe(w)
		expect(derived.derivedSigningArmorFor(B.keyID)).toBe('')
		expect(derived.derivedSigningArmorFor(A.keyID)).toBe('')
	})

	it('T-B3: sealed slot without a mnemonic: nothing derived, data unchanged', async () => {
		const w = await sealed(A)
		const data: Loose = { isReady: true, profiles: [{ keyID: A.keyID, privateKeyArmor: w }] }
		const out = mod.ensureProfilePrivateKeyArmorFromMnemonic(data)
		expect(out).toBe(data)
		expect(out.profiles[0].privateKeyArmor).toBe(w)
		expect(derived.derivedSigningArmorFor(A.keyID)).toBe('')
	})

	it('T-B4: the armor derived for account A is never returned for account B (keyID compared)', async () => {
		const wA = await sealed(A)
		mod.ensureProfilePrivateKeyArmorFromMnemonic({ mnemonicPhrase: PHRASE_A, isReady: true, profiles: [{ keyID: A.keyID, privateKeyArmor: wA }] })
		const wB = await sealed(B)
		expect(derived.getSigningPrivateKeyArmor({ privateKeyArmor: wB, keyID: B.keyID })).toBe('')
		expect(derived.derivedSigningArmorFor(B.keyID)).toBe('')
		// A keeps its own armor
		expect(derived.getSigningPrivateKeyArmor({ privateKeyArmor: wA, keyID: A.keyID })).toBe(A.privateKeyArmor)
	})

	it('T-A1: resolveSigningPrivateKeyArmor on a sealed profile does not throw and returns the derived armor', async () => {
		const w = await sealed(A)
		const profile = { keyID: A.keyID, privateKeyArmor: w }
		globals.setCoNET_Data({ mnemonicPhrase: PHRASE_A, isReady: true, profiles: [profile] })
		let got = ''
		expect(() => {
			got = resolver.resolveSigningPrivateKeyArmor(profile)
		}).not.toThrow()
		expect(got).toBe(A.privateKeyArmor)
	})

	it('T-A2: resolveSigningPrivateKeyArmor(undefined) on a sealed CoNET_Data slot does not throw and writes nothing back', async () => {
		const w = await sealed(A)
		const data: Loose = { mnemonicPhrase: PHRASE_A, isReady: true, profiles: [{ keyID: A.keyID, privateKeyArmor: w }] }
		globals.setCoNET_Data(data)
		let got = ''
		expect(() => {
			got = resolver.resolveSigningPrivateKeyArmor(undefined)
		}).not.toThrow()
		expect(got).toBe(A.privateKeyArmor)
		expect(globals.CoNET_Data.profiles[0].privateKeyArmor).toBe(w)
	})

	it('T-A3: a non-empty string slot wins over the derived entry', async () => {
		const wA = await sealed(A)
		mod.ensureProfilePrivateKeyArmorFromMnemonic({ mnemonicPhrase: PHRASE_A, isReady: true, profiles: [{ keyID: A.keyID, privateKeyArmor: wA }] })
		expect(derived.getSigningPrivateKeyArmor({ privateKeyArmor: `  ${B.privateKeyArmor}  `, keyID: A.keyID })).toBe(B.privateKeyArmor)
	})

	it('clear: logout drops the derived armor (M8 red when the clear is removed)', async () => {
		const w = await sealed(A)
		const profile = { keyID: A.keyID, privateKeyArmor: w }
		mod.ensureProfilePrivateKeyArmorFromMnemonic({ mnemonicPhrase: PHRASE_A, isReady: true, profiles: [profile] })
		expect(derived.getSigningPrivateKeyArmor(profile)).toBe(A.privateKeyArmor)
		await mod.lockWalletVaultOnLogout()
		expect(derived.getSigningPrivateKeyArmor(profile)).toBe('')
	})

	it('T-W1: the production writer keeps the stored sealed slot byte-equal after the hydrate-and-write path', async () => {
		const plainRec: Loose = { mnemonicPhrase: PHRASE_A, isReady: true, profiles: [{ keyID: A.keyID, privateKeyArmor: A.privateKeyArmor }] }
		await mod.flushShellNativeSync()
		pouchDbs.clear()
		// production seal: the passcode wraps the stored key, so the disk holds a sealed slot object
		globals.setCoNET_Data(clone(plainRec))
		expect((await mod.setWalletVaultPasscode(PASS)).ok).toBe(true)
		await mod.persistInitRecord(clone(globals.CoNET_Data))
		const slotBefore = rawBrowser()?.profiles?.[0]?.privateKeyArmor
		expect(typeof slotBefore).toBe('object')
		// memory after a cold start: the sealed slot object itself (the read keeps it), mnemonic in clear
		globals.setCoNET_Data({ mnemonicPhrase: PHRASE_A, isReady: true, profiles: [{ keyID: A.keyID, privateKeyArmor: clone(slotBefore) }] })
		// the production hydrate step (init: setCoNET_Data(ensure(CoNET_Data))), then the write
		const hydrated = mod.ensureProfilePrivateKeyArmorFromMnemonic(globals.CoNET_Data)
		if (hydrated && hydrated !== globals.CoNET_Data) globals.setCoNET_Data(hydrated)
		await mod.persistInitRecord(clone(globals.CoNET_Data))
		expect(rawBrowser()?.profiles?.[0]?.privateKeyArmor).toEqual(slotBefore)
		expect(derived.derivedSigningArmorFor(A.keyID)).toBe(A.privateKeyArmor)
	})

	it('T-R1: a sealed slot that does not open under the unlocked session still loads; the stored bytes are unchanged', async () => {
		await mod.flushShellNativeSync()
		pouchDbs.clear()
		// the vault and the unlocked session first (the first passcode), then the stored record is replaced by one whose sealed slot is AAD-bound to account B
		globals.setCoNET_Data(clone({ mnemonicPhrase: PHRASE_A, isReady: true, profiles: [{ keyID: A.keyID, privateKeyArmor: A.privateKeyArmor }] }))
		expect((await mod.setWalletVaultPasscode(PASS)).ok).toBe(true)
		await mod.persistInitRecord(clone(globals.CoNET_Data))
		const salt = walletWrap.newSalt()
		const key = await walletWrap.passcodeWrapKey(PASS, salt)
		const wrongAad = await walletWrap.wrapField(key, A.privateKeyArmor, 'privateKeyArmor', B.keyID, salt)
		const foreignSlot = { ...wrongAad, eoa: A.keyID } // the record says A, the ciphertext is bound to B: does not open for A
		const db = [...pouchDbs.values()][0]!
		db.set('init', { _id: 'init', _rev: '2-p', title: encodeInitRaw({ mnemonicPhrase: PHRASE_A, isReady: true, profiles: [{ keyID: A.keyID, privateKeyArmor: foreignSlot }] }) })
		const before = rawBrowser()
		const data = await mod.checkStorage({ probe: true })
		expect(data).not.toBeNull()
		expect(data?.mnemonicPhrase).toBe(PHRASE_A)
		expect(rawBrowser()).toEqual(before)
		expect(derived.derivedSigningArmorFor(A.keyID)).toBe(A.privateKeyArmor)
	})

	// ---- 行为用例。每例一个随机助记词账户（唯一 keyID），缓存在 beforeEach 清空。
	const fresh = () => {
		const w = E0.Wallet.createRandom()
		return { phrase: String(w.mnemonic.phrase), keyID: String(w.address).toLowerCase(), privateKeyArmor: String(w.privateKey) }
	}

	it('F-B1 (①): lockChatAccess drops the derived armor; the same keyID then reads "" and the slot stays an object (red when the clear is removed)', async () => {
		const guard = require('./passcode/chatAccessGuard')
		const f = fresh()
		const w = await sealed(f)
		const profile = { keyID: f.keyID, privateKeyArmor: w }
		mod.ensureProfilePrivateKeyArmorFromMnemonic({ mnemonicPhrase: f.phrase, isReady: true, profiles: [profile] })
		expect(derived.getSigningPrivateKeyArmor(profile)).toBe(f.privateKeyArmor)
		guard.lockChatAccess()
		expect(derived.derivedSigningArmorFor(f.keyID)).toBe('')
		expect(derived.getSigningPrivateKeyArmor(profile)).toBe('')
		expect(profile.privateKeyArmor).toBe(w)
	})

	it('F-B3 (H1): a sealed profile reads as a string through the getter; cache missing gives "" without a throw (the existing no-key branch)', async () => {
		const f = fresh()
		const w = await sealed(f)
		const profile = { keyID: f.keyID, privateKeyArmor: w }
		expect(() => derived.getSigningPrivateKeyArmor(profile)).not.toThrow()
		expect(derived.getSigningPrivateKeyArmor(profile)).toBe('')
		mod.ensureProfilePrivateKeyArmorFromMnemonic({ mnemonicPhrase: f.phrase, isReady: true, profiles: [profile] })
		const got = derived.getSigningPrivateKeyArmor(profile)
		expect(typeof got).toBe('string')
		expect(got).toBe(f.privateKeyArmor)
	})

	it('F-B6 (H4): sendMerchantGiftRedeemChat never writes the key into the sealed profile slot (red when the write-back line is restored)', async () => {
		const chatMod = require('@/services/chat')
		const { sendMerchantGiftRedeemChat } = require('@/utils/sendMerchantGiftRedeemChat')
		const f = fresh()
		const w = await sealed(f)
		const profile = { keyID: f.keyID, privateKeyArmor: w, chats: [] as unknown[] }
		const spy = jest.spyOn(chatMod, 'initMessage').mockResolvedValue(null as never)
		try {
			const out = await sendMerchantGiftRedeemChat({
				profiles: [profile], setProfiles: () => undefined, allNodes: [{}], friend: { address: B.keyID },
				privateKeyArmor: f.privateKeyArmor, amount: 1, currency: 'USD', merchantTitle: 'm', claimUrl: 'https://beamio.ca/claim/x',
			})
			expect(out.ok).toBe(false)
			expect(typeof profile.privateKeyArmor).toBe('object')
			expect(profile.privateKeyArmor).toEqual(w)
		} finally {
			spy.mockRestore()
		}
	})

	it('F-B7 (M5): AuthorizationSign with a sealed profile signs with the derived key; with no cache it refuses no_key, never a TypeError', async () => {
		const f = fresh()
		const w = await sealed(f)
		const profile = { keyID: f.keyID, privateKeyArmor: w }
		globals.setCoNET_Data({ mnemonicPhrase: f.phrase, isReady: true, profiles: [profile] })
		mod.ensureProfilePrivateKeyArmorFromMnemonic(globals.CoNET_Data)
		const sig = await mod.AuthorizationSign(1n, B.keyID)
		expect(typeof sig).toBe('string')
		expect(sig.length).toBeGreaterThan(0)
		derived.clearDerivedSigningArmor()
		const err: any = await mod.AuthorizationSign(1n, B.keyID).then(() => null, (e: unknown) => e)
		expect(err).toBeInstanceOf(Error)
		expect(err instanceof TypeError).toBe(false)
		expect(err.code).toBe('no_key')
	})

	it('F-B8 (L2): chain: lock clears; while locked the next read does not derive; after unlock it derives again; the profile object stays equal to its initial JSON at every step', async () => {
		const guard = require('./passcode/chatAccessGuard')
		const f = fresh()
		const w = await sealed(f)
		const profile = { keyID: f.keyID, privateKeyArmor: w }
		const initial = JSON.stringify(profile)
		const data: Loose = { mnemonicPhrase: f.phrase, isReady: true, profiles: [profile] }
		mod.ensureProfilePrivateKeyArmorFromMnemonic(data)
		expect(derived.getSigningPrivateKeyArmor(profile)).toBe(f.privateKeyArmor)
		expect(JSON.stringify(profile)).toBe(initial)
		guard.lockChatAccess()
		expect(derived.getSigningPrivateKeyArmor(profile)).toBe('')
		expect(JSON.stringify(profile)).toBe(initial)
		// locked: the next read does not derive again (lock gate)
		mod.ensureProfilePrivateKeyArmorFromMnemonic(data)
		expect(derived.getSigningPrivateKeyArmor(profile)).toBe('')
		expect(JSON.stringify(profile)).toBe(initial)
		guard.unlockChatAccess()
		mod.ensureProfilePrivateKeyArmorFromMnemonic(data)
		expect(derived.getSigningPrivateKeyArmor(profile)).toBe(f.privateKeyArmor)
		expect(JSON.stringify(profile)).toBe(initial)
		expect(typeof profile.privateKeyArmor).toBe('object')
	})

	it('F-B9a (⑤): the settings change path (disable, then set) from an unlocked session (memory holds the opened string) leaves a fresh sealed slot, no stale copy', async () => {
		const f = fresh()
		await mod.flushShellNativeSync()
		pouchDbs.clear()
		globals.setCoNET_Data(clone({ mnemonicPhrase: f.phrase, isReady: true, profiles: [{ keyID: f.keyID, privateKeyArmor: f.privateKeyArmor }] }))
		expect((await mod.setWalletVaultPasscode(PASS)).ok).toBe(true)
		await mod.persistInitRecord(clone(globals.CoNET_Data))
		const slotBefore = rawBrowser()?.profiles?.[0]?.privateKeyArmor
		expect(typeof slotBefore).toBe('object')
		globals.setCoNET_Data({ mnemonicPhrase: f.phrase, isReady: true, profiles: [{ keyID: f.keyID, privateKeyArmor: f.privateKeyArmor }] })
		expect(await mod.disableWalletVaultPasscode(PASS)).toEqual({ ok: true })
		expect(rawBrowser()?.profiles?.[0]?.privateKeyArmor).toBe(f.privateKeyArmor)
		expect((await mod.setWalletVaultPasscode('703162')).ok).toBe(true)
		const slotAfter = rawBrowser()?.profiles?.[0]?.privateKeyArmor
		expect(typeof slotAfter).toBe('object')
		expect(slotAfter).not.toEqual(slotBefore)
		expect(await openSlot(slotAfter, '703162')).toBe(f.privateKeyArmor)
		await expect(openSlot(slotAfter, PASS)).rejects.toMatchObject({ name: 'VaultError', code: 'decrypt_failed' })
	})

	it('F-B9b (⑤): the same change path with a stale sealed object still in memory (not the normal unlocked state): the stored slot must not become the old copy', async () => {
		const f = fresh()
		await mod.flushShellNativeSync()
		pouchDbs.clear()
		globals.setCoNET_Data(clone({ mnemonicPhrase: f.phrase, isReady: true, profiles: [{ keyID: f.keyID, privateKeyArmor: f.privateKeyArmor }] }))
		expect((await mod.setWalletVaultPasscode(PASS)).ok).toBe(true)
		await mod.persistInitRecord(clone(globals.CoNET_Data))
		const slotBefore = rawBrowser()?.profiles?.[0]?.privateKeyArmor
		globals.setCoNET_Data({ mnemonicPhrase: f.phrase, isReady: true, profiles: [{ keyID: f.keyID, privateKeyArmor: clone(slotBefore) }] })
		// the production hydrate step (the storage read derives the armor for the same keyID) before the change screen runs
		const hydrated = mod.ensureProfilePrivateKeyArmorFromMnemonic(globals.CoNET_Data)
		if (hydrated && hydrated !== globals.CoNET_Data) globals.setCoNET_Data(hydrated)
		const dis = await mod.disableWalletVaultPasscode(PASS)
		expect(dis).toEqual({ ok: true })
		const set = await mod.setWalletVaultPasscode('703162')
		expect(set.ok).toBe(true)
		expect(rawBrowser()?.profiles?.[0]?.privateKeyArmor).not.toEqual(slotBefore)
		expect(typeof rawBrowser()?.profiles?.[0]?.privateKeyArmor).toBe('object')
		const slotNew = rawBrowser()?.profiles?.[0]?.privateKeyArmor
		expect(await openSlot(slotNew, '703162')).toBe(f.privateKeyArmor)
		await expect(openSlot(slotNew, PASS)).rejects.toMatchObject({ name: 'VaultError', code: 'decrypt_failed' })
	})

	it('F-B10 (⑤): an object slot in memory with no derived armor: the set refuses and the stored record stays as it is (fail closed)', async () => {
		const f = fresh()
		await mod.flushShellNativeSync()
		pouchDbs.clear()
		globals.setCoNET_Data(clone({ mnemonicPhrase: f.phrase, isReady: true, profiles: [{ keyID: f.keyID, privateKeyArmor: f.privateKeyArmor }] }))
		expect((await mod.setWalletVaultPasscode(PASS)).ok).toBe(true)
		await mod.persistInitRecord(clone(globals.CoNET_Data))
		const slotBefore = rawBrowser()?.profiles?.[0]?.privateKeyArmor
		const before = rawBrowser()
		derived.clearDerivedSigningArmor()
		globals.setCoNET_Data({ mnemonicPhrase: f.phrase, isReady: true, profiles: [{ keyID: f.keyID, privateKeyArmor: clone(slotBefore) }] })
		expect(await mod.setWalletVaultPasscode('703162')).toEqual({ ok: false, reason: 'error' })
		expect(rawBrowser()).toEqual(before)
	})

	it('C3 (evidence): after lockChatAccess, resolveSigningPrivateKeyArmor on the same object slot does not refill the derived armor from the mnemonic still in memory', async () => {
		const guard = require('./passcode/chatAccessGuard')
		const f = fresh()
		const w = await sealed(f)
		const profile = { keyID: f.keyID, privateKeyArmor: w }
		globals.setCoNET_Data({ mnemonicPhrase: f.phrase, isReady: true, profiles: [profile] })
		mod.ensureProfilePrivateKeyArmorFromMnemonic(globals.CoNET_Data)
		expect(derived.derivedSigningArmorFor(f.keyID)).toBe(f.privateKeyArmor)
		guard.lockChatAccess()
		expect(derived.derivedSigningArmorFor(f.keyID)).toBe('')
		expect(resolver.resolveSigningPrivateKeyArmor(profile)).toBe('')
		expect(derived.derivedSigningArmorFor(f.keyID)).toBe('')
	})

	it('lock gate (locked): ensure returns the object slot unchanged and derives nothing into memory', async () => {
		const guard = require('./passcode/chatAccessGuard')
		const f = fresh()
		const w = await sealed(f)
		const profile = { keyID: f.keyID, privateKeyArmor: w }
		const data: Loose = { mnemonicPhrase: f.phrase, isReady: true, profiles: [profile] }
		guard.lockChatAccess()
		try {
			expect(mod.ensureProfilePrivateKeyArmorFromMnemonic(data)).toBe(data)
			expect(derived.derivedSigningArmorFor(f.keyID)).toBe('')
			expect(derived.getSigningPrivateKeyArmor(profile)).toBe('')
			expect(profile.privateKeyArmor).toBe(w)
		} finally {
			guard.unlockChatAccess()
		}
	})

	it('lock gate (locked): a profile without a slot gets no plaintext armor from the mnemonic', () => {
		const guard = require('./passcode/chatAccessGuard')
		const f = fresh()
		const data: Loose = { mnemonicPhrase: f.phrase, isReady: true, profiles: [{ keyID: f.keyID }] }
		guard.lockChatAccess()
		try {
			const out = mod.ensureProfilePrivateKeyArmorFromMnemonic(data)
			expect(out).toBe(data)
			expect(out.profiles[0].privateKeyArmor).toBeUndefined()
		} finally {
			guard.unlockChatAccess()
		}
	})

	it('unlock: locked refuses the refill; the first derivation after unlockChatAccess succeeds', async () => {
		const guard = require('./passcode/chatAccessGuard')
		const f = fresh()
		const w = await sealed(f)
		const profile = { keyID: f.keyID, privateKeyArmor: w }
		const data: Loose = { mnemonicPhrase: f.phrase, isReady: true, profiles: [profile] }
		guard.lockChatAccess()
		mod.ensureProfilePrivateKeyArmorFromMnemonic(data)
		expect(derived.derivedSigningArmorFor(f.keyID)).toBe('')
		guard.unlockChatAccess()
		expect(mod.ensureProfilePrivateKeyArmorFromMnemonic(data)).toBe(data)
		expect(derived.getSigningPrivateKeyArmor(profile)).toBe(f.privateKeyArmor)
	})

	it('entry ephemeralCouponClaimWallet.ts:26: locked returns the reused wallet with no derived armor; unlocked returns it with the derived armor', async () => {
		const guard = require('./passcode/chatAccessGuard')
		const { ensureEphemeralWalletForCouponClaim } = require('@/utils/ephemeralCouponClaimWallet')
		const g = globalThis as Loose
		const f = fresh()
		const w = await sealed(f)
		const stored: Loose = {
			mnemonicPhrase: f.phrase,
			isReady: true,
			beamio: { accountName: 'synthetic' },
			profiles: [{ keyID: f.keyID, privateKeyArmor: w }],
		}
		const savedHref = g.window.location.href
		g.window.location.href = `https://beamio.ca/?beamiocard=${f.keyID}&couponId=synthetic-1&claim=open`
		const spy = jest.spyOn(mod, 'checkStorage').mockResolvedValue(stored)
		try {
			guard.lockChatAccess()
			const locked: Loose = await ensureEphemeralWalletForCouponClaim()
			expect(locked).not.toBeNull()
			expect(derived.getSigningPrivateKeyArmor(locked.profiles[0])).toBe('')
			guard.unlockChatAccess()
			const open: Loose = await ensureEphemeralWalletForCouponClaim()
			expect(derived.getSigningPrivateKeyArmor(open.profiles[0])).toBe(f.privateKeyArmor)
		} finally {
			spy.mockRestore()
			guard.unlockChatAccess()
			g.window.location.href = savedHref
		}
	})

	it('T-W3: changeWalletVaultPasscode reads the stored original; the derived armor is never written into the slot', async () => {
		const PASS2 = '703162'
		await mod.flushShellNativeSync()
		pouchDbs.clear()
		globals.setCoNET_Data(clone({ mnemonicPhrase: PHRASE_A, isReady: true, profiles: [{ keyID: A.keyID, privateKeyArmor: A.privateKeyArmor }] }))
		expect((await mod.setWalletVaultPasscode(PASS)).ok).toBe(true)
		await mod.persistInitRecord(clone(globals.CoNET_Data))
		// the stored record holds a sealed slot that does NOT open under the session (AAD bound to B): the realistic in-memory object
		const salt = walletWrap.newSalt()
		const key = await walletWrap.passcodeWrapKey(PASS, salt)
		const wrongAad = await walletWrap.wrapField(key, A.privateKeyArmor, 'privateKeyArmor', B.keyID, salt)
		const foreignSlot = { ...wrongAad, eoa: A.keyID }
		const db = [...pouchDbs.values()][0]!
		db.set('init', { _id: 'init', _rev: '2-p', title: encodeInitRaw({ mnemonicPhrase: PHRASE_A, isReady: true, profiles: [{ keyID: A.keyID, privateKeyArmor: foreignSlot }] }) })
		const slotBefore = rawBrowser()?.profiles?.[0]?.privateKeyArmor
		expect(typeof slotBefore).toBe('object')
		globals.setCoNET_Data({ mnemonicPhrase: PHRASE_A, isReady: true, profiles: [{ keyID: A.keyID, privateKeyArmor: clone(slotBefore) }] })
		const hydrated = mod.ensureProfilePrivateKeyArmorFromMnemonic(globals.CoNET_Data)
		if (hydrated && hydrated !== globals.CoNET_Data) globals.setCoNET_Data(hydrated)
		const res = await mod.changeWalletVaultPasscode(PASS, PASS2)
		expect(res.ok).toBe(true)
		await mod.persistInitRecord(clone(globals.CoNET_Data))
		expect(rawBrowser()?.profiles?.[0]?.privateKeyArmor).toEqual(slotBefore)
		expect(derived.derivedSigningArmorFor(A.keyID)).toBe(A.privateKeyArmor)
	})
})
