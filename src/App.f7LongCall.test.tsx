/**
 * Runtime App coverage for D556 Item 6: F7 plaintext voice_end_v1 received >20 minutes into an active call
 * (past offer.expiresAt = 15 min) verifies with retainedV4OfferForCall and ends the active browser call.
 */
import { act, render, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { ethers } from 'ethers'
import { webcrypto } from 'crypto'

const mockDeepStub = (): any => new Proxy(function () {}, {
	get: (_t, k) => (k === 'then' || k === Symbol.toPrimitive ? undefined : k === '__esModule' ? true : mockDeepStub()),
	apply: () => mockDeepStub(),
	construct: () => mockDeepStub(),
})
const { TextEncoder: NodeTextEncoder, TextDecoder: NodeTextDecoder } = require('util')
Object.assign(globalThis, { TextEncoder: NodeTextEncoder, TextDecoder: NodeTextDecoder })
if (!(globalThis as { crypto?: unknown }).crypto) Object.defineProperty(globalThis, 'crypto', { value: webcrypto })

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

jest.mock('@/services/infraNodeTable', () => ({
	...jest.requireActual('@/services/infraNodeTable'),
	relayArmorIsInfrastructureNode: async () => true,
}))

let mockOnChatLine: ((raw: string) => void) | undefined
const mockLocalPriv = '0x1ab42cc412b618bdea3a599e3c9bae199ebf030895b039e9db1e30dafb12b727'
const mockEoa = new ethers.Wallet(mockLocalPriv).address.toLowerCase()
const mockPeerWallet = new ethers.Wallet('0x' + '44'.repeat(32))
const mockPeer = mockPeerWallet.address.toLowerCase()
const mockSynthPgpArmor = '-----BEGIN PGP PUBLIC KEY BLOCK-----\nsynthetic\n-----END PGP PUBLIC KEY BLOCK-----'
const mockChainInfo = {
	accountName: 'synthtag', image: '', darkTheme: false, isUSDCFaucet: false, isETHFaucet: false, firstName: '', lastName: '',
	language: 'en', currency: 'USD', tax: '0', localeCurrencyConfigured: false, initialLoading: false, exists: true,
	pgpPublicKeyID: '0xsyntheticpgpid', pgpPublicKeyArmor: mockSynthPgpArmor,
}
const mockRecord = {
	profiles: [{
		keyID: mockEoa, isPrimary: true, referrer: null, isNode: false, type: 'ethereum', webFilter: true, tokens: [],
		privateKeyArmor: mockLocalPriv,
		chats: [{ address: mockPeer, messages: [] }] as any[],
		phoneCalls: [] as any[],
	}],
	mnemonicPhrase: 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about',
	beamio: { accountName: 'synthtag' },
	isReady: true,
}

jest.mock('@/services/shellContext', () => ({ isShellContext: () => false }))
jest.mock('@/utils/cashTreesNativeNfc', () => ({
	isCashTreesNativeWebView: () => false,
	hasNativeWalletListApi: () => false,
	getCashTreesNativeNfcBridge: () => null,
	getCashTreesNativeNfcHost: () => null,
	dispatchNativeSystemCallAction: jest.fn(),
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
jest.mock('@/locale/beamioLocale', () => ({ ...jest.requireActual('@/locale/beamioLocale'), tu: (key: string) => key, useTu: () => ({ tu: (key: string) => key, locale: 'en' }) }))
jest.mock('@/providers/DaemonProvider', () => {
	const React = require('react')
	const Ctx = React.createContext(null)
	function DaemonProvider({ children }: { children: unknown }) {
		const [isInitialLoading, setIsInitialLoading] = React.useState(false)
		const [showFooter, setShowFooter] = React.useState(true)
		const [profiles, setProfiles] = React.useState([])
		const [charts, setCharts] = React.useState([])
		const seenMsgRef = React.useRef(new Set())
		const value = new Proxy({
			charts, setCharts, seenMsgRef, setMessageCount: jest.fn(), isInitialLoading, setIsInitialLoading,
			showFooter, setShowFooter, profiles, setProfiles, hasNewVersion: false, darkModle: false, messageCount: 0,
			chatSearchOpen: false, scanData: '', scanIntent: '', exchangeRates: { CAD: 1.35, USDC: 1 },
			usdcRates: { CAD: 1.35, USDC: 1 }, currencyRates: { CAD: 1.35, USDC: 1 }, currencyData: { CAD: 1.35, USDC: 1 },
		}, {
			get: (t: any, k: string) => (k in t ? t[k] : /^(set|on|handle|open|close|show|hide|toggle|reset|clear|navigate|dispatch|track|notify|register|stash|remove|add|update|refresh|load|sync|bind|push|mark)/.test(k) ? jest.fn() : /(Input|Text|Value|Link|Url|Tag|Address|Name|Code|Key|Id|Eoa|Memo|Note|Query|Search)$/.test(k) ? '' : /(s|List|Items|Records)$/.test(k) ? [] : /(rate|Rate|oracle|Oracle|price|Price|fx)/.test(k) ? {} : /(Data|Details|Snapshot|Balances|Map|Record|Cache|Status)$/.test(k) ? {} : undefined),
		})
		return React.createElement(Ctx.Provider, { value }, children)
	}
	return { DaemonProvider, useDaemonContext: () => React.useContext(Ctx) }
})
jest.mock('@/services/beamio', () => ({
	setPageWritePermit: () => undefined,
	allowRestoreWrite: () => undefined,
	endRestoreWriteWindow: () => undefined,
	...jest.requireActual('@/services/beamio'),
	checkStorageWithStatusWithTimeout: async () => ({ status: 'empty' }),
	checkStorage: () => Promise.resolve(mockRecord),
	checkStorageWithTransientRetry: () => Promise.resolve({ status: 'loaded', data: mockRecord }),
	sendPendingProfileSync: jest.fn(),
	getUserInfo: async () => mockChainInfo,
	getUserInfoLookup: async () => ({ status: 'ok', info: mockChainInfo }),
	storeSystemData: async () => undefined,
	storeSystemDataAndWait: async () => undefined,
	storeSystemDataNow: async () => true,
	ensureProfilePrivateKeyArmorFromMnemonic: (x: unknown) => x,
	readWalletRecordForOnboardingGate: async () => null,
	checkStorageWithStatus: async () => ({ status: 'empty' }),
	flushStoreSystemData: async () => undefined,
	createOrGetWallet: jest.fn(),
	resolveSigningPrivateKeyArmor: (p: any) => p?.privateKeyArmor || mockLocalPriv,
}))
jest.mock('@/services/nativeWallet', () => ({
	NATIVE_WALLET_READY_EVENT: 'beamio:native-wallet-ready',
	notifyNativeWalletReady: jest.fn(),
	publicWalletSeed: () => ({ profiles: [{ keyID: mockEoa, isPrimary: true, referrer: null, isNode: false, type: 'ethereum', webFilter: true, tokens: [] }], beamio: { accountName: 'synthtag' }, isReady: true }),
	reachNativeWallet: () => new Promise(() => {}),
	rememberNativeEoa: jest.fn(),
}))
jest.mock('@/services/nativeRecovery', () => ({
	queryNativeWalletState: async () => 'present',
	queryNativeWalletStatus: async () => ({ status: 'no_key' }),
	queryNativePasscodeStatus: async () => ({ walletState: 'present', hasKey: 'not_reported' }),
	queryNativeWalletStateSafe: async () => 'present',
}))
jest.mock('@/services/shellChatCapability', () => ({ ...jest.requireActual('@/services/shellChatCapability'), ensureShellChatState: async () => 'browser_chat', shellChatBlockedNow: () => false }))
jest.mock('@/services/nativeChatRouteRegister', () => ({ ...jest.requireActual('@/services/nativeChatRouteRegister'), probeNativeCapabilities: async () => ({ answered: true, capabilities: [] }) }))
jest.mock('@/workers/beamioTag/client', () => mockDeepStub())
jest.mock('@/workers/appDaemon/client', () => mockDeepStub())
jest.mock('@/services/chatWorkerBridge', () => new Proxy({
	__esModule: true,
	localChatMigrationState: async (): Promise<string | null> => 'none',
	isInboundLineMarked: () => false,
	inboundAckIsBrowser: () => true,
	nativeAckAfterAppendActive: () => false,
	inboundArmorHashesOf: (lines: string[]) => lines.map(line => JSON.parse(line)._beamioPgpArmorHash).filter(Boolean),
	captureInboundAckTarget: () => ({ browser: true, alreadyAcked: () => false, ackMailbox: jest.fn(), ackDisplayed: jest.fn() }),
	appendWorkerHistory: jest.fn(),
	appendWorkerHistoryAck: jest.fn(),
}, { get: (t: any, k: string) => k in t ? t[k] : mockDeepStub() }))
jest.mock('@/services/receiptOutbox', () => ({
	...jest.requireActual('@/services/receiptOutbox'),
	createReceiptOutbox: () => ({ add: jest.fn(async () => true), load: jest.fn(), kick: jest.fn(), dispose: jest.fn() }),
}))
jest.mock('@/services/argon2WorkerBridge', () => mockDeepStub())
jest.mock('@/services/chatMediaWorkerBridge', () => mockDeepStub())
jest.mock('@dicebear/core', () => ({ createAvatar: () => ({ toDataUri: () => '', toString: () => '' }) }))
jest.mock('@dicebear/collection', () => ({ funEmoji: {}, adventurer: {}, bottts: {} }))
jest.mock('../vendor/conet-chat-sdk/dist/voice-v4.js', () => {
	const actual = jest.requireActual('../vendor/conet-chat-sdk/dist/voice-v4.js')
	const { createHash } = (process as any).getBuiltinModule('module').createRequire(__filename)('crypto')
	const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex')
	return {
		...actual,
		chansDigest: (roles: string[], channels: Array<{ sid: string; key: string; wk: string; temp: string; tempPgpFpr: string; tempPgpArmor?: string; relayArmor?: string }>) =>
			sha(roles.map((r, i) => {
				const c = channels[i]
				return [
					`role:${r}`, `sid:${c.sid}`, `key:${c.key}`, `wk:${c.wk}`, `temp:${c.temp.toLowerCase()}`,
					`tempPgpFpr:${c.tempPgpFpr.toLowerCase()}`, `armorSha256:${c.tempPgpArmor ? sha(c.tempPgpArmor) : ''}`,
					`relayArmorSha256:${c.relayArmor ? sha(c.relayArmor) : ''}`,
				].join(' ')
			}).join('\n')),
	}
})
jest.mock('openpgp', () => (process as any).getBuiltinModule('module').createRequire(__filename)('openpgp'))
jest.mock('pdfjs-dist', () => mockDeepStub())
jest.mock('pdfjs-dist/legacy/build/pdf', () => mockDeepStub())
jest.mock('@/services/chat', () => new Proxy({
	initChat: async (_p: unknown, _a: unknown, setGossip?: (v: boolean) => void, _g?: boolean, onLine?: (raw: string) => void) => {
		mockOnChatLine = onLine
		setGossip?.(true)
	},
	recoverChatSigner: (text: string, proof: string) => {
		try { return require('ethers').verifyMessage(text, proof).toLowerCase() } catch { return null }
	},
	makeMessage: jest.fn(),
	dedupeChatsByAddress: (chats: unknown) => chats,
	refreshChatRoutes: async () => undefined,
	sendMessage: jest.fn(async () => true),
	retryShellChatNow: () => undefined,
}, { get: (t: any, k: string) => (k in t ? t[k] : mockDeepStub()) }), { virtual: true })
jest.mock('@/utils/ensureConetAa', () => ({ ensureConetAaForProfileAndPersist: async () => undefined }))
jest.mock('@/utils/cashTreesPushBind', () => new Proxy({ ensureNativePushBoundForWallet: () => true }, { get: (t: any, k: string) => (k in t ? t[k] : mockDeepStub()) }))
jest.mock('@/services/ownPgpPublic', () => ({ ...jest.requireActual('@/services/ownPgpPublic'), shellPgpForServerRequest: async () => null }))
jest.mock('@/components/SplashScreen', () => () => null)
jest.mock('@/components/PasscodeLockScreen', () => () => null)
jest.mock('@/components/EmbeddedPwaUpdateBanner', () => ({ EmbeddedPwaUpdateBanner: () => null }))
jest.mock('@/pages/Home/LoadingPage', () => () => null)

const App = require('./App').default
const { DaemonProvider } = require('@/providers/DaemonProvider')
const { chainIdentityRead } = require('@/services/beamio')
const { createBrowserVoiceEphemeralV4 } = require('@/services/voiceEphemeralV4')
const { createOfferV4 } = require('@/services/voiceV4Flow')
const { retainOutgoingV4, forgetOutgoingV4 } = require('@/services/voiceV4Inbox')
const { acceptBrowserVoiceActive, beginBrowserVoiceCall, bindBrowserVoiceCall, closeBrowserVoiceCall, hasBrowserVoiceCall, isBrowserVoiceCallActive } = require('@/services/browserVoiceCallLifecycle')
const { makeF7EndSignal } = require('@/utils/voiceCallSession')
const { TEST_RELAY_ARMORS: RELAYS } = require('@/services/__fixtures__/voiceRelayKeys')

test('D556 item 6: App ends an active call >20 min after offer creation when receiving plaintext F7 voice_end_v1', async () => {
	mockOnChatLine = undefined
	chainIdentityRead.read = async () => ({ status: 'ok', info: mockChainInfo } as never)
	const savedFetch = globalThis.fetch
	globalThis.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({}) }) as Response)

	const nowMs = Date.now()
	const tOffer = nowMs - 21 * 60_000 // Offer was created 21 minutes ago (offer.expiresAt expired 6 min ago).
	const localWallet = new ethers.Wallet(mockLocalPriv)
	const store = createBrowserVoiceEphemeralV4()
	const offer = await createOfferV4(
		{ address: localWallet.address, signMessage: (m: string) => localWallet.signMessage(m) },
		mockPeer,
		store,
		{ cv: RELAYS[0], cV: RELAYS[1] },
		tOffer,
	)
	expect(nowMs).toBeGreaterThan(offer.expiresAt)

	const closedEnds: unknown[] = []
	mockRecord.profiles[0].phoneCalls = [{
		callId: offer.callId, sessionId: offer.sessionId, peerAddress: mockPeer, direction: 'outgoing',
		status: 'answered', createdAt: tOffer, answeredAt: tOffer + 2_000,
	}]

	const view = render(
		<DaemonProvider>
			<MemoryRouter initialEntries={['/chat']}>
				<App />
			</MemoryRouter>
		</DaemonProvider>,
	)
	try {
		await waitFor(() => expect(mockOnChatLine).toBeDefined())
		await waitFor(async () => {
			expect(await retainOutgoingV4(offer, store, tOffer)).toBe(true)
		}, { timeout: 4000 })
		const lease = beginBrowserVoiceCall(mockEoa, { stop: () => {}, close: (end: unknown) => closedEnds.push(end) })
		expect(lease).not.toBeNull()
		expect(bindBrowserVoiceCall(lease!, { eoa: mockEoa, callId: offer.callId, sessionId: offer.sessionId, generation: offer.cv.sid })).toBe(true)
		expect(acceptBrowserVoiceActive({ eoa: mockEoa, callId: offer.callId, sessionId: offer.sessionId, generation: offer.cv.sid })).toBe(true)
		expect(isBrowserVoiceCallActive(offer.callId, offer.sessionId)).toBe(true)

		// Peer sends F7 plaintext voice_end_v1 at nowMs (21 min into call, expiresAt = nowMs + 15 min).
		const f7Text = JSON.stringify(makeF7EndSignal({ callId: offer.callId, sessionId: offer.sessionId, from: mockPeer, to: mockEoa }, nowMs))
		const f7Line = JSON.stringify({
			text: f7Text,
			from: mockPeer,
			signMessage: await mockPeerWallet.signMessage(f7Text),
			timestamp: nowMs,
			_beamioPgpArmorHash: 'f7'.repeat(16),
		})
		await act(async () => { mockOnChatLine?.(f7Line) })
		await waitFor(() => expect(hasBrowserVoiceCall()).toBe(false), { timeout: 4000 })
		expect(closedEnds).toHaveLength(1)
		expect(closedEnds[0]).toMatchObject({ cause: 'authenticated_peer_end', notifyPeer: false })
	} finally {
		closeBrowserVoiceCall('page_reload')
		forgetOutgoingV4(offer.callId)
		globalThis.fetch = savedFetch
		view.unmount()
	}
})
