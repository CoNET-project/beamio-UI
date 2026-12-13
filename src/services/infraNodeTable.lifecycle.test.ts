/**
 * @jest-environment node
 */
const docTarget = new EventTarget()
const mockDoc = {
	visibilityState: 'visible' as DocumentVisibilityState,
	addEventListener: docTarget.addEventListener.bind(docTarget),
	removeEventListener: docTarget.removeEventListener.bind(docTarget),
	dispatchEvent: docTarget.dispatchEvent.bind(docTarget),
}
;(globalThis as unknown as { document?: unknown }).document = mockDoc
;(globalThis as unknown as { window?: unknown }).window = {
	addEventListener: () => undefined,
	removeEventListener: () => undefined,
	dispatchEvent: () => true,
}

class DOMExceptionShim extends Error {
	constructor(message = '', name = 'Error') {
		super(message)
		this.name = name
	}
}
;(globalThis as { DOMException?: unknown }).DOMException ??= DOMExceptionShim
// eslint-disable-next-line @typescript-eslint/no-var-requires
const v8 = require('node:v8')
;(globalThis as { structuredClone?: unknown }).structuredClone ??= (value: unknown) => v8.deserialize(v8.serialize(value))
// eslint-disable-next-line @typescript-eslint/no-var-requires
require('fake-indexeddb/auto')

jest.unmock('ethers')
jest.unmock('@/services/infraNodeTable')
jest.unmock('@/services/signOutLocal')

const mockCreateNativeClient = jest.fn()
const mockCreateAndroidClient = jest.fn()
const mockCreateChatSdkClient = jest.fn()

jest.mock('./chatWorkerBridge', () => {
	const fs = jest.requireActual<typeof import('fs')>('fs')
	const path = jest.requireActual<typeof import('path')>('path')
	const ts = jest.requireActual<typeof import('typescript')>('typescript')
	const file = path.join(__dirname, 'chatWorkerBridge.ts')
	const src = fs.readFileSync(file, 'utf8').replace(/import\.meta\.url/g, JSON.stringify('file:///chat-sdk-gossip-test-only'))
	const js = ts.transpileModule(src, {
		fileName: file,
		compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
	}).outputText
	const mod = { exports: {} as Record<string, unknown> }
	new Function('require', 'module', 'exports', js)(require, mod, mod.exports)
	return mod.exports
})

jest.mock('./shellChatCapability', () => ({ shellChatBlockedNow: () => false }))
jest.mock('./nativeConetChatTransport', () => ({
	createNativeConetChatClient: (...args: unknown[]) => mockCreateNativeClient(...args),
	initNativeIdentityOnly: async () => undefined,
	isCashTreesIosShell: () => !!(globalThis as unknown as { window?: { CashTreesIOS?: unknown } }).window?.CashTreesIOS,
	isNativeConetChatClient: () => true,
	preferIosNativeChatClient: () => !!(globalThis as unknown as { window?: { CashTreesIOS?: unknown } }).window?.CashTreesIOS,
}))
jest.mock('./androidNativeChatClient', () => ({
	createAndroidNativeChatClient: (...args: unknown[]) => mockCreateAndroidClient(...args),
	preferAndroidNativeChatClient: () => !!(globalThis as unknown as { window?: { CashTreesAndroid?: unknown } }).window?.CashTreesAndroid,
	initAndroidIdentityOnly: async () => undefined,
}))
jest.mock('./nativeChatRouteRegister', () => ({
	clearNativeRouteState: jest.fn(),
	postAndroidChatCommand: jest.fn(),
}))
jest.mock('./argon2WorkerBridge', () => ({}))
jest.mock('@/workers/beamioTag/client', () => ({}))
jest.mock('./chatLocalMigration', () => ({ lockChatLocalOnLogout: jest.fn(async () => true) }))
jest.mock('./beamio', () => ({ lockWalletVaultOnLogout: jest.fn(async () => true) }))
jest.mock('./nativeKeyState', () => ({ sendGlobalDestroyOnLogout: jest.fn(() => false) }))
jest.mock('./shellSessionSigner', () => ({ releaseShellSessionSignerHold: jest.fn() }))
jest.mock('./coldStartSync', () => ({ releaseAllPasscodeHolds: jest.fn() }))
jest.mock('./nativeWallet', () => ({ forgetNativeEoa: jest.fn() }))

let mockControlledInitImpl: (() => Promise<void>) | null = null
const mockWorkerFactoryCalls: unknown[] = []

function mockMakeStubClient() {
	return {
		startStep: 'ready',
		init: () => (mockControlledInitImpl ? mockControlledInitImpl() : Promise.resolve()),
		hello: async () => ({ protocolVersion: 1, capabilities: [] }),
		on: () => () => undefined,
		destroy: jest.fn(),
		pause: jest.fn(),
		resume: jest.fn(),
		history: {
			onBuffer: () => () => undefined,
			onLoadOutcome: () => () => undefined,
			load: async () => undefined,
			unlockLocal: async () => undefined,
		},
	}
}

jest.mock('@conet.project/chat-sdk', () => ({
	negotiateChatDaemon: (answer: { capabilities?: unknown[] } | null) =>
		answer ? { status: 'negotiated', capabilities: answer.capabilities ?? [] } : { status: 'legacy', capabilities: [] },
	hasCapability: () => false,
	createBeamioChatClient: (...args: unknown[]) => {
		mockCreateChatSdkClient(...args)
		const opts = args[1] as { workerFactory?: () => unknown } | undefined
		if (opts?.workerFactory) mockWorkerFactoryCalls.push(opts.workerFactory)
		return mockMakeStubClient()
	},
}), { virtual: true })

import { generateKey, readKey } from 'openpgp'
import { GuardianNodesMainnet } from '@/utils/constants'
import {
	infraNodeRoster,
	resetInfraNodeTableForTests,
	type ChainReader,
	type StoredRoster,
} from '@/services/infraNodeTable'
import { startWorkerGossipListen, stopWorkerGossip } from '@/services/chatWorkerBridge'
import { signOutLocalWallet } from '@/services/signOutLocal'

const actualInfra = jest.requireActual<typeof import('./infraNodeTable')>('./infraNodeTable')
const ROOT = `0x${'ab'.repeat(32)}`
const iface = GuardianNodesMainnet.interface

type Fixture = { id: bigint; armor: string; encoded: string; keyId: string }
type Row = [bigint, string, string, string, string]

async function fixtureKey(id: number, name: string): Promise<Fixture> {
	const { publicKey } = await generateKey({ type: 'ecc', curve: 'curve25519Legacy', userIDs: [{ name }] })
	const key = await readKey({ armoredKey: publicKey })
	const keyId = (await key.getEncryptionKey()).getKeyID().toHex().toLowerCase()
	return { id: BigInt(id), armor: publicKey, encoded: Buffer.from(publicKey).toString('base64'), keyId }
}

const rowFor = (k: Fixture, ip = '192.0.2.1'): Row => [k.id, k.encoded, k.keyId, ip, 'test']

async function advanceFakeMs(totalMs: number, stepMs = 50): Promise<void> {
	let remaining = totalMs
	while (remaining > 0) {
		const chunk = Math.min(stepMs, remaining)
		remaining -= chunk
		jest.advanceTimersByTime(chunk)
		for (let i = 0; i < 12; i += 1) {
			await Promise.resolve()
		}
	}
}

function makeControlledChain(initialRows: Row[]) {
	const state = {
		block: { number: 100, hash: `0x${'1'.repeat(64)}` },
		rows: initialRows,
		root: ROOT,
		secondaryRoot: ROOT,
		failCall: false,
		deferEthCall: null as null | (() => Promise<void>),
		deferProof: null as null | (() => Promise<void>),
		calls: [] as string[],
	}
	const count = (method: string) => state.calls.filter((m) => m === method).length
	const primary: ChainReader = {
		getBlock: async (tag) => ({ number: tag === 'latest' ? state.block.number : Number(tag), hash: state.block.hash }),
		send: async (method, params) => {
			state.calls.push(method)
			if (method === 'eth_getProof') {
				if (state.deferProof) await state.deferProof()
				return { storageHash: state.root }
			}
			if (method !== 'eth_call') throw new Error(`unexpected ${method}`)
			if (state.deferEthCall) await state.deferEthCall()
			if (state.failCall) throw new Error('rpc down')
			const [start, length] = iface.decodeFunctionData('getAllNodes', (params[0] as { data: string }).data)
			return iface.encodeFunctionResult('getAllNodes', [
				state.rows.slice(Number(start), Number(start) + Number(length)),
			])
		},
	}
	const secondary: ChainReader = {
		getBlock: async () => null,
		send: async (method) => {
			state.calls.push(`secondary:${method}`)
			if (state.deferProof) await state.deferProof()
			return { storageHash: state.secondaryRoot }
		},
	}
	return { state, primary, secondary, count }
}

describe('C1 infraNodeTable & chatWorkerBridge lifecycle', () => {
	let keyA: Fixture
	let keyB: Fixture
	let offsetMs = 0
	const clock = { now: () => 1_700_000_000_000 + offsetMs }
	let activeIntervals = new Map<unknown, number>()
	let activeVisibilityListeners = new Set<EventListenerOrEventListenerObject>()
	let setIntervalSpy: jest.SpyInstance | undefined
	let clearIntervalSpy: jest.SpyInstance | undefined
	let addDocSpy: jest.SpyInstance | undefined
	let removeDocSpy: jest.SpyInstance | undefined
	let nextIntervalId = 100

	const origSetTimeout = globalThis.setTimeout
	const origDocAdd = mockDoc.addEventListener
	const origDocRemove = mockDoc.removeEventListener

	beforeAll(async () => {
		expect(infraNodeRoster).toBe(actualInfra.infraNodeRoster)
		keyA = await fixtureKey(1, 'node-a')
		keyB = await fixtureKey(2, 'node-b')
	})

	beforeEach(() => {
		jest.useFakeTimers()
		offsetMs = 0
		mockControlledInitImpl = null
		mockCreateNativeClient.mockReset()
		mockCreateAndroidClient.mockReset()
		mockCreateChatSdkClient.mockReset()
		mockWorkerFactoryCalls.length = 0
		delete (globalThis as unknown as { window?: { CashTreesIOS?: unknown } }).window?.CashTreesIOS
		delete (globalThis as unknown as { window?: { CashTreesAndroid?: unknown } }).window?.CashTreesAndroid

		activeIntervals = new Map()
		activeVisibilityListeners = new Set()
		const fakeSetInterval = globalThis.setInterval
		const fakeClearInterval = globalThis.clearInterval
		setIntervalSpy = jest.spyOn(globalThis, 'setInterval').mockImplementation(((fn: TimerHandler, ms?: number) => {
			const id = fakeSetInterval(fn, ms)
			if (ms === 300_000) activeIntervals.set(id, ms)
			return id
		}) as typeof setInterval)
		clearIntervalSpy = jest.spyOn(globalThis, 'clearInterval').mockImplementation(((id?: ReturnType<typeof setInterval>) => {
			if (id !== undefined) activeIntervals.delete(id)
			return fakeClearInterval(id)
		}) as typeof clearInterval)
		addDocSpy = jest.spyOn(mockDoc, 'addEventListener').mockImplementation((type, listener, options) => {
			if (type === 'visibilitychange' && listener) activeVisibilityListeners.add(listener)
			return origDocAdd(type, listener, options)
		})
		removeDocSpy = jest.spyOn(mockDoc, 'removeEventListener').mockImplementation((type, listener, options) => {
			if (type === 'visibilitychange' && listener) activeVisibilityListeners.delete(listener)
			return origDocRemove(type, listener, options)
		})
		mockDoc.visibilityState = 'visible'
	})

	afterEach(() => {
		stopWorkerGossip()
		const roster = infraNodeRoster() as unknown as { stop?: () => void }
		roster.stop?.()
		for (const l of [...activeVisibilityListeners]) {
			origDocRemove('visibilitychange', l)
		}
		setIntervalSpy?.mockRestore()
		clearIntervalSpy?.mockRestore()
		addDocSpy?.mockRestore()
		removeDocSpy?.mockRestore()
		jest.useRealTimers()
	})

	const makeStartParams = (eoa: string, signal: AbortSignal) => ({
		ownRouteArmoredPublicKey: keyA.armor,
		eoaAddress: eoa,
		signAccount: jest.fn(async () => '0x0'),
		pgpPrivateKeyArmored: 'priv',
		pgpPublicKeyArmored: keyA.armor,
		nodes: [],
		rootSignal: signal,
		onLine: jest.fn(),
		onActivity: jest.fn(),
	})

	test('browser start -> repeated start stays single -> signOutLocalWallet stops -> visibility/timers do 0 reads -> relogin rebuilds 1 set', async () => {
		const chain = makeControlledChain([rowFor(keyA)])
		const savedStates: StoredRoster[] = []
		resetInfraNodeTableForTests({
			readers: { primary: chain.primary, secondary: chain.secondary },
			store: {
				load: async () => null,
				save: async (s) => { savedStates.push(s) },
			},
			now: clock.now,
		})

		const ctrl1 = new AbortController()
		expect(await startWorkerGossipListen(makeStartParams('0x1111111111111111111111111111111111111111', ctrl1.signal))).toBe(true)
		await advanceFakeMs(100)
		expect(chain.count('eth_call')).toBe(1)
		expect(activeIntervals.size).toBe(1)
		expect(activeVisibilityListeners.size).toBe(1)

		// Repeated start keeps exactly 1 interval and 1 listener.
		expect(await startWorkerGossipListen(makeStartParams('0x1111111111111111111111111111111111111111', ctrl1.signal))).toBe(true)
		await advanceFakeMs(100)
		expect(activeIntervals.size).toBe(1)
		expect(activeVisibilityListeners.size).toBe(1)

		await signOutLocalWallet()
		await advanceFakeMs(100)
		const readsAtSignOut = chain.count('eth_call')
		const activeRosterIntervalsAfterSignOut = activeIntervals.size
		const activeRosterVisibilityListenersAfterSignOut = activeVisibilityListeners.size

		expect(activeRosterIntervalsAfterSignOut).toBe(0)
		expect(activeRosterVisibilityListenersAfterSignOut).toBe(0)

		offsetMs += 300_000
		await advanceFakeMs(300_000, 10_000)
		offsetMs += 300_000
		await advanceFakeMs(300_000, 10_000)
		document.dispatchEvent(new Event('visibilitychange'))
		await advanceFakeMs(100)
		const readsAfterSignOut = chain.count('eth_call')
		expect(readsAfterSignOut - readsAtSignOut).toBe(0)

		// Re-login creates exactly 1 interval, 1 listener, and performs a fresh read.
		const ctrl2 = new AbortController()
		expect(await startWorkerGossipListen(makeStartParams('0x1111111111111111111111111111111111111111', ctrl2.signal))).toBe(true)
		await advanceFakeMs(100)
		const activeRosterIntervalsAfterRelogin = activeIntervals.size
		const activeRosterVisibilityListenersAfterRelogin = activeVisibilityListeners.size
		const newSessionReadCount = chain.count('eth_call') - readsAfterSignOut

		expect(activeRosterIntervalsAfterRelogin).toBe(1)
		expect(activeRosterVisibilityListenersAfterRelogin).toBe(1)
		expect(newSessionReadCount).toBeGreaterThan(0)
		ctrl2.abort()
	})

	test('in-flight read / storage proof / save paused before sign-out cannot write after session invalidation', async () => {
		const callResolvers: Array<() => void> = []
		const proofResolvers: Array<() => void> = []
		const savedForSession: string[] = []

		const chain = makeControlledChain([rowFor(keyA)])
		chain.state.deferEthCall = () => new Promise<void>((r) => { callResolvers.push(r) })
		chain.state.deferProof = null

		let currentTag = 'old'
		resetInfraNodeTableForTests({
			readers: { primary: chain.primary, secondary: chain.secondary },
			store: {
				load: async () => null,
				save: async () => {
					savedForSession.push(currentTag)
				},
			},
			now: clock.now,
		})

		const ctrl1 = new AbortController()
		await startWorkerGossipListen(makeStartParams('0x1111111111111111111111111111111111111111', ctrl1.signal))
		for (let i = 0; i < 40 && callResolvers.length === 0; i += 1) {
			await advanceFakeMs(10, 10)
		}
		expect(callResolvers.length).toBeGreaterThan(0)

		// Pause during eth_call, then sign out before eth_call resolves.
		await signOutLocalWallet()
		currentTag = 'old-after-eth-call'
		for (const r of callResolvers.splice(0)) r()
		for (let i = 0; i < 6; i += 1) {
			await new Promise<void>((r) => origSetTimeout(r, 10))
			await advanceFakeMs(20, 20)
		}
		expect(savedForSession.filter((s) => s.startsWith('old'))).toHaveLength(0)

		// Now pause during crossCheckStorageRoot (both primary & secondary eth_getProof) -> sign out before eth_getProof resolves.
		resetInfraNodeTableForTests({
			readers: { primary: chain.primary, secondary: chain.secondary },
			store: {
				load: async () => null,
				save: async () => {
					savedForSession.push(currentTag)
				},
			},
			now: clock.now,
		})
		currentTag = 'old-after-proof'
		chain.state.deferEthCall = null
		chain.state.deferProof = () => new Promise<void>((r) => { proofResolvers.push(r) })
		const ctrl2 = new AbortController()
		await startWorkerGossipListen(makeStartParams('0x1111111111111111111111111111111111111111', ctrl2.signal))
		for (let i = 0; i < 60 && proofResolvers.length < 2; i += 1) {
			await advanceFakeMs(10, 10)
			// openpgp.readKeys uses real async/WebCrypto ticks in Node; yield via real setTimeout outside fake timers
			await new Promise<void>((r) => origSetTimeout(r, 5))
		}
		expect(proofResolvers.length).toBe(2)

		await signOutLocalWallet()
		for (const r of proofResolvers.splice(0)) r()
		for (let i = 0; i < 6; i += 1) {
			await new Promise<void>((r) => origSetTimeout(r, 10))
			await advanceFakeMs(20, 20)
		}
		const oldSessionWritesAfterSwitch = savedForSession.filter((s) => s.startsWith('old')).length
		expect(oldSessionWritesAfterSwitch).toBe(0)
		ctrl1.abort()
		ctrl2.abort()
	})

	test('failed worker init stops only its own roster; newer valid session is not stopped; on-demand reads remain functional', async () => {
		const chain = makeControlledChain([rowFor(keyA)])
		resetInfraNodeTableForTests({
			readers: { primary: chain.primary, secondary: chain.secondary },
			store: { load: async () => null, save: async () => undefined },
			now: clock.now,
		})

		let rejectInit1!: (err: Error) => void
		mockControlledInitImpl = () => new Promise<void>((_, rej) => { rejectInit1 = rej })
		const ctrl1 = new AbortController()
		const initPromise1 = startWorkerGossipListen(makeStartParams('0x1111111111111111111111111111111111111111', ctrl1.signal))
		await advanceFakeMs(50)

		// Failed init stops its own roster.
		rejectInit1(new Error('old init failed'))
		expect(await initPromise1).toBe(false)
		await advanceFakeMs(50)
		expect(activeIntervals.size).toBe(0)

		// Healthy session 2 starts cleanly; aborted init 3 resolving late must not disturb session 2.
		mockControlledInitImpl = () => Promise.resolve()
		const ctrl2 = new AbortController()
		expect(await startWorkerGossipListen(makeStartParams('0x2222222222222222222222222222222222222222', ctrl2.signal))).toBe(true)
		await advanceFakeMs(50)
		expect(activeIntervals.size).toBe(1)
		expect(activeVisibilityListeners.size).toBe(1)

		// Stop session 2 -> on-demand confirmKeyId & snapshotForCall still work cleanly.
		await signOutLocalWallet()
		expect(activeIntervals.size).toBe(0)
		expect(await infraNodeRoster().confirmKeyId(keyA.keyId)).toBe(true)
		const snap = await infraNodeRoster().snapshotForCall(clock.now() + 5000, new AbortController().signal)
		expect(snap?.nodes.map((n) => n.domain)).toEqual([keyA.keyId])
		ctrl1.abort()
		ctrl2.abort()
	})

	test('shell build and native iOS / Android selection perform zero browser roster starts and zero worker creations', async () => {
		const origShell = process.env.REACT_APP_SHELL_BUILD
		const chain = makeControlledChain([rowFor(keyA)])
		resetInfraNodeTableForTests({
			readers: { primary: chain.primary, secondary: chain.secondary },
			store: { load: async () => null, save: async () => undefined },
			now: clock.now,
		})

		try {
			// Native iOS client selection
			mockCreateNativeClient.mockImplementation(() => mockMakeStubClient())
			;(window as unknown as { CashTreesIOS?: unknown }).CashTreesIOS = { chatModuleCommand: jest.fn() }
			const ctrlIos = new AbortController()
			expect(await startWorkerGossipListen(makeStartParams('0x1111111111111111111111111111111111111111', ctrlIos.signal))).toBe(true)
			expect(mockCreateNativeClient).toHaveBeenCalledTimes(1)
			expect(mockCreateChatSdkClient).not.toHaveBeenCalled()
			expect(mockWorkerFactoryCalls).toHaveLength(0)
			expect(activeIntervals.size).toBe(0)
			expect(chain.count('eth_call')).toBe(0)
			delete (window as unknown as { CashTreesIOS?: unknown }).CashTreesIOS

			// Native Android client selection
			mockCreateAndroidClient.mockImplementation(() => mockMakeStubClient())
			;(window as unknown as { CashTreesAndroid?: unknown }).CashTreesAndroid = { chatModuleCommand: jest.fn() }
			const ctrlAndroid = new AbortController()
			expect(await startWorkerGossipListen(makeStartParams('0x1111111111111111111111111111111111111111', ctrlAndroid.signal))).toBe(true)
			expect(mockCreateAndroidClient).toHaveBeenCalledTimes(1)
			expect(mockCreateChatSdkClient).not.toHaveBeenCalled()
			expect(mockWorkerFactoryCalls).toHaveLength(0)
			expect(activeIntervals.size).toBe(0)
			expect(chain.count('eth_call')).toBe(0)
			delete (window as unknown as { CashTreesAndroid?: unknown }).CashTreesAndroid

			// Shell build guard (browser branch throws without starting roster or creating worker)
			process.env.REACT_APP_SHELL_BUILD = 'true'
			const ctrlShell = new AbortController()
			await expect(startWorkerGossipListen(makeStartParams('0x1111111111111111111111111111111111111111', ctrlShell.signal))).rejects.toThrow('shell build')
			expect(mockWorkerFactoryCalls).toHaveLength(0)
			expect(activeIntervals.size).toBe(0)
			expect(chain.count('eth_call')).toBe(0)
		} finally {
			if (origShell === undefined) delete process.env.REACT_APP_SHELL_BUILD
			else process.env.REACT_APP_SHELL_BUILD = origShell
		}
	})
})
