/** @jest-environment node */
/**
 * Browser create (0.53.48.1): the local save after newUser runs inside the restore write window, because the page write gate is closed until the
 * create flow is complete. Before this, the save was discarded, the re-read was empty and a registered account was reported as not created.
 * A save that still fails after newUser does not hide the recovery code. SYNTHETIC values only; IndexedDB is the test seam (deps.persist).
 */
const nodeUtil = require('util')
Object.assign(globalThis, { TextEncoder: nodeUtil.TextEncoder, TextDecoder: nodeUtil.TextDecoder })
if (!(globalThis as { crypto?: { subtle?: unknown } }).crypto?.subtle) Object.defineProperty(globalThis, 'crypto', { value: require('crypto').webcrypto, configurable: true })
const { createRecover, chainIdentityRead, consultPageWriteGate, setPageWritePermit } = require('./beamio') as typeof import('./beamio')
const globals = require('../utils/globals') as typeof import('../utils/globals')
jest.mock('./argon2WorkerBridge', () => ({ argon2idAsync: async (_p: Uint8Array, _s: Uint8Array, o: { dkLen: number }) => new Uint8Array(o.dkLen), warmArgon2Worker: () => undefined }))
jest.mock('./chatMediaWorkerBridge', () => new Proxy({}, { get: () => () => undefined }))
jest.mock('./chatWorkerBridge', () => new Proxy({}, { get: () => () => undefined }))
jest.mock('../workers/beamioTag/client', () => new Proxy({}, { get: () => () => undefined }))
jest.mock('../workers/appDaemon/client', () => new Proxy({}, { get: () => () => undefined }))

const SYN_KEY = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80'
const SYN_EOA = '0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266'
const emptyStore = async () => ({ status: 'empty' }) as never
const newWallet = async () => ({ mnemonicPhrase: 'test test test test test test test test test test test junk', profiles: [{ keyID: SYN_EOA, privateKeyArmor: SYN_KEY }] }) as never

describe('createRecover: the local save after newUser', () => {
	let posts: string[] = []
	beforeEach(() => {
		posts = []
		setPageWritePermit(null) // the gate is closed at the start of a create, as in AppEntryGate
		chainIdentityRead.read = async () => ({ status: 'no_account' })
		;(globalThis as { fetch?: unknown }).fetch = jest.fn(async (url: unknown) => {
			if (String(url).includes('/api/addUser')) posts.push(String(url))
			return { ok: true, status: 200, json: async () => ({ ok: true }) }
		})
	})
	afterEach(() => setPageWritePermit(null))

	it('the save runs while the write window is open (a closed gate would discard it), and the window is closed again after it', async () => {
		let gateOpenDuringSave: boolean | null = null
		const persist = jest.fn(async () => {
			gateOpenDuringSave = consultPageWriteGate('during_persist')
			return {} as never
		})
		const out = await createRecover('synthtag', '123456', { deps: { checkStatus: emptyStore, createWallet: newWallet, persist: persist as never } })
		expect(posts).toHaveLength(1)
		expect(persist).toHaveBeenCalledTimes(1)
		expect(persist).toHaveBeenCalledWith('synthtag')
		expect(gateOpenDuringSave).toBe(true)
		expect(consultPageWriteGate('after_persist')).toBe(false)
		if (!out) throw new Error('createRecover returned null')
		expect(out).toMatchObject({ pin: '123456' })
		expect((out as { persistFailed?: boolean }).persistFailed).toBeUndefined()
		expect(typeof out.recoverCode).toBe('string')
	})

	it('a save that fails after newUser does not fail the create: the recovery code is returned with persistFailed, and the window is closed', async () => {
		const persist = jest.fn(async () => {
			throw new Error('[persistAndVerifyLocalWallet] re-read failed: empty')
		})
		const out = await createRecover('synthtag', '123456', { deps: { checkStatus: emptyStore, createWallet: newWallet, persist: persist as never } })
		expect(posts).toHaveLength(1) // the account is registered
		if (!out) throw new Error('createRecover returned null')
		expect(out).toMatchObject({ persistFailed: true, pin: '123456' })
		expect(typeof out.recoverCode).toBe('string')
		expect(out.recoverCode.length).toBeGreaterThan(10)
		expect(out.temp.profiles?.length).toBe(1)
		expect(consultPageWriteGate('after_failed_persist')).toBe(false)
	})

	it('order: after a failed save the account is registered; a second createRecover on the same wallet is refused with already_registered and does not call newUser again', async () => {
		const failing = jest.fn(async () => {
			throw new Error('[persistAndVerifyLocalWallet] re-read failed: empty')
		})
		const first = await createRecover('synthtag', '123456', { deps: { checkStatus: emptyStore, createWallet: newWallet, persist: failing as never } })
		if (!first) throw new Error('createRecover returned null')
		expect((first as { persistFailed?: boolean }).persistFailed).toBe(true)
		expect(posts).toHaveLength(1)
		// the chain now holds the account; the same wallet comes back from the local store (the later onboarding save)
		chainIdentityRead.read = async () => ({ status: 'ok', info: { exists: true } as never })
		const loaded = (async () => ({ status: 'loaded', data: first.temp }) as never)
		const persist = jest.fn()
		await expect(createRecover('synthtag', '123456', { deps: { checkStatus: loaded, createWallet: newWallet, persist: persist as never } })).rejects.toMatchObject({ step: 'existing_wallet_registered' })
		expect(posts).toHaveLength(1) // newUser (addUser) was not called again
		expect(persist).not.toHaveBeenCalled()
	})

	it('a refusal before newUser still throws and sends nothing (the registration check is unchanged)', async () => {
		chainIdentityRead.read = async () => ({ status: 'ok', info: { exists: true } as never })
		const persist = jest.fn()
		await expect(createRecover('synthtag', '123456', { deps: { checkStatus: emptyStore, createWallet: newWallet, persist: persist as never } })).rejects.toMatchObject({ step: 'already_registered' })
		expect(posts).toEqual([])
		expect(persist).not.toHaveBeenCalled()
	})

	it('a confirmed registered mnemonic wallet cannot be displaced through the old explicit choice', async () => {
		const existing = { mnemonicPhrase: 'test test test test test test test test test test test junk', profiles: [{ keyID: SYN_EOA, privateKeyArmor: SYN_KEY }] }
		const loaded = async () => ({ status: 'loaded', data: existing }) as never
		const fresh = jest.fn(async () => ({ mnemonicPhrase: 'test test test test test test test test test test test junk', profiles: [{ keyID: '0x2222222222222222222222222222222222222222', privateKeyArmor: '0x' + '22'.repeat(32) }] }) as never)
		const persist = jest.fn(async () => ({} as never))
		chainIdentityRead.read = async (eoa: string) => eoa.toLowerCase() === SYN_EOA
			? ({ status: 'ok', info: { exists: true } as never })
			: ({ status: 'no_account' })
		await expect(createRecover('synthtag', '123456', { deps: { checkStatus: loaded, createWallet: fresh as never, persist: persist as never } })).rejects.toMatchObject({ step: 'existing_wallet_registered' })
		expect(fresh).not.toHaveBeenCalled()
		await expect(createRecover('synthtag', '123456', { createNewAlongside: true, deps: { checkStatus: loaded, createWallet: fresh as never, persist: persist as never } })).rejects.toMatchObject({ step: 'local_wallet_unconfirmed' })
		expect(fresh).not.toHaveBeenCalled()
		expect(persist).not.toHaveBeenCalled()
		expect(posts).toHaveLength(0)
	})

	it('the explicit choice does not turn an unavailable store into an empty store', async () => {
		const fresh = jest.fn(async () => ({ mnemonicPhrase: 'test test test test test test test test test test test junk', profiles: [{ keyID: '0x2222222222222222222222222222222222222222', privateKeyArmor: '0x' + '22'.repeat(32) }] }) as never)
		await expect(createRecover('synthtag', '123456', { createNewAlongside: true, deps: { checkStatus: async () => ({ status: 'unavailable', reason: 'indexeddb' }) as never, createWallet: fresh as never } })).rejects.toMatchObject({ step: 'local_wallet_unconfirmed' })
		expect(fresh).not.toHaveBeenCalled()
		expect(posts).toEqual([])
	})

	it('a registered private-key-only wallet is kept while onboarding creates a different wallet without an extra choice', async () => {
		const old = { profiles: [{ keyID: '0x1111111111111111111111111111111111111111', privateKeyArmor: SYN_KEY }], beamio: { accountName: 'old-synthetic' } }
		const loaded = async () => ({ status: 'loaded', data: old }) as never
		const fresh = jest.fn(async () => ({ mnemonicPhrase: 'test test test test test test test test test test test junk', profiles: [{ keyID: '0x2222222222222222222222222222222222222222', privateKeyArmor: '0x' + '22'.repeat(32) }] }) as never)
		const persist = jest.fn(async () => ({} as never))
		chainIdentityRead.read = async (address: string) => address.toLowerCase() === SYN_EOA
			? ({ status: 'ok', info: { exists: true } as never })
			: ({ status: 'no_account' })
		await createRecover('new-synthetic', '123456', { deps: { checkStatus: loaded, createWallet: fresh as never, persist: persist as never } })
		expect(fresh).toHaveBeenCalledWith('', true)
		expect(persist).toHaveBeenCalledTimes(1)
		expect(old.profiles[0].privateKeyArmor).toBe(SYN_KEY)
		expect(posts).toHaveLength(1)
	})

	it('automatic separate creation restores the prior in-memory wallet when registration cannot be confirmed', async () => {
		const old = { profiles: [{ keyID: '0x1111111111111111111111111111111111111111', privateKeyArmor: SYN_KEY }], beamio: { accountName: 'old-synthetic' } }
		const fresh = { mnemonicPhrase: 'test test test test test test test test test test test junk', profiles: [{ keyID: SYN_EOA, privateKeyArmor: SYN_KEY }] }
		globals.setCoNET_Data(old as never)
		chainIdentityRead.read = async () => { throw new Error('synthetic_registry_failure') }
		try {
			await expect(createRecover('new-synthetic', '123456', { deps: {
				checkStatus: async () => ({ status: 'loaded', data: old }) as never,
				createWallet: async () => { globals.setCoNET_Data(fresh as never); return fresh as never },
			} })).rejects.toMatchObject({ step: 'registration_unknown' })
			expect(globals.CoNET_Data).toBe(old)
			expect(posts).toHaveLength(0)
		} finally {
			globals.setCoNET_Data(null)
		}
	})
})

export {}
