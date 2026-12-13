/**
 * @jest-environment jsdom
 */
const nodeUtil = require('node:util')
Object.assign(globalThis, { TextEncoder: nodeUtil.TextEncoder, TextDecoder: nodeUtil.TextDecoder })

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

window.matchMedia = window.matchMedia || ((q: string) => ({ matches: false, media: q, onchange: null, addListener: () => undefined, removeListener: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false }) as unknown as MediaQueryList)
;(globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver = (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver || class { observe() {} unobserve() {} disconnect() {} }

function mockDeepStub(): any {
	return new Proxy(function () {}, {
		get: (_t, k) => (k === 'then' || k === Symbol.toPrimitive ? undefined : k === '__esModule' ? true : mockDeepStub()),
		apply: () => mockDeepStub(),
		construct: () => mockDeepStub(),
	})
}

jest.unmock('ethers')
jest.unmock('@/services/infraNodeTable')
jest.unmock('@/services/signOutLocal')

const mockCreateChatSdkClient = jest.fn()
const mockClientDestroy = jest.fn()
let mockIsShell = false

jest.mock('@/services/chatWorkerBridge', () => {
	const fs = jest.requireActual<typeof import('fs')>('fs')
	const path = jest.requireActual<typeof import('path')>('path')
	const ts = jest.requireActual<typeof import('typescript')>('typescript')
	const file = path.join(__dirname, 'services', 'chatWorkerBridge.ts')
	const src = fs.readFileSync(file, 'utf8').replace(/import\.meta\.url/g, JSON.stringify('file:///chat-sdk-gossip-test-only'))
	const js = ts.transpileModule(src, {
		fileName: file,
		compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
	}).outputText
	const mod = { exports: {} as Record<string, unknown> }
	const dir = path.dirname(file)
	const servicesRequire = (id: string) =>
		require(id.startsWith('./') || id.startsWith('../') ? path.resolve(dir, id) : id)
	new Function('require', 'module', 'exports', js)(servicesRequire, mod, mod.exports)
	return mod.exports
})

jest.mock('@conet.project/chat-sdk', () => ({
	negotiateChatDaemon: (answer: { capabilities?: unknown[] } | null) =>
		answer ? { status: 'negotiated', capabilities: answer.capabilities ?? [] } : { status: 'legacy', capabilities: [] },
	hasCapability: () => false,
	createBeamioChatClient: (...args: unknown[]) => {
		mockCreateChatSdkClient(...args)
		return {
			startStep: 'ready',
			init: async () => undefined,
			hello: async () => ({ protocolVersion: 1, capabilities: [] }),
			on: () => () => undefined,
			destroy: mockClientDestroy,
			pause: jest.fn(),
			resume: jest.fn(),
			history: {
				onBuffer: () => () => undefined,
				onLoadOutcome: () => () => undefined,
				load: async () => undefined,
				unlockLocal: async () => undefined,
			},
		}
	},
}), { virtual: true })

jest.mock('@/services/argon2WorkerBridge', () => ({}))
jest.mock('@/services/chatMediaWorkerBridge', () => ({}))
jest.mock('@/workers/appDaemon/client', () => mockDeepStub())
jest.mock('@/workers/beamioTag/client', () => mockDeepStub())
jest.mock('@dicebear/core', () => ({ createAvatar: () => ({ toDataUri: () => '', toString: () => '' }) }))
jest.mock('@dicebear/collection', () => ({ funEmoji: {}, adventurer: {}, bottts: {} }))
jest.mock('pdfjs-dist', () => mockDeepStub())
jest.mock('pdfjs-dist/legacy/build/pdf', () => mockDeepStub())

const mockState = {
	eoa: '0x9858effd232b4033e47d90003d41ec34ecaeda94',
	phrase: 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about',
	locked: false,
}

const makeRecord = (eoa: string) => ({
	profiles: [{
		keyID: eoa,
		isPrimary: true,
		referrer: null,
		isNode: false,
		type: 'ethereum',
		webFilter: true,
		tokens: [],
		privateKeyArmor: eoa === EOA_B ? `0x${'22'.repeat(32)}` : `0x${'11'.repeat(32)}`,
		chats: [],
	}],
	mnemonicPhrase: mockState.phrase,
	beamio: { accountName: 'synthtag' },
	isReady: true,
})

jest.mock('@/services/shellContext', () => ({ isShellContext: () => mockIsShell }))
jest.mock('@/utils/cashTreesNativeNfc', () => ({
	isCashTreesNativeWebView: () => false,
	getCashTreesNativeNfcBridge: () => null,
	getCashTreesNativeNfcHost: () => null,
	dispatchNativeSystemCallAction: jest.fn(),
	openExternalUrl: jest.fn(),
	hasNativeWalletListApi: () => false,
}))
jest.mock('@/utils/browserStartHold', () => ({ holdsBrowserStart: () => false }))
jest.mock('@/utils/cashTreesNativePwaLog', () => ({ publishNativePwaLog: jest.fn() }))
jest.mock('@/utils/cashTreesPushBind', () => ({
	ensureNativePushBoundForWallet: jest.fn(),
	ensurePushDeviceTokenListener: jest.fn(),
	syncChatBadgeToApi: async () => undefined,
}))
jest.mock('@/utils/cashTreesNativeAppStateBridge', () => ({ syncNativeFooterChatBadge: jest.fn(), clearOfflineChatAlertsViaBridge: jest.fn() }))
jest.mock('openpgp', () => ({
	generateKey: async () => ({ publicKey: '-----BEGIN PGP PUBLIC KEY BLOCK-----\nstub\n-----END PGP PUBLIC KEY BLOCK-----' }),
	readKey: async () => ({
		isPrivate: () => false,
		getFingerprint: () => 'fp0',
		getEncryptionKey: async () => ({
			getKeyID: () => ({ toHex: () => 'aaaa1111bbbb2222' }),
			getFingerprint: () => 'fp1',
		}),
	}),
	readKeys: async () => ([{
		isPrivate: () => false,
		getFingerprint: () => 'fp0',
		getEncryptionKey: async () => ({
			getKeyID: () => ({ toHex: () => 'aaaa1111bbbb2222' }),
			getFingerprint: () => 'fp1',
		}),
	}]),
	createMessage: async () => ({}),
	encrypt: async () => '',
	enums: {},
}))
jest.mock('@/utils/cashTreesAppLifecycle', () => ({ ensureCashTreesAppLifecycleTracking: jest.fn() }))
jest.mock('@/utils/pwaLifecycleRecovery', () => ({ installPwaLifecycleRecovery: () => () => undefined }))
jest.mock('@/utils/ensureConetAa', () => ({ ensureConetAaForProfileAndPersist: async () => null }))
jest.mock('@/components/AppEntryGate', () => () => null)
jest.mock('@/components/BrowserChatHost', () => ({
	BrowserChatHost: ({ content }: { content?: unknown }) => content ?? null,
	BrowserChatOutlet: () => null,
}))
jest.mock('@/components/SplashScreen', () => () => null)
jest.mock('@/components/PasscodeLockScreen', () => () => null)
jest.mock('@/components/EmbeddedPwaUpdateBanner', () => ({ EmbeddedPwaUpdateBanner: () => null }))
jest.mock('@/components/Footer', () => () => null)

jest.mock('@/services/beamio', () => ({
	...jest.requireActual('@/services/beamio'),
	checkStorage: async () => (mockState.eoa ? makeRecord(mockState.eoa) : null),
	storeSystemData: async () => undefined,
	storeSystemDataAndWait: async () => true,
	storeSystemDataNow: async () => undefined,
	ensureProfilePrivateKeyArmorFromMnemonic: (x: unknown) => x,
	bootstrapProfileLocaleCurrencyIfUnset: async (x: unknown) => x,
	mergeLocalLocaleLanguageOntoChainProfile: (u: unknown) => u,
	getUserInfoLookup: async () => ({ status: 'ok', info: { accountName: 'synthtag', darkTheme: false, language: 'en' } }),
	lockWalletVaultOnLogout: async () => {
		mockState.locked = true
		return true
	},
	runAutoBUnitFreeClaimIfEligible: jest.fn(),
}))

jest.mock('@/services/chatLocalMigration', () => ({
	refreshEvidenceOnWorkerReady: async () => null,
	runChatLocalMigration: async () => 'already_purged',
	lockChatLocalOnLogout: async () => true,
}))

let mockCurrentGossipSignal: AbortController | null = null
jest.mock('@/services/chat', () => {
	const bridge = require('@/services/chatWorkerBridge')
	const initChat = async (_setProfiles: unknown, _setAllNodes: unknown, setGossip: (b: boolean) => void) => {
		if (!mockState.eoa) return
		if (
			mockCurrentGossipSignal &&
			!mockCurrentGossipSignal.signal.aborted &&
			bridge.isWorkerGossipActive() &&
			typeof bridge.boundAccountOfActiveClient === 'function' &&
			bridge.boundAccountOfActiveClient() === mockState.eoa.toLowerCase()
		) {
			return
		}
		if (mockCurrentGossipSignal) mockCurrentGossipSignal.abort()
		mockCurrentGossipSignal = new AbortController()
		await bridge.startWorkerGossipListen({
			ownRouteArmoredPublicKey: 'armor',
			eoaAddress: mockState.eoa,
			signAccount: async () => '0x0',
			pgpPrivateKeyArmored: 'priv',
			pgpPublicKeyArmored: 'pub',
			nodes: [],
			rootSignal: mockCurrentGossipSignal.signal,
			onLine: () => undefined,
			onActivity: () => undefined,
		})
		setGossip(true)
	}
	return {
		initChat,
		recoverChatSigner: jest.fn(),
		createInboundChatSession: jest.fn(),
		makeMessage: jest.fn(),
		sendMessage: jest.fn(),
		resumeGossipListenOnForeground: async (setProfiles: unknown, setAllNodes: unknown, setGossip: (b: boolean) => void) => {
			if (!mockCurrentGossipSignal && !mockState.locked && mockState.eoa) {
				await initChat(setProfiles, setAllNodes, setGossip)
			}
		},
		pauseGossipListenOnBackground: (setGossip: (b: boolean) => void) => {
			mockCurrentGossipSignal?.abort()
			mockCurrentGossipSignal = null
			require('@/services/chatWorkerBridge').stopWorkerGossip()
			setGossip(false)
		},
		prepareGossipListenResume: () => {
			mockCurrentGossipSignal?.abort()
			mockCurrentGossipSignal = null
			require('@/services/chatWorkerBridge').stopWorkerGossip()
		},
		getGossipDeliveryAckContext: () => null,
		getKeysFromCoNETPGPSC: async () => null,
		lookupRecipientRecord: async () => null,
		emptySearchResultForAddress: () => ({}),
		rememberRecipientRoute: jest.fn(),
		onShellChatStarted: () => () => undefined,
		offerContactRoute: jest.fn(),
		dedupeChatsByAddress: (chats: unknown[] = []) => chats,
	}
})

import React from 'react'
import { act, render } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

const { GuardianNodesMainnet } = require('@/utils/constants') as typeof import('@/utils/constants')
const { DaemonProvider, useDaemonContext } = require('@/providers/DaemonProvider') as typeof import('@/providers/DaemonProvider')
const App = require('@/App').default as typeof import('@/App').default
const infraNodeTableModule = require('@/services/infraNodeTable') as typeof import('@/services/infraNodeTable')
const { infraNodeRoster, resetInfraNodeTableForTests, invalidateBrowserInfraNodeSession, isBrowserInfraNodeSessionRevoked } = infraNodeTableModule
import type { ChainReader } from '@/services/infraNodeTable'
const { signOutLocalWallet } = require('@/services/signOutLocal') as typeof import('@/services/signOutLocal')
const { VAULT_LOCKED_EVENT } = require('@/services/walletVaultEvents') as typeof import('@/services/walletVaultEvents')
const unlockChatRestartModule = require('@/services/unlockChatRestart') as typeof import('@/services/unlockChatRestart')
const { requestChatRestartAfterUnlock, takeUnlockChatOwnership } = unlockChatRestartModule
const { isWorkerGossipActive, stopWorkerGossip } = require('@/services/chatWorkerBridge') as typeof import('@/services/chatWorkerBridge')

const EOA_A = '0x9858effd232b4033e47d90003d41ec34ecaeda94'
const EOA_B = '0x2222222222222222222222222222222222222222'
const ROOT = `0x${'ab'.repeat(32)}`
const iface = GuardianNodesMainnet.interface

let setProfilesRef: ((next: unknown[]) => void) | null = null
function ProfileSwitchProbe() {
	const { setProfiles } = useDaemonContext()
	setProfilesRef = setProfiles as (next: unknown[]) => void
	return null
}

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

describe('C2 App infra node table lifecycle', () => {
	let rowArmor: [bigint, string, string, string, string]
	let activeIntervals = new Map<unknown, number>()
	let activeVisibilityListeners = new Set<EventListenerOrEventListenerObject>()
	let setIntervalSpy: jest.SpyInstance | undefined
	let clearIntervalSpy: jest.SpyInstance | undefined
	let addDocSpy: jest.SpyInstance | undefined
	let removeDocSpy: jest.SpyInstance | undefined
	let origRosterProtoStart: ((...args: unknown[]) => Promise<boolean>) | undefined
	let inRosterStart = 0

	const origDocAdd = document.addEventListener.bind(document)
	const origDocRemove = document.removeEventListener.bind(document)
	let origFetch: typeof globalThis.fetch | undefined

	let readCount = 0

	beforeAll(async () => {
		const armor = '-----BEGIN PGP PUBLIC KEY BLOCK-----\nsynthetic-node\n-----END PGP PUBLIC KEY BLOCK-----'
		rowArmor = [1n, Buffer.from(armor).toString('base64'), 'aaaa1111bbbb2222', '192.0.2.1', 'test']
	})

	beforeEach(() => {
		jest.useFakeTimers()
		mockIsShell = false
		mockState.eoa = EOA_A
		mockState.locked = false
		readCount = 0
		origFetch = globalThis.fetch
		globalThis.fetch = jest.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
			const body = typeof init?.body === 'string' ? init.body : ''
			const payload = body.includes('eth_chainId')
				? { jsonrpc: '2.0', id: 1, result: '0x36ca6' }
				: {}
			const text = JSON.stringify(payload)
			return {
				ok: true,
				status: 200,
				headers: { get: () => 'application/json' },
				json: async () => payload,
				text: async () => text,
			}
		}) as unknown as typeof globalThis.fetch
		setProfilesRef = null
		mockCreateChatSdkClient.mockClear()
		mockClientDestroy.mockClear()

		const primary: ChainReader = {
			getBlock: async (tag) => ({ number: tag === 'latest' ? 10 : Number(tag), hash: `0x${'1'.repeat(64)}` }),
			send: async (method) => {
				if (method === 'eth_getProof') return { storageHash: ROOT }
				readCount += 1
				return iface.encodeFunctionResult('getAllNodes', [[rowArmor]])
			},
		}
		const secondary: ChainReader = {
			getBlock: async () => null,
			send: async () => ({ storageHash: ROOT }),
		}
		resetInfraNodeTableForTests({
			readers: { primary, secondary },
			store: { load: async () => null, save: async () => undefined },
		})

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
		const rosterProto = Object.getPrototypeOf(infraNodeRoster()) as { start: (...args: unknown[]) => Promise<boolean> }
		origRosterProtoStart = rosterProto.start
		inRosterStart = 0
		rosterProto.start = function (...args: unknown[]) {
			inRosterStart += 1
			try {
				return origRosterProtoStart!.apply(this, args)
			} finally {
				inRosterStart -= 1
			}
		}
		addDocSpy = jest.spyOn(document, 'addEventListener').mockImplementation((type, listener, options) => {
			if (type === 'visibilitychange' && listener && inRosterStart > 0) activeVisibilityListeners.add(listener)
			return origDocAdd(type, listener, options)
		})
		removeDocSpy = jest.spyOn(document, 'removeEventListener').mockImplementation((type, listener, options) => {
			if (type === 'visibilitychange' && listener) activeVisibilityListeners.delete(listener)
			return origDocRemove(type, listener, options)
		})
		Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
	})

	const bridge = require('@/services/chatWorkerBridge') as typeof import('@/services/chatWorkerBridge')
	const unlockSpies: jest.SpyInstance[] = []
	function trackUnlockSpy<T extends jest.SpyInstance>(spy: T): T {
		unlockSpies.push(spy)
		return spy
	}

	afterEach(() => {
		for (const spy of unlockSpies.splice(0).reverse()) spy.mockRestore()
		takeUnlockChatOwnership()
		mockCurrentGossipSignal?.abort()
		mockCurrentGossipSignal = null
		stopWorkerGossip()
		const roster = infraNodeRoster() as unknown as { stop?: () => void }
		roster.stop?.()
		if (origRosterProtoStart) {
			const rosterProto = Object.getPrototypeOf(infraNodeRoster()) as { start: (...args: unknown[]) => Promise<boolean> }
			rosterProto.start = origRosterProtoStart
			origRosterProtoStart = undefined
		}
		for (const l of [...activeVisibilityListeners]) {
			origDocRemove('visibilitychange', l)
		}
		setIntervalSpy?.mockRestore()
		clearIntervalSpy?.mockRestore()
		addDocSpy?.mockRestore()
		removeDocSpy?.mockRestore()
		if (origFetch) globalThis.fetch = origFetch
		jest.useRealTimers()
	})

	function renderApp() {
		return render(
			<MemoryRouter initialEntries={['/home']}>
				<DaemonProvider>
					<ProfileSwitchProbe />
					<App />
				</DaemonProvider>
			</MemoryRouter>,
		)
	}

	test('browser unlock clears the revoked infra-node session before starting chat once', async () => {
		mockIsShell = false
		const resumeSpy = trackUnlockSpy(jest.spyOn(bridge, 'resumeNativeChatListen').mockReturnValue(true))
		renderApp()
		await act(async () => {
			await advanceFakeMs(200)
		})

		window.dispatchEvent(new Event(VAULT_LOCKED_EVENT))
		expect(isBrowserInfraNodeSessionRevoked()).toBe(true)

		const clearSpy = trackUnlockSpy(jest.spyOn(infraNodeTableModule, 'clearBrowserInfraNodeSessionRevocation'))
		let revokedWhenChatStartRan = true
		const runSpy = trackUnlockSpy(jest.spyOn(unlockChatRestartModule, 'runUnlockChatStart')).mockImplementation(async () => {
			revokedWhenChatStartRan = isBrowserInfraNodeSessionRevoked()
		})
		mockState.locked = false
		await act(async () => {
			expect(requestChatRestartAfterUnlock()).toBe(true)
			await Promise.resolve()
		})
		expect(clearSpy).toHaveBeenCalledTimes(1)
		expect(revokedWhenChatStartRan).toBe(false)
		expect(runSpy).toHaveBeenCalledTimes(1)
		expect(takeUnlockChatOwnership()).toBe(true)
		const deps = runSpy.mock.calls[0][0]
		expect(deps.isShell).toBe(mockIsShell)
		resumeSpy.mockClear()
		expect(deps.resumeNativeListen()).toBe(true)
		expect(resumeSpy).toHaveBeenCalledTimes(1)
		expect(deps.resumeNativeListen).toBe(bridge.resumeNativeChatListen)
	})

	test('shell unlock keeps the revoked infra-node session and starts chat once', async () => {
		mockIsShell = true
		const resumeSpy = trackUnlockSpy(jest.spyOn(bridge, 'resumeNativeChatListen').mockReturnValue(true))
		renderApp()
		await act(async () => {
			await advanceFakeMs(200)
		})

		window.dispatchEvent(new Event(VAULT_LOCKED_EVENT))
		invalidateBrowserInfraNodeSession('test_shell_unlock_precondition')
		expect(isBrowserInfraNodeSessionRevoked()).toBe(true)

		const clearSpy = trackUnlockSpy(jest.spyOn(infraNodeTableModule, 'clearBrowserInfraNodeSessionRevocation'))
		const runSpy = trackUnlockSpy(jest.spyOn(unlockChatRestartModule, 'runUnlockChatStart')).mockResolvedValue(undefined)
		mockState.locked = false
		await act(async () => {
			expect(requestChatRestartAfterUnlock()).toBe(true)
			await Promise.resolve()
		})

		expect(runSpy).toHaveBeenCalledTimes(1)
		expect(clearSpy).not.toHaveBeenCalled()
		expect(isBrowserInfraNodeSessionRevoked()).toBe(true)
		expect(takeUnlockChatOwnership()).toBe(true)
		const deps = runSpy.mock.calls[0][0]
		expect(deps.isShell).toBe(mockIsShell)
		resumeSpy.mockClear()
		expect(deps.resumeNativeListen()).toBe(true)
		expect(resumeSpy).toHaveBeenCalledTimes(1)
		expect(deps.resumeNativeListen).toBe(bridge.resumeNativeChatListen)
	})

	test('unmount unregisters the restart callback and cannot claim chat', async () => {
		const view = renderApp()
		await act(async () => { await advanceFakeMs(200) })
		const clearSpy = trackUnlockSpy(jest.spyOn(infraNodeTableModule, 'clearBrowserInfraNodeSessionRevocation'))
		const runSpy = trackUnlockSpy(jest.spyOn(unlockChatRestartModule, 'runUnlockChatStart').mockResolvedValue(undefined))
		await act(async () => { expect(requestChatRestartAfterUnlock()).toBe(true) })
		expect(runSpy).toHaveBeenCalledTimes(1)
		expect(takeUnlockChatOwnership()).toBe(true)
		runSpy.mockClear()
		clearSpy.mockClear()
		view.unmount()
		expect(requestChatRestartAfterUnlock()).toBe(false)
		expect(runSpy).not.toHaveBeenCalled()
		expect(clearSpy).not.toHaveBeenCalled()
		expect(takeUnlockChatOwnership()).toBe(false)
	})

	test('sign-out, independent VAULT_LOCKED_EVENT, same-account unlock, account switch, pagehide/pageshow, and StrictMode', async () => {
		const view = renderApp()
		await act(async () => {
			await advanceFakeMs(200)
		})

		expect(readCount).toBeGreaterThanOrEqual(1)
		expect(activeIntervals.size).toBe(1)
		expect(activeVisibilityListeners.size).toBe(1)

		// 1. signOutLocalWallet stops roster; advancing two 5-minute cycles + visibilitychange triggers 0 reads.
		await act(async () => {
			await signOutLocalWallet()
			await advanceFakeMs(100)
		})
		const readsAtSignOut = readCount
		expect(activeIntervals.size).toBe(0)
		expect(activeVisibilityListeners.size).toBe(0)
		await act(async () => {
			await advanceFakeMs(600_000, 10_000)
			document.dispatchEvent(new Event('visibilitychange'))
			window.dispatchEvent(new Event('pageshow'))
			await advanceFakeMs(100)
		})
		expect(readCount - readsAtSignOut).toBe(0)
		expect(activeIntervals.size).toBe(0)

		// 2. Same-account unlock rebuilds roster cleanly.
		mockState.locked = false
		await act(async () => {
			requestChatRestartAfterUnlock()
			await advanceFakeMs(200)
		})
		expect(activeIntervals.size).toBe(1)
		expect(activeVisibilityListeners.size).toBe(1)
		expect(readCount).toBeGreaterThan(readsAtSignOut)

		// 3. Independent VAULT_LOCKED_EVENT (without signOutLocalWallet) stops roster; pageshow cannot re-authorize.
		await act(async () => {
			window.dispatchEvent(new Event(VAULT_LOCKED_EVENT))
			await advanceFakeMs(100)
		})
		expect(activeIntervals.size).toBe(0)
		expect(activeVisibilityListeners.size).toBe(0)
		await act(async () => {
			window.dispatchEvent(new Event('pageshow'))
			await advanceFakeMs(100)
		})
		expect(activeIntervals.size).toBe(0)

		// 4. Re-unlock, then pagehide stops roster, then pageshow rebinds it.
		await act(async () => {
			requestChatRestartAfterUnlock()
			await advanceFakeMs(200)
		})
		expect(activeIntervals.size).toBe(1)

		await act(async () => {
			window.dispatchEvent(new Event('pagehide'))
			await advanceFakeMs(100)
		})
		const activeRosterIntervalsAfterPageHide = activeIntervals.size
		expect(activeRosterIntervalsAfterPageHide).toBe(0)
		expect(activeVisibilityListeners.size).toBe(0)

		// pageshow while valid session is active (after pagehide) -> rebinds roster.
		await act(async () => {
			window.dispatchEvent(new Event('pageshow'))
			await advanceFakeMs(200)
		})
		expect(activeIntervals.size).toBe(1)
		expect(activeVisibilityListeners.size).toBe(1)

		// Account switch to EOA_B -> stops old & starts for B, then switch to empty -> stops.

		mockState.eoa = EOA_B
		await act(async () => {
			setProfilesRef?.(makeRecord(EOA_B).profiles)
			await advanceFakeMs(200)
		})
		expect(activeIntervals.size).toBe(1)

		await act(async () => {
			setProfilesRef?.([])
			await advanceFakeMs(100)
		})
		expect(activeIntervals.size).toBe(0)

		view.unmount()
		await act(async () => {
			await advanceFakeMs(100)
		})
		expect(activeIntervals.size).toBe(0)
		expect(activeVisibilityListeners.size).toBe(0)
	})

	test('React.StrictMode remount keeps browser gossip alive and leaves exactly 1 roster set until final unmount', async () => {
		const strictView = render(
			<React.StrictMode>
				<MemoryRouter initialEntries={['/home']}>
					<DaemonProvider>
						<App />
					</DaemonProvider>
				</MemoryRouter>
			</React.StrictMode>,
		)
		await act(async () => {
			await advanceFakeMs(200)
		})
		expect(isWorkerGossipActive()).toBe(true)
		expect(mockClientDestroy).not.toHaveBeenCalled()
		expect(activeIntervals.size).toBe(1)
		expect(activeVisibilityListeners.size).toBe(1)

		strictView.unmount()
		await act(async () => {
			await advanceFakeMs(100)
		})
		expect(activeIntervals.size).toBe(0)
		expect(activeVisibilityListeners.size).toBe(0)
	})
})
