/**
 * Startup never registers a new account. Browser defaults are display-only, and shell startup may sync the existing signed
 * profile via the shared endpoint. The mount init and wallet-ready event both run startup so duplicate requests are observable.
 * The App and entry gate are real; chain, storage, chat transport and the native bridge are stubbed. All records are synthetic.
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { ethers } from 'ethers'
// A callable, constructible, property-returning stub for the worker modules (their methods are called at start-up).
const mockDeepStub = (): any => new Proxy(function () {}, { get: (_t, k) => (k === 'then' || k === Symbol.toPrimitive ? undefined : k === '__esModule' ? true : mockDeepStub()), apply: () => mockDeepStub(), construct: () => mockDeepStub() })
// The App is loaded after the text encoders exist (the jsdom global does not have them, and the App reads them when it loads).
const nodeUtil = require('util')
Object.assign(globalThis, { TextEncoder: nodeUtil.TextEncoder, TextDecoder: nodeUtil.TextDecoder })
// This suite tests startup network effects, not BIP-39. jsdom's ethers realm differs from the
// browser and node vector suite, so provide the verified public test-vector verdict here.
jest.mock('@/utils/consumerWalletGate', () => {
	const actual = jest.requireActual('@/utils/consumerWalletGate')
	const testPhrase = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
	const testEoa = '0x9858effd232b4033e47d90003d41ec34ecaeda94'
	const isTestRecord = (data: { mnemonicPhrase?: unknown } | null | undefined) => data?.mnemonicPhrase === testPhrase
	return {
		...actual,
		mnemonicEoaVerdict: (data: unknown) => isTestRecord(data as never) ? { kind: 'eoa', eoa: testEoa } : actual.mnemonicEoaVerdict(data),
		validMnemonicEoa: (data: unknown) => isTestRecord(data as never) ? testEoa : actual.validMnemonicEoa(data),
		hasValidMnemonic: (data: unknown) => isTestRecord(data as never) || actual.hasValidMnemonic(data),
	}
})
const { IDBFactory } = require('fake-indexeddb')
const nodeV8 = require('node:v8')
Object.assign(globalThis, {
	indexedDB: new IDBFactory(),
	structuredClone: (value: unknown) => nodeV8.deserialize(nodeV8.serialize(value)),
})
// Shared offer fixtures carry relayArmor; without an infra mock the empty table declines the offer
// (declineWhenRelayCheckFails) before rememberIncomingVoiceOffer — same stub as App.f7LongCall.
jest.mock('@/services/infraNodeTable', () => ({
	...jest.requireActual('@/services/infraNodeTable'),
	relayArmorIsInfrastructureNode: async () => true,
}))
const mockIncomingTrust = {
	ok: true,
	publicArmored: 'SYNTHETIC-PEER-PGP',
	routersArmoreds: 'SYNTHETIC-PEER-ROUTE',
	fingerprint: 'synthetic-fingerprint',
	refreshed: {
		ok: true, changed: false, publicArmored: 'SYNTHETIC-PEER-PGP', routersArmoreds: 'SYNTHETIC-PEER-ROUTE',
		fingerprint: 'synthetic-fingerprint', fingerprintChanged: false, encryptionFingerprint: 'synthetic-encryption-fingerprint',
	},
}
jest.mock('@/services/incomingVoiceOfferGate', () => {
	return {
		checkIncomingVoiceOffer: async () => ({ kind: 'ring', trust: mockIncomingTrust }),
	}
})
const App = require('./App').default
const { DaemonProvider } = require('@/providers/DaemonProvider')
const { chainIdentityRead } = require('@/services/beamio')

const EOA = '0x9858effd232b4033e47d90003d41ec34ecaeda94'
/** A synthetic account record with a local mnemonic (a not-key-only account), as the storage read returns it. */
const mockRecord = {
	profiles: [{ keyID: EOA, isPrimary: true, referrer: null, isNode: false, type: 'ethereum', webFilter: true, tokens: [], privateKeyArmor: '0x1ab42cc412b618bdea3a599e3c9bae199ebf030895b039e9db1e30dafb12b727', chats: [] }],
	mnemonicPhrase: 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about',
	beamio: { accountName: 'synthtag' },
	isReady: true,
}

const race: { storage: 'record'; nativeResolve?: (v: unknown) => void } = { storage: 'record' }
// Switches between the browser and the shell for each test (the module mocks below read it lazily).
// the mock state lives on globalThis: the factories below run when App is imported (before this line), so they read it lazily
;(globalThis as unknown as { __mockRace: { shell: boolean } }).__mockRace = { shell: false }
const mockSynthPgpArmor = '-----BEGIN PGP PUBLIC KEY BLOCK-----\nsynthetic\n-----END PGP PUBLIC KEY BLOCK-----'
/** The chain record of a registered account with no locale/currency setup, and a PGP public key on the chain. */
const mockChainInfo = {
	accountName: 'synthtag', image: '', darkTheme: false, isUSDCFaucet: false, isETHFaucet: false, firstName: '', lastName: '',
	language: 'en', currency: 'USD', tax: '0', localeCurrencyConfigured: false, initialLoading: false, exists: true,
	pgpPublicKeyID: '0xsyntheticpgpid', pgpPublicKeyArmor: mockSynthPgpArmor,
}
/** The bodies of the /api/addUser requests the App sent, recorded by the fetch stub. */
const mockAddUserBodies: Record<string, unknown>[] = []
/** While `hold` is set, the storage read of the first init waits until `release` is called (the init is in flight). */
const mockStorageGate: { hold: boolean; release?: () => void } = { hold: false }
const mockStorageReads: number[] = []
let mockOnChatLine: ((raw: string) => void) | undefined
let mockRenderedEoa: string | undefined
let mockSwitchProfiles: (profiles: typeof mockRecord.profiles) => void
const mockMakeMessage = jest.fn()
const mockHistoryAppend = jest.fn()
const mockMailboxAck = jest.fn()
const mockReceiptAdd = jest.fn(async (_sendId: string, _to: string) => true)
const mockSetMessageCount = jest.fn()
const mockProfileCommits: string[] = []
const mockClassifyVoice = jest.fn()
const mockVerifyOffer = jest.fn()
const mockDeliverAccept = jest.fn()
/** Frames the page sends through `@/services/chat` sendMessage (plain recorder, so jest resets cannot clear it). */
const mockSendCalls: unknown[][] = []
/** Per-case overrides for the voice controller seam; empty means the real implementation runs. */
const mockVoiceOverrides: { resolvePeer?: (...args: any[]) => any; create?: (...args: any[]) => any } = {}
const mockWire = require('../test/voiceV4Authority.cjs').load('vectors/wire/offer-accept.json')


jest.mock('@/services/shellContext', () => ({ isShellContext: () => ((globalThis as unknown as { __mockRace?: { shell: boolean } }).__mockRace?.shell === true) }))
jest.mock('@/utils/cashTreesNativeNfc', () => ({
	isCashTreesNativeWebView: () => ((globalThis as unknown as { __mockRace?: { shell: boolean } }).__mockRace?.shell === true),
	hasNativeWalletListApi: () => false,
	getCashTreesNativeNfcBridge: () => null,
	getCashTreesNativeNfcHost: () => null,
	dispatchNativeSystemCallAction: jest.fn(),
	// Browser defaults for the page's other native hooks (chat.tsx:159 imports them; all are off outside a shell).
	androidShellOwnsCallAudio: () => false,
	nativeSaveFileAvailable: () => false,
	nativeShellAcksDialer: () => false,
	notifyNativeVoiceMicReady: () => false,
	requestNativeCameraCapture: () => false,
	requestNativePhotoPicker: () => false,
	saveFileToNative: () => false,
	openExternalUrl: jest.fn(),
}))
jest.mock('@/utils/cashTreesNativePwaLog', () => ({ publishNativePwaLog: jest.fn() }))

// The daemon context: a small real store with the flags the bar reads. Everything else is a no-op function.
jest.mock('@/locale/beamioLocale', () => ({ ...jest.requireActual('@/locale/beamioLocale'), tu: (key: string) => key, useTu: () => ({ tu: (key: string) => key, locale: 'en' }) }))
jest.mock('@/providers/DaemonProvider', () => {
	const React = require('react')
	const Ctx = React.createContext(null)
	function DaemonProvider({ children }: { children: unknown }) {
		const [isInitialLoading, setIsInitialLoading] = React.useState(false)
		const [showFooter, setShowFooter] = React.useState(true)
		const [profiles, setProfiles] = React.useState([])
		mockRenderedEoa = profiles[0]?.keyID
		mockSwitchProfiles = setProfiles
		const [charts, setCharts] = React.useState([])
		const seenMsgRef = React.useRef(new Set())
		const value = new Proxy({ charts, setCharts, seenMsgRef, setMessageCount: mockSetMessageCount, isInitialLoading, setIsInitialLoading, showFooter, setShowFooter, profiles, setProfiles, hasNewVersion: false, darkModle: false, messageCount: 0, chatSearchOpen: false, scanData: '', scanIntent: '', exchangeRates: { CAD: 1.35, USDC: 1 }, usdcRates: { CAD: 1.35, USDC: 1 }, currencyRates: { CAD: 1.35, USDC: 1 }, currencyData: { CAD: 1.35, USDC: 1 } }, {
			get: (t: any, k: string) => (k in t ? t[k] : /^(set|on|handle|open|close|show|hide|toggle|reset|clear|navigate|dispatch|track|notify|register|stash|remove|add|update|refresh|load|sync|bind|push|mark)/.test(k) ? jest.fn() : /(Input|Text|Value|Link|Url|Tag|Address|Name|Code|Key|Id|Eoa|Memo|Note|Query|Search)$/.test(k) ? '' : /(s|List|Items|Records)$/.test(k) ? [] : /(rate|Rate|oracle|Oracle|price|Price|fx)/.test(k) ? {} : /(Data|Details|Snapshot|Balances|Map|Record|Cache|Status)$/.test(k) ? {} : undefined),
		})
		return React.createElement(Ctx.Provider, { value }, children)
	}
	return { DaemonProvider, useDaemonContext: () => React.useContext(Ctx) }
})

// Storage: the App's read and the gate's read both return the synthetic record.
jest.mock('@/services/beamio', () => ({
	setPageWritePermit: () => undefined, // 0.53.44: the session write gate (AppEntryGate); stub here
	allowRestoreWrite: () => undefined,
  endRestoreWriteWindow: () => undefined,
	...jest.requireActual('@/services/beamio'),
	checkStorageWithStatusWithTimeout: async () => ({ status: 'empty' }), // 0.53.39: jsdom has no IndexedDB; the page copy is confirmed empty unless the test sets it
	checkStorage: () => {
		mockStorageReads.push(1)
		if (!mockStorageGate.hold) return Promise.resolve(mockRecord)
		return new Promise((resolve) => { mockStorageGate.release = () => resolve(mockRecord) })
	},
	checkStorageWithTransientRetry: () => Promise.resolve({ status: 'loaded', data: mockRecord }),
	sendPendingProfileSync: jest.fn(),
	getUserInfo: async () => mockChainInfo,
	getUserInfoLookup: async () => ({ status: 'ok', info: mockChainInfo }),
	storeSystemData: async () => undefined,
	storeSystemDataAndWait: async () => undefined,
	storeSystemDataNow: async () => {
		mockProfileCommits.push(JSON.stringify(require('@/utils/globals').CoNET_Data?.profiles ?? []))
		return true
	},
	ensureProfilePrivateKeyArmorFromMnemonic: (x: unknown) => x,
	readWalletRecordForOnboardingGate: async () => null,
	checkStorageWithStatus: async () => ({ status: 'empty' }),
	flushStoreSystemData: async () => undefined,
	createOrGetWallet: jest.fn(),
	resolveSigningPrivateKeyArmor: () => '',
}))
jest.mock('@/services/nativeWallet', () => ({
	NATIVE_WALLET_READY_EVENT: 'beamio:native-wallet-ready',
	notifyNativeWalletReady: jest.fn(),
	publicWalletSeed: () => ({ profiles: [{ keyID: EOA, isPrimary: true, referrer: null, isNode: false, type: 'ethereum', webFilter: true, tokens: [] }], beamio: { accountName: 'synthtag' }, isReady: true }),
	reachNativeWallet: () => new Promise((r) => { race.nativeResolve = r }),
	rememberNativeEoa: jest.fn(),
}))
jest.mock('@/services/nativeRecovery', () => ({
	queryNativeWalletState: async () => 'present',
	queryNativeWalletStatus: async () => ({ status: 'no_key' }), // 0.53.39 stub: the start route reads walletStatus
	queryNativePasscodeStatus: async () => ({ walletState: await (async () => 'present')(), hasKey: 'not_reported' as const }),
	queryNativeWalletStateSafe: async () => 'present',
}))
jest.mock('@/services/shellChatCapability', () => ({ ...jest.requireActual('@/services/shellChatCapability'), ensureShellChatState: async () => (((globalThis as unknown as { __mockRace?: { shell: boolean } }).__mockRace?.shell === true) ? 'native_chat' : 'browser_chat'), shellChatBlockedNow: () => false }))
jest.mock('@/services/nativeChatRouteRegister', () => ({ ...jest.requireActual('@/services/nativeChatRouteRegister'), probeNativeCapabilities: async () => ({ answered: true, capabilities: [] }) }))
// Modules that build a worker from import.meta (not loadable under jest here): every export is an inert stub.
jest.mock('@/workers/beamioTag/client', () => mockDeepStub())
jest.mock('@/workers/appDaemon/client', () => mockDeepStub())
jest.mock('@/services/chatWorkerBridge', () => new Proxy({
	__esModule: true,
	// Boundary stub: real signature chatWorkerBridge.ts:772, `() => Promise<string | null>`; 'none' is one of the states listed at :771. Chat reads it with readLibraryStateBounded (senderCopy.ts:41), which needs a real Promise.
	localChatMigrationState: async (): Promise<string | null> => 'none',
	isInboundLineMarked: () => false,
	inboundAckIsBrowser: () => true,
	nativeAckAfterAppendActive: () => false,
	inboundArmorHashesOf: (lines: string[]) => lines.map(line => JSON.parse(line)._beamioPgpArmorHash).filter(Boolean),
	captureInboundAckTarget: () => ({ browser: true, alreadyAcked: () => false, ackMailbox: mockMailboxAck, ackDisplayed: jest.fn() }),
	appendWorkerHistory: (...args: unknown[]) => mockHistoryAppend(...args),
	appendWorkerHistoryAck: (...args: unknown[]) => mockHistoryAppend(...args),
}, { get: (t: any, k: string) => k in t ? t[k] : mockDeepStub() }))
// Ethers SHA-256 crosses the Node/jsdom byte-array realms in this App harness.
jest.mock('../vendor/conet-chat-sdk/dist/voice-v4.js', () => ({
	...jest.requireActual('../vendor/conet-chat-sdk/dist/voice-v4.js'),
	chansDigest: () => require('../test/voiceV4Authority.cjs').load('vectors/crypto/canonical.json').offer.chansDigest,
}))
jest.mock('@/services/voiceV4Verification', () => ({
	...jest.requireActual('@/services/voiceV4Verification'),
	verifyOfferV4: (...args: unknown[]) => mockVerifyOffer(...args),
}))
jest.mock('@/services/voiceV4Inbox', () => ({
	...jest.requireActual('@/services/voiceV4Inbox'),
	classifyProtectedV4: (...args: unknown[]) => mockClassifyVoice(...args),
	publishBrowserV4Accept: (...args: unknown[]) => mockDeliverAccept(...args),
}))
jest.mock('@/services/receiptOutbox', () => ({
	...jest.requireActual('@/services/receiptOutbox'),
	createReceiptOutbox: () => ({
		add: mockReceiptAdd, load: jest.fn(), kick: jest.fn(), dispose: jest.fn(),
	}),
}))
jest.mock('@/services/argon2WorkerBridge', () => mockDeepStub())
jest.mock('@/services/chatMediaWorkerBridge', () => mockDeepStub())
jest.mock('@dicebear/core', () => ({ createAvatar: () => ({ toDataUri: () => '', toString: () => '' }) }))
jest.mock('@dicebear/collection', () => ({ funEmoji: {}, adventurer: {}, bottts: {} }))
jest.mock('openpgp', () => {
	// Use Node's OpenPGP build for the signed fixture, with the real PKESK parser.
	const pgp = (process as any).getBuiltinModule('module').createRequire(__filename)('openpgp')
	return new Proxy({ __esModule: true, then: undefined, readKey: pgp.readKey, readMessage: pgp.readMessage }, {
		get: (target: any, key: string) => key in target ? target[key] : mockDeepStub(),
	})
})
jest.mock('pdfjs-dist', () => mockDeepStub())
jest.mock('pdfjs-dist/legacy/build/pdf', () => mockDeepStub())
const mockChatStarts: unknown[] = []
const mockAaEnsures: unknown[] = []
const mockPushBinds: unknown[] = []
jest.mock('@/services/chat', () => new Proxy({ initChat: async (_p: unknown, _a: unknown, setGossip?: (v: boolean) => void, gossipNow?: boolean, onLine?: (raw: string) => void) => { mockOnChatLine = onLine; mockChatStarts.push(gossipNow === true); setGossip?.(true) },
	recoverChatSigner: (text: string, proof: string) => {
		try { return require('ethers').verifyMessage(text, proof).toLowerCase() } catch { return null }
	},
	makeMessage: (...args: unknown[]) => mockMakeMessage(...args),
	// The list builds its rows through dedupeChatsByAddress; without it the rows never render. sendMessage is the page's send.
	dedupeChatsByAddress: (chats: unknown) => chats,
	refreshChatRoutes: async () => undefined,
	sendMessage: (...args: unknown[]) => { mockSendCalls.push(args); return Promise.resolve(true) },
	retryShellChatNow: () => undefined }, { get: (t: any, k: string) => (k in t ? t[k] : mockDeepStub()) }), { virtual: true })
// The thread's peer-material and controller calls go through this seam. With no override the real code runs.
jest.mock('@/services/voiceCallController', () => {
	const actual = jest.requireActual('@/services/voiceCallController')
	return {
		...actual,
		resolvePeerVoiceMaterialAsync: (...args: any[]) => (mockVoiceOverrides.resolvePeer ? mockVoiceOverrides.resolvePeer(...args) : actual.resolvePeerVoiceMaterialAsync(...args)),
		createVoiceCallController: (...args: any[]) => (mockVoiceOverrides.create ? mockVoiceOverrides.create(...args) : actual.createVoiceCallController(...args)),
	}
})
jest.mock('@/utils/ensureConetAa', () => ({ ensureConetAaForProfileAndPersist: (...a: unknown[]) => { mockAaEnsures.push(a); return Promise.resolve() } }))
jest.mock('@/utils/cashTreesPushBind', () => new Proxy({ ensureNativePushBoundForWallet: (...a: unknown[]) => { mockPushBinds.push(a); return true } }, { get: (t: any, k: string) => (k in t ? t[k] : mockDeepStub()) }))
jest.mock('@/services/ownPgpPublic', () => ({
	...jest.requireActual('@/services/ownPgpPublic'),
	shellPgpForServerRequest: async () => (((globalThis as unknown as { __mockRace?: { shell: boolean } }).__mockRace?.shell === true) ? { keyID: '0xsyntheticpgpid', publicArmor: mockSynthPgpArmor } : null),
}))
jest.mock('@/components/SplashScreen', () => () => null)
jest.mock('@/components/PasscodeLockScreen', () => () => null)
jest.mock('@/components/EmbeddedPwaUpdateBanner', () => ({ EmbeddedPwaUpdateBanner: () => null }))
jest.mock('@/pages/Home/LoadingPage', () => () => null)

function renderApp(path = '/home') {
	return render(
		<DaemonProvider>
			<MemoryRouter initialEntries={[path]}>
				<App />
			</MemoryRouter>
		</DaemonProvider>,
	)
}

describe('startup does not register an account and runs one browser init at a time', () => {
	beforeEach(() => {
		mockChatStarts.length = 0
		mockAddUserBodies.length = 0
		mockStorageReads.length = 0
		mockStorageGate.hold = false
		mockStorageGate.release = undefined
		;(globalThis as unknown as { __mockRace: { shell: boolean } }).__mockRace.shell = false
		// The save path's chain read (the PGP identity) sees the same chain record as the start, so a start that wrote would reach the request.
		chainIdentityRead.read = async () => ({ status: 'ok', info: mockChainInfo } as never)
		;(globalThis as { fetch?: unknown }).fetch = jest.fn(async (url: unknown, init?: { body?: unknown }) => {
			if (String(url).includes('/api/addUser')) mockAddUserBodies.push(JSON.parse(String(init?.body ?? '{}')))
			return { ok: true, status: 200, json: async () => ({}) }
		})
	})

	/**
	 * A browser start whose storage read is held in flight; the loading page's wallet-ready arrives meanwhile. The wallet-ready must
	 * not start a second read (no concurrent init), then the held read is released and the start completes.
	 */
	const heldStartWithWalletReady = async () => {
		const before = mockStorageReads.length
		mockStorageGate.hold = true
		const view = renderApp()
		await waitFor(() => expect(mockStorageReads.length).toBe(before + 1))
		const readsDuringFlight = mockStorageReads.length
		await act(async () => {
			window.dispatchEvent(new CustomEvent('beamio:wallet-ready', { detail: { reason: 'loading-page-init' } }))
		})
		await act(async () => {
			await new Promise((r) => setTimeout(r, 80))
		})
		expect(mockStorageReads.length).toBe(readsDuringFlight)
		mockStorageGate.hold = false
		await act(async () => {
			mockStorageGate.release?.()
		})
		await waitFor(() => expect(mockChatStarts.length).toBeGreaterThanOrEqual(1))
		await act(async () => {
			await new Promise((r) => setTimeout(r, 50))
		})
		return view
	}

	it('T-R1 browser, an account whose chain record has no locale or currency setup: the start sends no addUser', async () => {
		await heldStartWithWalletReady()
		expect(mockAddUserBodies).toEqual([])
	})

	it('T-R1 browser, the restart after a recovery (same chain state): no addUser on either start', async () => {
		const first = await heldStartWithWalletReady()
		first.unmount()
		await heldStartWithWalletReady()
		expect(mockAddUserBodies).toEqual([])
	})

	it('T-R4 browser, mount init and wallet-ready together: no addUser request', async () => {
		await heldStartWithWalletReady()
		expect(mockAddUserBodies).toEqual([])
	})

	it('T-R4 browser, the queued run after the single-flight carries the active chat (gossip true), so chat.ts skips the restart', async () => {
		await heldStartWithWalletReady()
		// two chat calls: the first with no chat yet (gossip false), the queued run with the chat already active (gossip true). chat.ts
		// then decides by gossipStartDecision (same account: skip), so the queued run restarts nothing.
		expect(mockChatStarts).toEqual([false, true])
	})

	it('shell, the same start: no new-account registration payload', async () => {
		;(globalThis as unknown as { __mockRace: { shell: boolean } }).__mockRace.shell = true
		renderApp()
		await waitFor(() => expect(mockChatStarts.length).toBeGreaterThanOrEqual(1))
		await act(async () => {
			window.dispatchEvent(new CustomEvent('beamio:wallet-ready', { detail: { reason: 'loading-page-init' } }))
		})
		await act(async () => {
			await new Promise((r) => setTimeout(r, 50))
		})
		// The shell may synchronize an existing profile through the shared addUser endpoint.
		// Account creation would carry a `recover` array, which a startup must never send.
		expect(mockAddUserBodies).toHaveLength(1)
		const [body] = mockAddUserBodies
		expect(body).toMatchObject({
			accountName: mockChainInfo.accountName,
			pgpKeyID: mockChainInfo.pgpPublicKeyID,
			pgpKey: mockChainInfo.pgpPublicKeyArmor,
		})
		expect(ethers.verifyMessage(String(body.wallet), String(body.signMessage)).toLowerCase()).toBe(EOA)
		const profileFields = new Set([
			'accountName', 'wallet', 'image', 'isUSDCFaucet', 'darkTheme', 'isETHFaucet', 'firstName', 'lastName',
			'pgpKeyID', 'pgpKey', 'signMessage',
		])
		expect(Object.keys(body).filter(field => !profileFields.has(field))).toEqual([])
	})
})

test('App dispatches V4 signaling and mailbox-ACKs without making or persisting a chat row', async () => {
	const offer = mockWire.offer
	const accept = mockWire.accept
	const now = jest.spyOn(Date, 'now').mockReturnValue(offer.createdAt + 1000)
	const { lookupIncomingVoiceOffer, forgetIncomingVoiceOffer, verifiedVoiceSignalFromLine, recoverVoiceCallOfferSigner } = require('@/utils/voiceCallSession')
	;(globalThis as unknown as { __mockRace: { shell: boolean } }).__mockRace.shell = false
	mockOnChatLine = undefined
	mockMakeMessage.mockClear()
	mockHistoryAppend.mockClear()
	mockMailboxAck.mockClear()
	mockSetMessageCount.mockClear()
	mockProfileCommits.length = 0
	mockVerifyOffer.mockResolvedValueOnce(true)
	mockClassifyVoice.mockResolvedValueOnce({kind:'signal',signal:accept})
	const invalidOffer = JSON.stringify({ type: 'voice_call_offer_v1', proto: 4, cv: { key: 'invalid-offer-material' } })
	const lines = [JSON.stringify(offer), '-----BEGIN PGP MESSAGE-----\ntest-protected-accept', invalidOffer]
	const hashes = ['ab'.repeat(32), 'cd'.repeat(32), 'ef'.repeat(32)]
	const signers = ['11', '22', '11'].map(byte => new ethers.Wallet('0x' + byte.repeat(32)))
	const signed = await Promise.all(lines.map((text, index) => signers[index].signMessage(text)))
	try {
		globalThis.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({}) }) as Response)
		renderApp()
		await waitFor(() => expect(mockOnChatLine).toBeDefined())
		const rawLines = lines.map((text, index) => JSON.stringify({
			text, from: signers[index].address.toLowerCase(), signMessage: signed[index],
			timestamp: Date.now() + index, _beamioPgpArmorHash: hashes[index],
		}))
		expect(recoverVoiceCallOfferSigner(offer)).toBe(offer.from)
		expect(verifiedVoiceSignalFromLine(rawLines[0])).toEqual(offer)
		await act(async () => {
			rawLines.forEach(line => mockOnChatLine?.(line))
		})
		expect(mockVerifyOffer).toHaveBeenCalled()
		await waitFor(() => expect(mockMailboxAck.mock.calls.flat(2)).toEqual(hashes.slice(0, 2)))
		expect(mockVerifyOffer).toHaveBeenCalledWith(offer, EOA, Date.now())
		await waitFor(() => expect(lookupIncomingVoiceOffer(offer.callId, offer.sessionId)).toEqual(offer))
		expect(mockDeliverAccept).toHaveBeenCalledWith(accept)
		expect(mockMakeMessage).not.toHaveBeenCalled()
		expect(mockSetMessageCount).not.toHaveBeenCalled()
		expect(mockHistoryAppend).not.toHaveBeenCalled()
		expect(mockProfileCommits.some(snapshot => snapshot.includes(EOA))).toBe(true)
		for (const snapshot of mockProfileCommits) {
			expect(snapshot).not.toContain('voice_call_offer_v1')
			expect(snapshot).not.toContain('voice_call_accept_v1')
			expect(snapshot).not.toContain('invalid-offer-material')
			for (const channel of [offer.cv, offer.cV, accept.ev, accept.eV]) {
				for (const material of [channel.sid, channel.key, channel.wk]) {
					expect(snapshot).not.toContain(material)
					expect(JSON.stringify(localStorage)).not.toContain(material)
				}
			}
			// P1′: accept carries no pay fields (ev_pay/eV_pay/…); see CONTRACT-V4 + voiceV4PayExit.
			expect(accept.ev_pay).toBeUndefined()
			expect(accept.eV_pay).toBeUndefined()
			expect(accept.cv_pay).toBeUndefined()
			expect(accept.cV_pay).toBeUndefined()
		}
	} finally {
		now.mockRestore()
		forgetIncomingVoiceOffer(offer.callId, offer.sessionId)
	}
})


/**
 * Receiver path: the peer's pre-connect cancel through the App's real inbound path: verification at App.tsx:2593, the
 * record at :2978, and the window event `beamio-voice-incoming-cancelled` at :2986. The cases here observe the App side only: the event is
 * the hand-off they check. The chat page listener (chat.tsx:4783) is driven by the page-harness cases in the describe below (accepting, connecting, lost connection); the ringing outcome has an end-to-end case that does not pin the listener branch. Every case uses its own callId and sessionId, because the remembered
 * offer and the once-per-call claim are process-wide. Keys are synthetic (the peer is the wallet of 0x11…11).
 */
const r61Peer = new ethers.Wallet('0x' + '11'.repeat(32))
const r61Stranger = new ethers.Wallet('0x' + '22'.repeat(32))
const r61Local = EOA.toLowerCase()
// The App's dedupe key is the sender and the envelope timestamp (App.tsx getMsgKey). Each line of a case therefore takes its own
// timestamp; a cancel that reuses the offer's timestamp is taken for a repeat of that offer and never reaches the verifier.
async function r61Line(signer: ethers.Wallet, claimedFrom: string, text: string, hash: string, timestamp: number): Promise<string> {
	return JSON.stringify({ text, from: claimedFrom, signMessage: await signer.signMessage(text), timestamp, _beamioPgpArmorHash: hash })
}
/** The peer's offer to this account: the fixture channel material re-addressed to the account and signed by the peer (the offer signature covers the handles). */
async function r61Offer(callId: string, sessionId: string): Promise<any> {
	const voiceV4 = require('../vendor/conet-chat-sdk/dist/voice-v4.js')
	const unsigned: any = { ...mockWire.offer }
	delete unsigned.sig
	const from = r61Peer.address.toLowerCase()
	const cv = { ...unsigned.cv, auth: { ...unsigned.cv.auth, from } }
	const cV = { ...unsigned.cV, auth: { ...unsigned.cV.auth, from } }
	const body = { ...unsigned, callId, sessionId, from, to: r61Local, cv, cV }
	const chansDigest = voiceV4.chansDigest(['cv', 'cV'], [cv, cV])
	return { ...body, sig: await r61Peer.signMessage(voiceV4.offerV4Text({ ...body, chansDigest })) }
}
/** The plaintext pre-connect cancel text (the sender's own builder, so the field set is the closed one). */
function r61CancelText(offer: any, callId: string, sessionId: string, nowMs: number): string {
	const { makePreconnectCancelSignal } = require('@/utils/voiceCallSession')
	return JSON.stringify(makePreconnectCancelSignal({ ...offer, callId, sessionId }, nowMs))
}
/** The call's phone-call rows in the committed profile (what the App records). */
function r61CallRows(callId: string): any[] {
	const profiles: any[] = require('@/utils/globals').CoNET_Data?.profiles ?? []
	return profiles.flatMap((p: any) => (Array.isArray(p?.phoneCalls) ? p.phoneCalls : [])).filter((row: any) => row?.callId === callId)
}
/** Offer, then the cancel from `cancel`, each through the real inbound handler. Returns what the App did with the cancel. */
async function r61Run(callId: string, sessionId: string, cancel: (offer: any, nowMs: number) => Promise<string>) {
	const { lookupIncomingVoiceOffer, forgetIncomingVoiceOffer } = require('@/utils/voiceCallSession')
	const nowMs = mockWire.offer.createdAt + 1000
	const now = jest.spyOn(Date, 'now').mockReturnValue(nowMs)
	const events: CustomEvent[] = []
	const savedFetch = globalThis.fetch
	const savedShell = (globalThis as unknown as { __mockRace: { shell: boolean } }).__mockRace.shell
	const onCancel = (event: Event) => { events.push(event as CustomEvent) }
	window.addEventListener('beamio-voice-incoming-cancelled', onCancel)
	;(globalThis as unknown as { __mockRace: { shell: boolean } }).__mockRace.shell = false
	mockOnChatLine = undefined
	mockMakeMessage.mockClear()
	mockDeliverAccept.mockClear()
	mockVerifyOffer.mockResolvedValueOnce(true)
	globalThis.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({}) }) as Response)
	try {
		const offer = await r61Offer(callId, sessionId)
		renderApp()
		await waitFor(() => expect(mockOnChatLine).toBeDefined())
		const offerLine = await r61Line(r61Peer, r61Peer.address.toLowerCase(), JSON.stringify(offer), 'ab'.repeat(32), nowMs)
		await act(async () => {
			mockOnChatLine?.(offerLine)
		})
		await waitFor(() => expect(lookupIncomingVoiceOffer(callId, sessionId)).toEqual(offer))
		const cancelLine = await cancel(offer, nowMs)
		await act(async () => {
			mockOnChatLine?.(cancelLine)
		})
		await act(async () => {
			await new Promise((r) => setTimeout(r, 1500))
		})
		return {
			events,
			rows: r61CallRows(callId),
			remembered: lookupIncomingVoiceOffer(callId, sessionId),
			offer,
		}
	} finally {
		window.removeEventListener('beamio-voice-incoming-cancelled', onCancel)
		globalThis.fetch = savedFetch
		;(globalThis as unknown as { __mockRace: { shell: boolean } }).__mockRace.shell = savedShell
		now.mockRestore()
		forgetIncomingVoiceOffer(callId, sessionId)
	}
}

test('the peer\'s verified pre-connect cancel ends the ringing call through the App path (App.tsx:2593 to :2986)', async () => {
	const callId = 'd1'.repeat(16)
	const sessionId = 'd2'.repeat(16)
	const out = await r61Run(callId, sessionId, async (offer, nowMs) => r61Line(
		r61Peer, r61Peer.address.toLowerCase(), r61CancelText(offer, callId, sessionId, nowMs), 'cd'.repeat(32), nowMs + 1,
	))
	expect(out.events).toHaveLength(1)
	expect(out.events[0].detail).toEqual({ callId, sessionId })
	expect(out.rows.map(row => row.status)).toContain('cancelled')
	// The receiver ends its ring locally and sends no frame back to the peer.
	expect(mockMakeMessage).not.toHaveBeenCalled()
	expect(mockDeliverAccept).not.toHaveBeenCalled()
})

test('a cancel whose signature is not the claimed sender leaves the ring untouched', async () => {
	const callId = 'e1'.repeat(16)
	const sessionId = 'e2'.repeat(16)
	const out = await r61Run(callId, sessionId, async (offer, nowMs) => r61Line(
		// Signed by a stranger, but the envelope claims the peer as sender: the outer signer does not match.
		r61Stranger, r61Peer.address.toLowerCase(), r61CancelText(offer, callId, sessionId, nowMs), 'ef'.repeat(32), nowMs + 1,
	))
	expect(out.events).toEqual([])
	expect(out.rows.map(row => row.status)).not.toContain('cancelled')
	expect(out.remembered).toEqual(out.offer)
	expect(mockMakeMessage).not.toHaveBeenCalled()
})

test('a cancel with a different callId for the same session leaves the ring untouched', async () => {
	const callId = 'f1'.repeat(16)
	const sessionId = 'f2'.repeat(16)
	const otherCallId = 'f3'.repeat(16)
	const out = await r61Run(callId, sessionId, async (offer, nowMs) => r61Line(
		// Correctly signed by the peer, but the callId is not the offer's; the session handle alone must not match.
		r61Peer, r61Peer.address.toLowerCase(), r61CancelText(offer, otherCallId, sessionId, nowMs), 'ef'.repeat(32), nowMs + 1,
	))
	expect(out.events).toEqual([])
	expect(out.rows.map(row => row.status)).not.toContain('cancelled')
	expect(out.remembered).toEqual(out.offer)
	expect(mockMakeMessage).not.toHaveBeenCalled()
})

describe('page harness: the chat thread mounted', () => {
	// Boundary stubs for jsdom gaps only, installed per test and restored after:
	// Element.scrollTo (chat.tsx:7348 scrollToBottom); URL.createObjectURL / revokeObjectURL and HTMLMediaElement play / pause
	// (voiceCallMedia.ts:595–599 the speaker unlock that accept runs; :785 resume expects play() to return a promise).
	const scrollToDescriptor = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTo')
	const createUrlDescriptor = Object.getOwnPropertyDescriptor(URL, 'createObjectURL')
	const revokeUrlDescriptor = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL')
	const playDescriptor = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'play')
	const pauseDescriptor = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'pause')
	const stubOwn = (target: object, key: string, value: unknown) => Object.defineProperty(target, key, { configurable: true, writable: true, value })
	const restoreOwn = (target: object, key: string, descriptor: PropertyDescriptor | undefined) => {
		if (descriptor) Object.defineProperty(target, key, descriptor)
		else delete (target as Record<string, unknown>)[key]
	}
	beforeEach(() => {
		stubOwn(Element.prototype, 'scrollTo', () => undefined)
		stubOwn(URL, 'createObjectURL', () => 'blob:page-harness')
		stubOwn(URL, 'revokeObjectURL', () => undefined)
		stubOwn(HTMLMediaElement.prototype, 'play', () => Promise.resolve())
		stubOwn(HTMLMediaElement.prototype, 'pause', () => undefined)
	})
	afterEach(() => {
		restoreOwn(Element.prototype, 'scrollTo', scrollToDescriptor)
		restoreOwn(URL, 'createObjectURL', createUrlDescriptor)
		restoreOwn(URL, 'revokeObjectURL', revokeUrlDescriptor)
		restoreOwn(HTMLMediaElement.prototype, 'play', playDescriptor)
		restoreOwn(HTMLMediaElement.prototype, 'pause', pauseDescriptor)
		delete mockVoiceOverrides.resolvePeer
		delete mockVoiceOverrides.create
	})

	// openRingingThread sets the page's fetch and the shell flag; each case puts both back here.
	let savedFetch: typeof globalThis.fetch
	let savedShell = false
	beforeEach(() => {
		savedFetch = globalThis.fetch
		savedShell = (globalThis as unknown as { __mockRace: { shell: boolean } }).__mockRace.shell
	})
	afterEach(() => {
		globalThis.fetch = savedFetch
		;(globalThis as unknown as { __mockRace: { shell: boolean } }).__mockRace.shell = savedShell
	})

	/** Fake controller: acceptIncoming holds until end releases it (end is the page's own end, as the real one settles the pending accept). */
	function makeFakeCall() {
		const gate: { release?: (value: null) => void } = {}
		const ctl = {
			startOutgoing: jest.fn(async () => null),
			acceptIncoming: jest.fn(() => new Promise<null>(resolve => { gate.release = resolve })),
			applyAccept: jest.fn(async () => false),
			rejectIncoming: jest.fn(async () => false),
			ringingIncoming: jest.fn(async () => false),
			timeoutIncoming: jest.fn(async () => false),
			notifyRingTimeout: jest.fn(async () => false),
			reconnect: jest.fn(async () => false),
			end: jest.fn(async (_notify?: boolean) => { gate.release?.(null) }),
			activeSessionId: null as string | null,
			activeSessionKey: null as Uint8Array | null,
		}
		return { ctl, gate, bind: undefined as ((identity: any) => boolean) | undefined }
	}

	/**
	 * Admitted offer on the list, the peer's thread opened (one row; the thread shows the ring). The returned teardown must run in finally; on a failed set-up it has already run.
	 */
	async function openRingingThread(callId: string, sessionId: string, mode: 'hold' | 'complete' = 'hold') {
		const { lookupIncomingVoiceOffer, forgetIncomingVoiceOffer, rememberedRingingV4Offers } = require('@/utils/voiceCallSession')
		const { closeBrowserVoiceCall } = require('@/services/browserVoiceCallLifecycle')
		const peer = r61Peer.address.toLowerCase()
		const nowMs = mockWire.offer.createdAt + 1000
		const now = jest.spyOn(Date, 'now').mockReturnValue(nowMs)
		const oldChats = mockRecord.profiles[0].chats
		const fake = makeFakeCall()
		mockRecord.profiles[0].chats = [{ address: peer, messages: [] }] as never[]
		;(globalThis as unknown as { __mockRace: { shell: boolean } }).__mockRace.shell = false
		mockOnChatLine = undefined
		mockVerifyOffer.mockResolvedValueOnce(true)
		globalThis.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({}) }) as Response)
		mockVoiceOverrides.resolvePeer = async () => ({ peerPgp: 'PGP-ARMOR', peerRoute: 'ROUTE-ARMOR' })
		mockVoiceOverrides.create = (opts: { bindBrowserCall?: (identity: any) => boolean }) => {
			fake.bind = opts.bindBrowserCall
			return fake.ctl
		}
		if (mode === 'complete') completeAccept(fake)
		const view = renderApp('/chat')
		const teardown = () => {
			closeBrowserVoiceCall('page_reload')
			view.unmount()
			mockRecord.profiles[0].chats = oldChats
			now.mockRestore()
			forgetIncomingVoiceOffer(callId, sessionId)
			delete mockVoiceOverrides.resolvePeer
			delete mockVoiceOverrides.create
		}
		try {
			const offer = await r61Offer(callId, sessionId)
			await waitFor(() => expect(mockOnChatLine).toBeDefined())
			const offerLine = await r61Line(r61Peer, peer, JSON.stringify(offer), 'ab'.repeat(32), nowMs)
			await act(async () => {
				mockOnChatLine?.(offerLine)
			})
			await waitFor(() => expect(lookupIncomingVoiceOffer(callId, sessionId)).toEqual(offer))
			await waitFor(() => expect(rememberedRingingV4Offers(EOA, peer).map(signal => signal.callId)).toEqual([callId]), { timeout: 4000 })
			const rowOf = () => view.container.querySelectorAll('div.max-w-\\[820px\\] button.touch-manipulation')
			await waitFor(() => expect(rowOf().length).toBe(1), { timeout: 4000 })
			await act(async () => {
				fireEvent.click(rowOf()[0])
			})
			await waitFor(() => {
				if (!screen.queryByLabelText('Record voice message')) throw new Error(`thread not mounted (no record button); body[0:1500]=${(document.body.textContent ?? '').slice(0, 1500)}`)
			}, { timeout: 4000 })
			await waitFor(() => {
				if (!screen.queryByRole('dialog', { name: 'Incoming voice call' })) throw new Error(`thread shows no ring dialog; body[0:1500]=${(document.body.textContent ?? '').slice(0, 1500)}`)
			}, { timeout: 4000 })
			return { view, offer, peer, nowMs, fake, teardown }
		} catch (error) {
			teardown()
			throw error
		}
	}

	/** Accept is pressed; the page holds in `accepting` with the controller's acceptIncoming pending. */
	async function acceptAndHold(ctx: Awaited<ReturnType<typeof openRingingThread>>) {
		await act(async () => {
			fireEvent.click(screen.getByRole('button', { name: 'Accept incoming voice call' }))
		})
		await waitFor(() => expect(ctx.fake.ctl.acceptIncoming).toHaveBeenCalledTimes(1), { timeout: 4000 })
	}

	/** The accept completes: the identity is bound the way the real controller binds it (voiceCallController.ts:302–305), then a channel is returned. */
	function completeAccept(fake: ReturnType<typeof makeFakeCall>) {
		(fake.ctl.acceptIncoming as unknown as jest.Mock).mockImplementation(async (offer: { callId: string; sessionId: string }) => {
			const bound = fake.bind?.({ eoa: EOA.toLowerCase(), callId: offer.callId, sessionId: offer.sessionId, generation: 'g1' })
			if (bound === false) return null
			return { callId: offer.callId, sessionId: 'own-sid', peerSessionId: 'peer-sid', signal: offer, sessionKey: new Uint8Array(32) }
		})
	}

	/** Accept is pressed and the page completes it: the banner is gone (incomingVoiceOffer cleared, chat.tsx:4135) and the lease is held. */
	async function acceptAndComplete(ctx: Awaited<ReturnType<typeof openRingingThread>>) {
		const { hasBrowserVoiceCall } = require('@/services/browserVoiceCallLifecycle')
		await act(async () => {
			fireEvent.click(screen.getByRole('button', { name: 'Accept incoming voice call' }))
		})
		await waitFor(() => expect(ctx.fake.ctl.acceptIncoming).toHaveBeenCalledTimes(1), { timeout: 4000 })
		await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Incoming voice call' })).toBeNull(), { timeout: 4000 })
		await waitFor(() => expect(hasBrowserVoiceCall()).toBe(true), { timeout: 4000 })
		await act(async () => {})
	}

	/** The calls whose frame is a voice_end_v1 (the page's pre-connect cancel sends it through sendMessage, arguments [peer, frame, key, nodes, opts]). */
	const voiceEndCallsSince = (from: number) => mockSendCalls.slice(from).filter(call => {
		try {
			return (JSON.parse(String(call[1])) as { type?: unknown }).type === 'voice_end_v1'
		} catch {
			return false
		}
	})

	// Accepting: the peer's verified cancel while this callee is accepting. The page owns the release (chat.tsx:4783 → 4398 → 4409), and it does not echo.
	test('accepting: the peer ends the call while the callee is accepting; the page releases the browser call and ends it without an echo (chat.tsx:4783, 4398)', async () => {
		const { hasBrowserVoiceCall } = require('@/services/browserVoiceCallLifecycle')
		const callId = 'a3'.repeat(16)
		const sessionId = 'a4'.repeat(16)
		const ctx = await openRingingThread(callId, sessionId)
		try {
			await acceptAndHold(ctx)
			expect(hasBrowserVoiceCall()).toBe(true)
			const sentBefore = mockSendCalls.length
			const deliverBefore = mockDeliverAccept.mock.calls.length
			const makeBefore = mockMakeMessage.mock.calls.length
			const cancelLine = await r61Line(r61Peer, ctx.peer, r61CancelText(ctx.offer, callId, sessionId, ctx.nowMs), 'cd'.repeat(32), ctx.nowMs + 1)
			await act(async () => {
				mockOnChatLine?.(cancelLine)
			})
			await waitFor(() => expect(hasBrowserVoiceCall()).toBe(false))
			expect(ctx.fake.ctl.end).toHaveBeenCalledTimes(1)
			expect(ctx.fake.ctl.end).toHaveBeenCalledWith(false)
			const frames = mockSendCalls.slice(sentBefore).map(call => {
				try {
					return JSON.parse(String(call[1])) as { type?: unknown }
				} catch {
					return null
				}
			})
			expect(frames.filter(frame => frame?.type === 'voice_end_v1')).toEqual([])
			expect(mockDeliverAccept.mock.calls.length).toBe(deliverBefore)
			expect(mockMakeMessage.mock.calls.length).toBe(makeBefore)
		} finally {
			ctx.teardown()
		}
	})

	// Accepting, negative control: a cancel naming another call does not end this accepting call. Its own ids, since the once-per-call claim is process-wide.
	test('accepting, negative control: a cancel naming another call leaves the accepting call alone (chat.tsx:4798)', async () => {
		const { hasBrowserVoiceCall } = require('@/services/browserVoiceCallLifecycle')
		const callId = 'b3'.repeat(16)
		const sessionId = 'b4'.repeat(16)
		const ctx = await openRingingThread(callId, sessionId)
		try {
			await acceptAndHold(ctx)
			expect(hasBrowserVoiceCall()).toBe(true)
			await act(async () => {
				window.dispatchEvent(new CustomEvent('beamio-voice-incoming-cancelled', { detail: { callId: 'a0'.repeat(16), sessionId } }))
			})
			await act(async () => {})
			expect(hasBrowserVoiceCall()).toBe(true)
			expect(ctx.fake.ctl.end).not.toHaveBeenCalled()
		} finally {
			ctx.teardown()
		}
	})

	// Connecting: the peer's cancel while this callee is connecting (accepted, channel made, not active). The connected judgment (chat.tsx:4790) applies.
	// The cancel is the window event the App emits (App.tsx:2986). 假控制器不调用 retainIncomingV4，所以 App 的 batchOfferFor 取不到留存 offer；生产经 retainedV4OfferForCall（App.tsx:2493–2494、voiceV4Inbox.ts:48–54）取得，由 voiceV4Inbox.test.ts:256 覆盖。
	test('connecting: the peer ends the call while it is connecting; the page releases the browser call and ends it without an echo (chat.tsx:4790, 4798)', async () => {
		const { hasBrowserVoiceCall, isBrowserVoiceCallActive } = require('@/services/browserVoiceCallLifecycle')
		const callId = 'a5'.repeat(16)
		const sessionId = 'a6'.repeat(16)
		const ctx = await openRingingThread(callId, sessionId, 'complete')
		try {
			await acceptAndComplete(ctx)
			expect(isBrowserVoiceCallActive(callId, sessionId)).toBe(false)
			const sentBefore = mockSendCalls.length
			await act(async () => {
				window.dispatchEvent(new CustomEvent('beamio-voice-incoming-cancelled', { detail: { callId, sessionId } }))
			})
			await waitFor(() => expect(hasBrowserVoiceCall()).toBe(false), { timeout: 4000 })
			expect(ctx.fake.ctl.end).toHaveBeenCalledTimes(1)
			expect(ctx.fake.ctl.end).toHaveBeenCalledWith(false)
			expect(voiceEndCallsSince(sentBefore)).toEqual([])
		} finally {
			ctx.teardown()
		}
	})

	// Lost before active: a connection lost before the call is active sends the pre-connect cancel from the page's own end path (chat.tsx:4518, :4559).
	test('a connection lost before the call is active sends one pre-connect cancel (chat.tsx:4518, 4559)', async () => {
		const { hasBrowserVoiceCall, acceptBrowserVoiceTerminal } = require('@/services/browserVoiceCallLifecycle')
		const callId = 'a7'.repeat(16)
		const sessionId = 'a8'.repeat(16)
		const ctx = await openRingingThread(callId, sessionId, 'complete')
		try {
			await acceptAndComplete(ctx)
			const sentBefore = mockSendCalls.length
			await act(async () => {
				acceptBrowserVoiceTerminal({ cause: 'connection_lost', eoa: EOA.toLowerCase(), callId, sessionId, generation: 'g1' } as never)
			})
			await waitFor(() => expect(hasBrowserVoiceCall()).toBe(false), { timeout: 4000 })
			await waitFor(() => expect(voiceEndCallsSince(sentBefore)).toHaveLength(1), { timeout: 4000 })
			const [call] = voiceEndCallsSince(sentBefore)
			expect(JSON.parse(String(call[1]))).toMatchObject({ type: 'voice_end_v1', callId, sessionId })
			expect(call[4]).toMatchObject({ beamioNoPush: true, pageDirect: true, recipientRouteArmored: 'ROUTE-ARMOR' })
		} finally {
			ctx.teardown()
		}
	})

	// Lost after active: the same loss after the call is active sends nothing (chat.tsx:4518 reads wasActive, not the answer).
	test('a connection lost after the call is active sends no pre-connect cancel (chat.tsx:4518)', async () => {
		const { hasBrowserVoiceCall, acceptBrowserVoiceActive, acceptBrowserVoiceTerminal } = require('@/services/browserVoiceCallLifecycle')
		const callId = 'a9'.repeat(16)
		const sessionId = 'aa'.repeat(16)
		const ctx = await openRingingThread(callId, sessionId, 'complete')
		try {
			await acceptAndComplete(ctx)
			const sentBefore = mockSendCalls.length
			await act(async () => {
				acceptBrowserVoiceActive({ eoa: EOA.toLowerCase(), callId, sessionId, generation: 'g1' } as never)
			})
			await act(async () => {
				acceptBrowserVoiceTerminal({ cause: 'connection_lost', eoa: EOA.toLowerCase(), callId, sessionId, generation: 'g1' } as never)
			})
			await waitFor(() => expect(hasBrowserVoiceCall()).toBe(false), { timeout: 4000 })
			// A due cancel would be sent within the same turn; the wait only lets such a send reach the record before it is judged absent.
			await act(async () => {
				await new Promise(resolve => setTimeout(resolve, 50))
			})
			expect(voiceEndCallsSince(sentBefore)).toEqual([])
		} finally {
			ctx.teardown()
		}
	})

	/**
	 * Harness probe: the opened chat thread shows the admitted ring. No cancel is injected here. The thread is opened from its list row; the ring banner
	 * (chat.tsx:9303, role dialog "Incoming voice call") then shows the admitted offer.
	 * The probe checks only the opened thread and its ring banner.
	 */
	test('harness 探针：打开的线程显示已准入的响铃', async () => {
		const { lookupIncomingVoiceOffer, forgetIncomingVoiceOffer, rememberedRingingV4Offers } = require('@/utils/voiceCallSession')
		const callId = '91'.repeat(16)
		const sessionId = '92'.repeat(16)
		const peer = r61Peer.address.toLowerCase()
		const nowMs = mockWire.offer.createdAt + 1000
		const now = jest.spyOn(Date, 'now').mockReturnValue(nowMs)
		const oldChats = mockRecord.profiles[0].chats
		mockRecord.profiles[0].chats = [{ address: peer, messages: [] }] as never[]
		;(globalThis as unknown as { __mockRace: { shell: boolean } }).__mockRace.shell = false
		mockOnChatLine = undefined
		mockVerifyOffer.mockResolvedValueOnce(true)
		globalThis.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({}) }) as Response)
		const view = renderApp('/chat')
		try {
			const offer = await r61Offer(callId, sessionId)
			await waitFor(() => expect(mockOnChatLine).toBeDefined())
			const offerLine = await r61Line(r61Peer, peer, JSON.stringify(offer), 'ab'.repeat(32), nowMs)
			await act(async () => {
				mockOnChatLine?.(offerLine)
			})
			await waitFor(() => expect(lookupIncomingVoiceOffer(callId, sessionId)).toEqual(offer))
			// Admitted and ringing: the thread's refresh on mount reads exactly this set (rememberedRingingV4Offers), so the banner needs it first.
			await waitFor(() => expect(rememberedRingingV4Offers(EOA, peer).map(signal => signal.callId)).toEqual([callId]), { timeout: 4000 })
			const rowOf = () => view.container.querySelectorAll('div.max-w-\\[820px\\] button.touch-manipulation')
			// Exactly one row, scoped to the list container (the footer tabs are portalled outside it).
			await waitFor(() => expect(rowOf().length).toBe(1), { timeout: 4000 })
			await act(async () => {
				fireEvent.click(rowOf()[0])
			})
			// Opening the row mounts the thread; the thread's refresh on mount shows the admitted ring (its record button is the thread's marker).
			// A miss throws with the first 1500 characters of the body text, so the failure itself shows what rendered.
			const bodyHead = () => (document.body.textContent ?? '').slice(0, 1500)
			await waitFor(() => {
				if (!screen.queryByLabelText('Record voice message')) throw new Error(`thread not mounted (no record button); body[0:1500]=${bodyHead()}`)
			}, { timeout: 4000 })
			await waitFor(() => {
				if (!screen.queryByRole('dialog', { name: 'Incoming voice call' })) throw new Error(`thread shows no ring dialog; body[0:1500]=${bodyHead()}`)
			}, { timeout: 4000 })
		} finally {
			view.unmount()
			mockRecord.profiles[0].chats = oldChats
			now.mockRestore()
			forgetIncomingVoiceOffer(callId, sessionId)
		}
	})

	// Outcome only: the ring clears through the page listener or through the refresh that follows the App's record; this case does not pin which.
	test('a verified peer cancel clears the ring of the open thread, records the call as cancelled, and sends no echo', async () => {
		const callId = '94'.repeat(16)
		const sessionId = '95'.repeat(16)
		const ctx = await openRingingThread(callId, sessionId)
		try {
			const sentBefore = mockSendCalls.length
			const deliverBefore = mockDeliverAccept.mock.calls.length
			const makeBefore = mockMakeMessage.mock.calls.length
			const cancelLine = await r61Line(r61Peer, ctx.peer, r61CancelText(ctx.offer, callId, sessionId, ctx.nowMs), 'cd'.repeat(32), ctx.nowMs + 1)
			await act(async () => {
				mockOnChatLine?.(cancelLine)
			})
			await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Incoming voice call' })).toBeNull(), { timeout: 4000 })
			await waitFor(() => expect(r61CallRows(callId).map(row => row.status)).toContain('cancelled'), { timeout: 4000 })
			expect(voiceEndCallsSince(sentBefore)).toEqual([])
			expect(mockDeliverAccept.mock.calls.length).toBe(deliverBefore)
			expect(mockMakeMessage.mock.calls.length).toBe(makeBefore)
		} finally {
			ctx.teardown()
		}
	})
})

test.each([
	['raw text', false], ['JSON wire', false], ['raw text', true], ['JSON wire', true],
] as const)('App stores ordinary armor as %s and ACKs it (retained call: %s)', async (format, hasCall) => {
	const { CoNET_Data: prior, setCoNET_Data } = require('@/utils/globals')
	const { makeMessage } = require('@/services/chatMessageMerge')
	const { retainOutgoingV4, forgetOutgoingV4 } = require('@/services/voiceV4Inbox')
	const { classifyProtectedV4 } = jest.requireActual('@/services/voiceV4Inbox')
	const signer = new ethers.Wallet('0x' + '22'.repeat(32))
	const peer = signer.address.toLowerCase()
	const now = Date.now()
	const offer = { ...mockWire.offer, from: EOA, to: peer, createdAt: now, expiresAt: now + 60_000 }
	const store = { has: jest.fn(() => false), decryptInner: jest.fn() }
	const text = '-----BEGIN PGP MESSAGE-----\nPasted ordinary text\n-----END PGP MESSAGE-----'
	const sendId = `synthetic-armored-chat-send-id-${hasCall ? 'bound' : 'unbound'}`
	const isWire = format === 'JSON wire'
	const body = isWire ? JSON.stringify({ text, sendId }) : text
	const hash = (isWire ? (hasCall ? '37' : '35') : (hasCall ? '36' : '34')).repeat(32)
	const oldChats = mockRecord.profiles[0].chats
	mockRecord.profiles[0].chats = [{ address: peer, messages: [] }] as never[]
	;(globalThis as unknown as { __mockRace: { shell: boolean } }).__mockRace.shell = false
	mockOnChatLine = undefined
	mockMakeMessage.mockReset().mockImplementation(makeMessage)
	mockHistoryAppend.mockReset().mockResolvedValue(true)
	mockMailboxAck.mockClear()
	mockReceiptAdd.mockReset().mockResolvedValue(true)
	mockDeliverAccept.mockClear()
	mockSetMessageCount.mockClear()
	mockClassifyVoice.mockReset().mockImplementation(classifyProtectedV4)
	mockProfileCommits.length = 0
	const oldFetch = globalThis.fetch
	globalThis.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({}) }) as Response)
	const view = renderApp()
	try {
		await waitFor(() => expect(mockOnChatLine).toBeDefined())
		await waitFor(() => expect(mockRenderedEoa).toBe(EOA))
		if (hasCall) expect(await retainOutgoingV4(offer, store)).toBe(true)
		const line = JSON.stringify({
			text: body, from: peer, signMessage: await signer.signMessage(body),
			timestamp: now, _beamioPgpArmorHash: hash,
		})
		await act(async () => mockOnChatLine?.(line))
		await waitFor(() => expect(mockMakeMessage).toHaveBeenCalled())
		await waitFor(() => expect(mockProfileCommits.length).toBeGreaterThan(0))
		const snapshot = JSON.parse(mockProfileCommits[mockProfileCommits.length - 1])
		const chat = snapshot[0].chats.find((row: { address: string }) => row.address === peer)
		expect(chat.messages).toMatchObject([{ text, ...(isWire ? { sendId } : {}) }])
		expect(mockSetMessageCount).toHaveBeenCalledTimes(1)
		expect(mockHistoryAppend).toHaveBeenCalledWith(expect.objectContaining({
			peer, dir: 'in', body: expect.stringContaining('Pasted ordinary text'),
		}))
		expect(mockDeliverAccept).not.toHaveBeenCalled()
		expect(store.decryptInner).not.toHaveBeenCalled()
		if (isWire) expect(mockReceiptAdd).toHaveBeenCalledWith(sendId, peer)
		else expect(mockReceiptAdd).not.toHaveBeenCalled()
		await waitFor(() => expect(mockMailboxAck.mock.calls.flat(2)).toContain(hash))
	} finally {
		view.unmount()
		mockRecord.profiles[0].chats = oldChats
		forgetOutgoingV4(offer.callId)
		setCoNET_Data(prior)
		globalThis.fetch = oldFetch
		mockClassifyVoice.mockReset()
		mockMakeMessage.mockReset()
		mockHistoryAppend.mockReset()
	}
})


test.each(['same session', 'reload', 'A→B→A'])('App mailbox-ACKs a real late accept after Forget (%s) without storing it', async (scenario) => {
	const { CoNET_Data: prior, setCoNET_Data } = require('@/utils/globals')
	const { retainOutgoingV4, forgetOutgoingV4 } = require('@/services/voiceV4Inbox')
	const { classifyProtectedV4 } = jest.requireActual('@/services/voiceV4Inbox')
	const { loadVoiceV4Recipients } = require('@/services/voiceV4RecipientKeys')
	const fixture = require('../test/voiceV4Authority.cjs').load('vectors/lifecycle/native-bridge-r5.json')
	const { armor } = require('../test/voiceV4Authority.cjs').load('fixtures/native-accept-inner.json')
	const signer = new ethers.Wallet('0x' + '22'.repeat(32))
	const peer = signer.address.toLowerCase()
	const now = Date.now()
	const offer = { ...fixture.caller.ack.result.offer, from: EOA, to: peer, expiresAt: now + 60_000 }
	const channels = new Set([offer.cv.sid, offer.cV.sid])
	const store = {
		has: (sid: string) => channels.has(sid),
		forget: (sid: string) => channels.delete(sid),
		decryptInner: jest.fn(),
	}
	const oldChats = mockRecord.profiles[0].chats
	mockRecord.profiles[0].chats = [{ address: peer, messages: [] }] as never[]
	mockOnChatLine = undefined
	mockMakeMessage.mockReset().mockImplementation(require('@/services/chatMessageMerge').makeMessage)
	mockHistoryAppend.mockReset().mockResolvedValue(true)
	mockMailboxAck.mockClear()
	mockReceiptAdd.mockReset().mockResolvedValue(true)
	mockDeliverAccept.mockClear()
	mockSetMessageCount.mockClear()
	mockClassifyVoice.mockReset().mockImplementation(classifyProtectedV4)
	mockProfileCommits.length = 0
	const oldFetch = globalThis.fetch
	globalThis.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({}) }) as Response)
	let view = renderApp()
	let releaseReloadedScope: (() => void) | undefined
	try {
		await waitFor(() => expect(mockOnChatLine).toBeDefined())
		await waitFor(() => expect(mockRenderedEoa).toBe(EOA))
		expect(await retainOutgoingV4(offer, store)).toBe(true)
		const hash = '78'.repeat(32)
		const line = JSON.stringify({
			text: armor, from: peer, signMessage: await signer.signMessage(armor),
			timestamp: now, _beamioPgpArmorHash: hash,
		})
		forgetOutgoingV4(offer.callId)
		for (const sid of channels) store.forget(sid)
		expect(channels.size).toBe(0)
		if (scenario === 'reload') {
			view.unmount()
			mockOnChatLine = undefined
			// Reload the code with an empty memory cache and leave the fake IndexedDB in place.
			jest.isolateModules(() => {
				const scope = jest.requireActual('@/services/voiceV4RecipientKeys')
				scope.switchVoiceV4RecipientAccount('')
				expect(scope.knownVoiceV4Recipients(EOA, now)).toBeUndefined()
				const inbox = jest.requireActual('@/services/voiceV4Inbox')
				mockClassifyVoice.mockImplementation(inbox.classifyProtectedV4)
				releaseReloadedScope = () => scope.switchVoiceV4RecipientAccount(undefined)
				view = renderApp()
				scope.switchVoiceV4RecipientAccount(EOA)
			})
			await waitFor(() => expect(mockOnChatLine).toBeDefined())
			await waitFor(() => expect(mockRenderedEoa).toBe(EOA))
		}
		if (scenario === 'A→B→A') {
			const bobProfiles = [{ ...mockRecord.profiles[0], keyID: peer, chats: [] }]
			await act(async () => mockSwitchProfiles(bobProfiles))
			expect(mockRenderedEoa).toBe(peer)
			expect(await loadVoiceV4Recipients(peer, now)).toEqual(new Map())
			expect(await loadVoiceV4Recipients(EOA, now)).toBeUndefined()
			await act(async () => mockSwitchProfiles(mockRecord.profiles))
			expect(mockRenderedEoa).toBe(EOA)
		}
		await act(async () => mockOnChatLine?.(line))
		await waitFor(() => expect(mockMailboxAck.mock.calls.flat(2)).toEqual([hash]))
		expect(mockMakeMessage).not.toHaveBeenCalled()
		expect(mockHistoryAppend).not.toHaveBeenCalled()
		expect(mockReceiptAdd).not.toHaveBeenCalled()
		expect(mockDeliverAccept).not.toHaveBeenCalled()
		expect(mockSetMessageCount).not.toHaveBeenCalled()
		expect(store.decryptInner).not.toHaveBeenCalled()
		expect(mockProfileCommits.length).toBeGreaterThan(0)
		expect(mockProfileCommits.every(commit => !commit.includes('BEGIN PGP MESSAGE'))).toBe(true)

		const pgp = (process as any).getBuiltinModule('module').createRequire(__filename)('openpgp')
		const { publicKey } = require('../test/voiceV4Authority.cjs').load('fixtures/test-only-pgp.json').keys[0]
		const longTerm = await pgp.readKey({ armoredKey: publicKey })
		const ordinary = await pgp.encrypt({
			message: await pgp.createMessage({ text: 'ordinary message encrypted to the long-term key' }),
			encryptionKeys: longTerm,
		})
		const sendId = 'synthetic-late-callback-control-chat'
		const wire = JSON.stringify({ text: ordinary, sendId })
		const normalHash = '79'.repeat(32)
		const normalLine = JSON.stringify({
			text: wire, from: peer, signMessage: await signer.signMessage(wire),
			timestamp: now + 1, _beamioPgpArmorHash: normalHash,
		})
		await act(async () => mockOnChatLine?.(normalLine))
		await waitFor(() => expect(mockMailboxAck.mock.calls.flat(2)).toEqual([hash, normalHash]))
		expect(mockHistoryAppend).toHaveBeenCalledTimes(1)
		expect(mockReceiptAdd).toHaveBeenCalledWith(sendId, peer)
		expect(mockSetMessageCount).toHaveBeenCalledTimes(1)
		const snapshot = JSON.parse(mockProfileCommits[mockProfileCommits.length - 1])
		const chat = snapshot[0].chats.find((row: { address: string }) => row.address === peer)
		expect(chat.messages).toMatchObject([{text: ordinary, sendId}])
	} finally {
		view.unmount()
		releaseReloadedScope?.()
		mockRecord.profiles[0].chats = oldChats
		forgetOutgoingV4(offer.callId)
		setCoNET_Data(prior)
		globalThis.fetch = oldFetch
		mockClassifyVoice.mockReset()
		mockMakeMessage.mockReset()
		mockHistoryAppend.mockReset()
	}
})

test('App rejects signed unknown voice* plaintext and still stores a voice bar', async () => {
	const { makeMessage } = require('@/services/chatMessageMerge')
	const inboundRowRecord = require('@/services/inboundRowRecord')
	const rejectSpy = jest.spyOn(inboundRowRecord, 'recordRejectedLine')
	const signer = new ethers.Wallet('0x' + '33'.repeat(32))
	const peer = signer.address.toLowerCase()
	const now = Date.now()
	const oldChats = mockRecord.profiles[0].chats
	mockRecord.profiles[0].chats = [{ address: peer, messages: [] }] as never[]
	;(globalThis as unknown as { __mockRace: { shell: boolean } }).__mockRace.shell = false
	mockOnChatLine = undefined
	mockMakeMessage.mockReset().mockImplementation(makeMessage)
	mockHistoryAppend.mockReset().mockResolvedValue(true)
	mockMailboxAck.mockClear()
	mockReceiptAdd.mockReset().mockResolvedValue(true)
	mockSetMessageCount.mockClear()
	mockClassifyVoice.mockReset().mockResolvedValue({ kind: 'chat' })
	mockProfileCommits.length = 0
	rejectSpy.mockClear()
	const oldFetch = globalThis.fetch
	globalThis.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({}) }) as Response)
	const unknownBodies = [
		JSON.stringify({ type: 'voice_call_foo_v1', callId: 'foo', sessionId: 's' }),
		JSON.stringify({ type: 'voice_end_v2', callId: 'end2', sessionId: 's2' }),
	]
	const voiceBarBody = JSON.stringify({
		sendId: 'vb-unknown-drop-control',
		from: 'me',
		text: '',
		createdAt: now + 2,
		voiceMessage: {
			type: 'voice_message_v1',
			fragmentHash: '0x' + 'ab'.repeat(32),
			key: 'k',
			iv: 'i',
			mime: 'audio/webm',
			durationMs: 900,
			sizeBytes: 32,
		},
	})
	const bodies = [...unknownBodies, voiceBarBody]
	const hashes = ['a1'.repeat(32), 'a2'.repeat(32), 'a3'.repeat(32)]
	const view = renderApp()
	try {
		await waitFor(() => expect(mockOnChatLine).toBeDefined())
		await waitFor(() => expect(mockRenderedEoa).toBe(EOA))
		const lines = await Promise.all(bodies.map(async (text, index) => JSON.stringify({
			text,
			from: peer,
			signMessage: await signer.signMessage(text),
			timestamp: now + index,
			_beamioPgpArmorHash: hashes[index],
		})))
		await act(async () => {
			for (const line of lines) mockOnChatLine?.(line)
		})
		await waitFor(() => expect(rejectSpy).toHaveBeenCalled())
		expect(rejectSpy.mock.calls.map((c: unknown[]) => c[1])).toEqual(
			expect.arrayContaining([lines[0], lines[1]]),
		)
		expect(rejectSpy.mock.calls.some((c: unknown[]) => c[1] === lines[2])).toBe(false)
		await waitFor(() => expect(mockProfileCommits.length).toBeGreaterThan(0))
		for (const snapshot of mockProfileCommits) {
			expect(snapshot).not.toContain('voice_call_foo_v1')
			expect(snapshot).not.toContain('voice_end_v2')
		}
		const snapshot = JSON.parse(mockProfileCommits[mockProfileCommits.length - 1])
		const chat = snapshot[0].chats.find((row: { address: string }) => row.address === peer)
		expect(chat).toBeTruthy()
		expect(JSON.stringify(chat.messages)).toContain('voice_message_v1')
		expect(JSON.stringify(chat.messages)).toContain('vb-unknown-drop-control')
		expect(mockSetMessageCount).toHaveBeenCalled()
	} finally {
		view.unmount()
		mockRecord.profiles[0].chats = oldChats
		globalThis.fetch = oldFetch
		rejectSpy.mockRestore()
		mockClassifyVoice.mockReset()
		mockMakeMessage.mockReset()
		mockHistoryAppend.mockReset()
	}
})
