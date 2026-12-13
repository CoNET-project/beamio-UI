/**
 * Runtime App coverage for D556 Item 3 (A1-1): incoming V4 offer relay public key check in App.addNewMessage (App.tsx:2755).
 * When either cv/cV relayArmor fails infraNodeTable check, the browser callee does not ring, does not remember the offer,
 * writes the declined call row, and sends `declined` with NoPush, deduplicated by callId. Synthetic identities & test-only relay keys.
 */
import { act, render, screen, waitFor } from '@testing-library/react'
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

const mockInfraCheck = jest.fn<Promise<boolean>, [string]>(async () => true)
const mockTrustedRoute = jest.fn(async () => ({
	ok: true,
	publicArmored: 'PEER-PGP',
	routersArmoreds: 'ROUTE-ARMOR',
	fingerprint: 'fp',
	refreshed: { ok: true, changed: false, publicArmored: 'PEER-PGP', routersArmoreds: 'ROUTE-ARMOR', fingerprint: 'fp', fingerprintChanged: false, encryptionFingerprint: 'enc' },
} as any))
jest.mock('@/services/infraNodeTable', () => ({
	...jest.requireActual('@/services/infraNodeTable'),
	relayArmorIsInfrastructureNode: (armor: string) => mockInfraCheck(armor),
}))
jest.mock('@/utils/recipientPublicKey', () => ({
	...jest.requireActual('@/utils/recipientPublicKey'),
	resolveTrustedRoute: (...args: unknown[]) => (mockTrustedRoute as any)(...args),
}))

const mockSendCalls: unknown[][] = []
let mockOnChatLine: ((raw: string) => void) | undefined
let mockOwnMailboxRouteArmor = ''
const mockMailboxAck = jest.fn()
const mockHistoryAppend = jest.fn()
const mockSetMessageCount = jest.fn()
const mockMakeMessage = jest.fn()

const mockLocalPriv = '0x1ab42cc412b618bdea3a599e3c9bae199ebf030895b039e9db1e30dafb12b727'
const mockEoa = new ethers.Wallet(mockLocalPriv).address.toLowerCase()
const mockPeerWallet = new ethers.Wallet('0x' + '33'.repeat(32))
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
			charts, setCharts, seenMsgRef, setMessageCount: mockSetMessageCount, isInitialLoading, setIsInitialLoading,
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
	captureInboundAckTarget: () => ({ browser: true, alreadyAcked: () => false, ackMailbox: mockMailboxAck, ackDisplayed: jest.fn() }),
	appendWorkerHistory: (...args: unknown[]) => mockHistoryAppend(...args),
	appendWorkerHistoryAck: (...args: unknown[]) => mockHistoryAppend(...args),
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
	makeMessage: (...args: unknown[]) => mockMakeMessage(...args),
	dedupeChatsByAddress: (chats: unknown) => chats,
	refreshChatRoutes: async () => undefined,
	sendMessage: (...args: unknown[]) => { mockSendCalls.push(args); return Promise.resolve(true) },
	getOwnMailboxRouteArmor: () => mockOwnMailboxRouteArmor,
	getVerifiedOwnMailbox: () => (mockOwnMailboxRouteArmor ? { routeKeyID: '', routeArmor: mockOwnMailboxRouteArmor, verifiedAt: Date.now() } : null),
	retryShellChatNow: () => undefined,
}, { get: (t: any, k: string) => (k in t ? t[k] : mockDeepStub()) }), { virtual: true })
jest.mock('@/services/voiceCallController', () => {
	const actual = jest.requireActual('@/services/voiceCallController')
	return {
		...actual,
		resolvePeerVoiceMaterialAsync: async () => ({ peerPgp: 'PEER-PGP', peerRoute: 'ROUTE-ARMOR' }),
	}
})
jest.mock('@/services/voiceV4Flow', () => ({
	...jest.requireActual('@/services/voiceV4Flow'),
	encryptForPeerTemporary: async (_ch: unknown, text: string) => text,
}))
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
const { lookupIncomingVoiceOffer, forgetIncomingVoiceOffer, rememberedRingingV4Offers } = require('@/utils/voiceCallSession')
const { TEST_RELAY_ARMORS: RELAYS } = require('@/services/__fixtures__/voiceRelayKeys')

function renderApp() {
	return render(
		<DaemonProvider>
			<MemoryRouter initialEntries={['/chat']}>
				<App />
			</MemoryRouter>
		</DaemonProvider>,
	)
}

async function signedOfferLine(offer: Record<string, unknown>, timestamp: number, hash: string): Promise<string> {
	const text = JSON.stringify(offer)
	return JSON.stringify({ text, from: mockPeer, signMessage: await mockPeerWallet.signMessage(text), timestamp, _beamioPgpArmorHash: hash })
}

async function buildSignedOffer(callId: string, sessionId: string, nowMs: number) {
	const store = createBrowserVoiceEphemeralV4()
	const base = await createOfferV4(
		{ address: mockPeerWallet.address, signMessage: (m: string) => mockPeerWallet.signMessage(m) },
		mockEoa,
		store,
		{ cv: RELAYS[0], cV: RELAYS[1] },
		nowMs,
	)
	const voiceV4 = require('../vendor/conet-chat-sdk/dist/voice-v4.js')
	const { signVoiceAuth } = require('../vendor/conet-chat-sdk/dist/voice-v3.js')
	const signer = { address: mockPeerWallet.address, signMessage: (m: string) => mockPeerWallet.signMessage(m) }
	const cv = { ...base.cv, auth: await signVoiceAuth(signer, { callId, sessionId, channel: 'cv', temp: base.cv.temp, tempPgpFpr: base.cv.tempPgpFpr, validUntil: base.expiresAt }) }
	const cV = { ...base.cV, auth: await signVoiceAuth(signer, { callId, sessionId, channel: 'cV', temp: base.cV.temp, tempPgpFpr: base.cV.tempPgpFpr, validUntil: base.expiresAt }) }
	const unsigned: any = { ...base, callId, sessionId, cv, cV }
	delete unsigned.sig
	const chansDigest = voiceV4.chansDigest(['cv', 'cV'], [cv, cV])
	return { ...unsigned, sig: await mockPeerWallet.signMessage(voiceV4.offerV4Text({ ...unsigned, chansDigest })) }
}

describe('App incoming offer relay key check (Item 3)', () => {
	let savedFetch: typeof globalThis.fetch
	beforeEach(() => {
		mockSendCalls.length = 0
		mockOwnMailboxRouteArmor = ''
		mockTrustedRoute.mockClear()
		mockTrustedRoute.mockResolvedValue({
			ok: true,
			publicArmored: 'PEER-PGP',
			routersArmoreds: 'ROUTE-ARMOR',
			fingerprint: 'fp',
			refreshed: { ok: true, changed: false, publicArmored: 'PEER-PGP', routersArmoreds: 'ROUTE-ARMOR', fingerprint: 'fp', fingerprintChanged: false, encryptionFingerprint: 'enc' },
		} as any)
		mockOnChatLine = undefined
		mockRecord.profiles[0].phoneCalls = []
		mockRecord.profiles[0].chats = [{ address: mockPeer, messages: [] }]
		chainIdentityRead.read = async () => ({ status: 'ok', info: mockChainInfo } as never)
		savedFetch = globalThis.fetch
		globalThis.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({}) }) as Response)
	})
	afterEach(() => {
		globalThis.fetch = savedFetch
		jest.restoreAllMocks()
	})

	test('relay check failure: does not ring, writes declined row, sends declined once per callId with NoPush', async () => {
		mockInfraCheck.mockResolvedValue(false)
		const callId = 'f1'.repeat(16)
		const session1 = 'f2'.repeat(16)
		const session2 = 'f3'.repeat(16)
		const nowMs = Date.now()
		const offer1 = await buildSignedOffer(callId, session1, nowMs)
		const offer2 = await buildSignedOffer(callId, session2, nowMs + 100)
		const view = renderApp()
		try {
			await waitFor(() => expect(mockOnChatLine).toBeDefined())
			await act(async () => { mockOnChatLine?.(await signedOfferLine(offer1, nowMs + 10, 'h1'.repeat(16))) })
			await waitFor(() => expect(mockSendCalls.length).toBe(1), { timeout: 4000 })
			await act(async () => { await new Promise(r => setTimeout(r, 80)) })
			const voiceSessionMod = require('@/utils/voiceCallSession')
			const spyAdmit = jest.spyOn(voiceSessionMod, 'admitIncomingVoiceOffer')
			const checksAfterFirst = mockInfraCheck.mock.calls.length
			await act(async () => { mockOnChatLine?.(await signedOfferLine(offer2, nowMs + 110, 'h2'.repeat(16))) })
			await waitFor(() => expect(spyAdmit).toHaveBeenCalledTimes(1), { timeout: 4000 })
			await act(async () => { await new Promise(r => setTimeout(r, 80)) })
			expect(mockInfraCheck.mock.calls.length).toBe(checksAfterFirst)
			expect(lookupIncomingVoiceOffer(callId, session1)).toBeNull()
			expect(rememberedRingingV4Offers(mockEoa, mockPeer)).toEqual([])
			expect(screen.queryByRole('dialog', { name: 'Incoming voice call' })).toBeNull()
			expect(mockRecord.profiles[0].phoneCalls.filter((c: any) => c.callId === callId && c.status === 'declined')).toHaveLength(1)
			expect(mockSendCalls).toHaveLength(1)
			const [, text, , , sendOpts] = mockSendCalls[0]
			expect(JSON.parse(String(text))).toMatchObject({ type: 'voice_call_reject_v1', reason: 'declined', callId, to: mockPeer })
			expect(sendOpts).toMatchObject({ beamioNoPush: true })
		} finally {
			forgetIncomingVoiceOffer(callId, session1)
			forgetIncomingVoiceOffer(callId, session2)
			view.unmount()
		}
	})

	test('relay check pass: remembers offer, lets call ring, sends no declined', async () => {
		mockInfraCheck.mockResolvedValue(true)
		const callId = 'f4'.repeat(16)
		const sessionId = 'f5'.repeat(16)
		const nowMs = Date.now()
		const offer = await buildSignedOffer(callId, sessionId, nowMs)
		const view = renderApp()
		try {
			await waitFor(() => expect(mockOnChatLine).toBeDefined())
			await act(async () => { mockOnChatLine?.(await signedOfferLine(offer, nowMs + 10, 'h3'.repeat(16))) })
			await waitFor(() => expect(lookupIncomingVoiceOffer(callId, sessionId)).toEqual(offer), { timeout: 4000 })
			expect(rememberedRingingV4Offers(mockEoa, mockPeer).map((s: any) => s.callId)).toEqual([callId])
			expect(mockSendCalls.filter(c => { try { return JSON.parse(String(c[1])).type === 'voice_call_reject_v1' } catch { return false } })).toEqual([])
		} finally {
			forgetIncomingVoiceOffer(callId, sessionId)
			view.unmount()
		}
	})

	test('missing relayArmor or invalid signature is dropped silently (no ring, no declined)', async () => {
		mockInfraCheck.mockResolvedValue(false)
		const callId = 'f6'.repeat(16)
		const sessionId = 'f7'.repeat(16)
		const nowMs = Date.now()
		const offer = await buildSignedOffer(callId, sessionId, nowMs)
		const broken = { ...offer, cv: { ...offer.cv } }
		delete (broken.cv as any).relayArmor
		const view = renderApp()
		try {
			await waitFor(() => expect(mockOnChatLine).toBeDefined())
			await act(async () => { mockOnChatLine?.(await signedOfferLine(broken, nowMs + 10, 'h4'.repeat(16))) })
			await act(async () => { await new Promise(r => setTimeout(r, 80)) })
			expect(lookupIncomingVoiceOffer(callId, sessionId)).toBeNull()
			expect(mockSendCalls).toHaveLength(0)
			expect(mockRecord.profiles[0].phoneCalls).toEqual([])
		} finally {
			forgetIncomingVoiceOffer(callId, sessionId)
			view.unmount()
		}
	})

	test('offer relay matching peer mailbox armor is declined even when infra check returns true', async () => {
		mockInfraCheck.mockResolvedValue(true)
		mockTrustedRoute.mockResolvedValue({
			ok: true,
			publicArmored: 'PEER-PGP',
			routersArmoreds: RELAYS[0],
			fingerprint: 'fp',
			refreshed: { ok: true, changed: false, publicArmored: 'PEER-PGP', routersArmoreds: RELAYS[0], fingerprint: 'fp', fingerprintChanged: false, encryptionFingerprint: 'enc' },
		} as any)
		const callId = 'f8'.repeat(16)
		const sessionId = 'f9'.repeat(16)
		const nowMs = Date.now()
		const offer = await buildSignedOffer(callId, sessionId, nowMs)
		const view = renderApp()
		try {
			await waitFor(() => expect(mockOnChatLine).toBeDefined())
			await act(async () => { mockOnChatLine?.(await signedOfferLine(offer, nowMs + 10, 'h5'.repeat(16))) })
			await waitFor(() => expect(mockSendCalls.length).toBe(1), { timeout: 4000 })
			expect(lookupIncomingVoiceOffer(callId, sessionId)).toBeNull()
			expect(rememberedRingingV4Offers(mockEoa, mockPeer)).toEqual([])
			expect(mockRecord.profiles[0].phoneCalls.filter((c: any) => c.callId === callId && c.status === 'declined')).toHaveLength(1)
			expect(JSON.parse(String(mockSendCalls[0][1]))).toMatchObject({ type: 'voice_call_reject_v1', reason: 'declined', callId, to: mockPeer })
		} finally {
			forgetIncomingVoiceOffer(callId, sessionId)
			view.unmount()
		}
	})

	test('offer relay matching own mailbox armor is declined even when infra check returns true', async () => {
		mockInfraCheck.mockResolvedValue(true)
		mockOwnMailboxRouteArmor = RELAYS[1]
		const callId = 'fa'.repeat(16)
		const sessionId = 'fb'.repeat(16)
		const nowMs = Date.now()
		const offer = await buildSignedOffer(callId, sessionId, nowMs)
		const view = renderApp()
		try {
			await waitFor(() => expect(mockOnChatLine).toBeDefined())
			await act(async () => { mockOnChatLine?.(await signedOfferLine(offer, nowMs + 10, 'h6'.repeat(16))) })
			await waitFor(() => expect(mockSendCalls.length).toBe(1), { timeout: 4000 })
			expect(lookupIncomingVoiceOffer(callId, sessionId)).toBeNull()
			expect(rememberedRingingV4Offers(mockEoa, mockPeer)).toEqual([])
			expect(mockRecord.profiles[0].phoneCalls.filter((c: any) => c.callId === callId && c.status === 'declined')).toHaveLength(1)
			expect(JSON.parse(String(mockSendCalls[0][1]))).toMatchObject({ type: 'voice_call_reject_v1', reason: 'declined', callId, to: mockPeer })
		} finally {
			forgetIncomingVoiceOffer(callId, sessionId)
			view.unmount()
		}
	})
})
