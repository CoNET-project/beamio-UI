/**
 * (A + B): the shell startup race (case: no record, or a failed read). A shell whose account is not in the storage read at App's init (no record, a failed
 * read, a timeout, or a record that cannot be read) must still show the global bar once the native wallet is applied. Before the fix the
 * init set the loading flag and returned, and nothing cleared it, so the bar and its search stayed hidden. Real App and entry gate; the
 * native bridge, the storage and the chat start are replaced by stubs. SYNTHETIC values only.
 */
import { act, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
// A callable, constructible, property-returning stub for the worker modules (their methods are called at start-up).
const mockDeepStub = (): any => new Proxy(function () {}, { get: (_t, k) => (k === 'then' || k === Symbol.toPrimitive ? undefined : k === '__esModule' ? true : mockDeepStub()), apply: () => mockDeepStub(), construct: () => mockDeepStub() })
// The App is loaded after the text encoders exist (the jsdom global does not have them, and the App reads them when it loads).
const nodeUtil = require('util')
Object.assign(globalThis, { TextEncoder: nodeUtil.TextEncoder, TextDecoder: nodeUtil.TextDecoder })
const App = require('./App').default
const { DaemonProvider } = require('@/providers/DaemonProvider')

const EOA = '0x1111111111111111111111111111111111111111'
// Spec r2.5.x pre-read: a valid answer must derive its EOA from the phrase, so the phrase is the public BIP-39 test vector (SYNTHETIC).
const SAMPLE_PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
const SAMPLE_EOA = '0x9858effd232b4033e47d90003d41ec34ecaeda94'

// Controlled by each case: how the App's storage read ends, and when the native wallet arrives.
const race: { storage: 'null' | 'late-null' | 'unknown'; storageResolve?: (v: unknown) => void; nativeResolve?: (v: unknown) => void; releaseStorage?: () => void; preadAsked: number; writes: number; writeback: 'verified' | 'write_failed'; prereadAnswer: 'valid' | 'absent' } = { storage: 'null', preadAsked: 0, writes: 0, writeback: 'verified', prereadAnswer: 'valid' }
const startupLogs: string[] = []
/** The native pre-read is the real transport; the window host answers it (the App.nativeLateReply shape). A valid answer carries the phrase and its EOA. */
const VALID_ANSWER = { ok: true, result: { code: 'ok', mnemonic: SAMPLE_PHRASE, eoa: SAMPLE_EOA } }
let hostOnMessage: ((ev: unknown) => void) | null = null
function installNativeHost(): void {
	const host = {
		postMessage: (text: string) => {
			const cmd = JSON.parse(text) as { type: string; reqId: number }
			if (cmd.type !== 'nativeMnemonicPreread') return
			race.preadAsked += 1
			const answer = race.prereadAnswer === 'valid' ? VALID_ANSWER : { ok: true, result: { code: 'confirmed_missing' } }
			setTimeout(() => hostOnMessage?.({ data: JSON.stringify({ type: 'ack', reqId: cmd.reqId, ...answer }) }), 0)
		},
		get onmessage() { return hostOnMessage },
		set onmessage(fn: ((ev: unknown) => void) | null) { hostOnMessage = fn },
	}
	;(window as unknown as { BeamioShellRecord: unknown }).BeamioShellRecord = host
}

jest.mock('@/services/shellContext', () => ({ isShellContext: () => true }))
// jsdom cannot derive a wallet (its Uint8Array is another realm than ethers'); the derivation is covered in the node tests. The route is what this file checks.
jest.mock('@/services/shellSessionSigner', () => ({ ...jest.requireActual('@/services/shellSessionSigner'), holdShellSessionFromPhrase: () => ({ kind: 'ok' }) }))
jest.mock('@/services/recoveredMnemonicRecord', () => ({ ...jest.requireActual('@/services/recoveredMnemonicRecord'), checkRecoveredRecord: () => 'valid' }))
// jsdom cannot run the BIP-39 checksum (ethers Mnemonic); the word-shape check is the app's, the derivation is stubbed in the test
jest.mock('@/services/walletCredential', () => ({ ...jest.requireActual('@/services/walletCredential'), isMnemonicPhrase: (v: unknown) => typeof v === 'string' && /^[a-z]+( [a-z]+)*$/.test(v) && [12, 24].includes(v.split(' ').length) }))
jest.mock('@/utils/cashTreesNativeNfc', () => ({
	isCashTreesNativeWebView: () => true,
	getCashTreesNativeNfcBridge: () => null,
	getCashTreesNativeNfcHost: () => null,
	dispatchNativeSystemCallAction: jest.fn(),
	openExternalUrl: jest.fn(),
}))
jest.mock('@/utils/cashTreesNativePwaLog', () => ({ publishNativePwaLog: (_level: string, line: string) => startupLogs.push(line) }))

// The daemon context: a small real store with the flags the bar reads. Everything else is a no-op function.
jest.mock('@/locale/beamioLocale', () => ({ ...jest.requireActual('@/locale/beamioLocale'), tu: (key: string) => key, useTu: () => ({ tu: (key: string) => key, locale: 'en' }) }))
jest.mock('@/providers/DaemonProvider', () => {
	const React = require('react')
	const Ctx = React.createContext(null)
	function DaemonProvider({ children }: { children: unknown }) {
		const [isInitialLoading, setIsInitialLoading] = React.useState(false)
		const [showFooter, setShowFooter] = React.useState(true)
		const [profiles, setProfiles] = React.useState([])
		const value = new Proxy({ isInitialLoading, setIsInitialLoading, showFooter, setShowFooter, profiles, setProfiles, hasNewVersion: false, darkModle: false, messageCount: 0, chatSearchOpen: false, scanData: '', scanIntent: '', exchangeRates: { CAD: 1.35, USDC: 1 }, usdcRates: { CAD: 1.35, USDC: 1 }, currencyRates: { CAD: 1.35, USDC: 1 }, currencyData: { CAD: 1.35, USDC: 1 } }, {
			get: (t: any, k: string) => (k in t ? t[k] : /^(set|on|handle|open|close|show|hide|toggle|reset|clear|navigate|dispatch|track|notify|register|stash|remove|add|update|refresh|load|sync|bind|push|mark)/.test(k) ? jest.fn() : /(Input|Text|Value|Link|Url|Tag|Address|Name|Code|Key|Id|Eoa|Memo|Note|Query|Search)$/.test(k) ? '' : /(s|List|Items|Records)$/.test(k) ? [] : /(rate|Rate|oracle|Oracle|price|Price|fx)/.test(k) ? {} : /(Data|Details|Snapshot|Balances|Map|Record|Cache|Status)$/.test(k) ? {} : undefined),
		})
		return React.createElement(Ctx.Provider, { value }, children)
	}
	return { DaemonProvider, useDaemonContext: () => React.useContext(Ctx) }
})

// Storage: the App's read and the gate's read both end the same way for a case.
jest.mock('@/services/beamio', () => ({
	setPageWritePermit: () => undefined, // 0.53.44: the session write gate (AppEntryGate); stub here
	allowRestoreWrite: () => undefined,
  endRestoreWriteWindow: () => undefined,
	...jest.requireActual('@/services/beamio'),
	checkStorage: () => (race.storage === 'null' ? Promise.resolve(null) : new Promise((r) => { race.releaseStorage = () => r(null) })),
	// 0.53.39: the page copy status the pre-read path reads. 'null' is a confirmed empty page (no record); otherwise the read is unknown (jsdom has no IndexedDB).
	checkStorageWithStatusWithTimeout: async () => (race.storage === 'null' ? { status: 'empty' } : { status: 'unavailable', reason: race.storage === 'unknown' ? 'invalid_document' : 'timeout' }),
	checkStorageWithTransientRetry: () => (race.storage === 'null' ? Promise.resolve({ status: 'empty' }) : race.storage === 'unknown' ? Promise.resolve({ status: 'unavailable', reason: 'invalid_document' }) : new Promise((r) => { race.releaseStorage = () => r({ status: 'unavailable', reason: 'invalid_document' }) })),
	sendPendingProfileSync: jest.fn(),
	getUserInfo: async () => ({ accountName: 'synthtag' }),
	getUserInfoLookup: async () => ({ status: 'ok', info: { accountName: 'synthtag' } }),
	storeSystemData: async () => undefined,
	storeSystemDataAndWait: async () => true,
	// the pre-read write-back (page IndexedDB, read back): its result is controlled so failed verification cannot be treated as an entry
	persistPageIdbMnemonic: async () => { race.writes += 1; return race.writeback },
	readStoredRecordForVerify: async () => ({ mnemonicPhrase: SAMPLE_PHRASE }),
	ensureProfilePrivateKeyArmorFromMnemonic: (x: unknown) => x,
	bootstrapProfileLocaleCurrencyIfUnset: async (x: unknown) => x,
	readWalletRecordForOnboardingGate: async () => null,
	checkStorageWithStatus: async () => ({ status: 'empty' }),
	postBeamio: async () => true,
	createOrGetWallet: jest.fn(),
	resolveSigningPrivateKeyArmor: () => '',
}))
jest.mock('@/services/nativeWallet', () => ({
	NATIVE_WALLET_READY_EVENT: 'beamio:native-wallet-ready',
	notifyNativeWalletReady: jest.fn(),
	publicWalletSeed: () => ({ profiles: [{ keyID: '0x1111111111111111111111111111111111111111', isPrimary: true, referrer: null, isNode: false, type: 'ethereum', webFilter: true, tokens: [] }], beamio: { accountName: 'synthtag' }, isReady: true }),
	reachNativeWallet: () => new Promise((r) => { race.nativeResolve = r }),
	rememberNativeEoa: jest.fn(),
}))
jest.mock('@/services/nativeRecovery', () => ({
	nativeRecoveryOpen: jest.fn(),
	onNativeRecoveryResult: jest.fn(),
	recoveryOpenErrorKey: () => '',
	nativeRecoveryCopyKey: () => null,
	queryNativeWalletState: async () => 'present',
	queryNativeWalletStatus: async () => ({ status: 'no_key' }), // 0.53.39 stub: the start route reads walletStatus
	queryNativePasscodeStatus: async () => ({ walletState: await (async () => 'present')(), hasKey: 'not_reported' as const }),
	queryNativeWalletStateSafe: async () => 'present',
	// the real pre-read (its transport and inner timeouts); the native answer comes from the window host
	queryNativeMnemonicPreread: (...a: unknown[]) => (jest.requireActual('@/services/nativeRecovery') as { queryNativeMnemonicPreread: (...x: unknown[]) => unknown }).queryNativeMnemonicPreread(...a),
}))
jest.mock('@/services/shellChatCapability', () => ({ ...jest.requireActual('@/services/shellChatCapability'), ensureShellChatState: async () => 'native_chat', shellChatBlockedNow: () => false }))
jest.mock('@/services/nativeChatRouteRegister', () => ({ ...jest.requireActual('@/services/nativeChatRouteRegister'), probeNativeCapabilities: async () => ({ answered: true, capabilities: ['identity.native-keys.v1'] }) }))
// Modules that build a worker from import.meta (not loadable under jest here): every export is an inert stub.
jest.mock('@/workers/beamioTag/client', () => mockDeepStub())
jest.mock('@/workers/appDaemon/client', () => mockDeepStub())
jest.mock('@/services/chatWorkerBridge', () => mockDeepStub())
jest.mock('@/services/argon2WorkerBridge', () => mockDeepStub())
jest.mock('@/services/chatMediaWorkerBridge', () => mockDeepStub())
jest.mock('@dicebear/core', () => ({ createAvatar: () => ({ toDataUri: () => '', toString: () => '' }) }))
jest.mock('@dicebear/collection', () => ({ funEmoji: {}, adventurer: {}, bottts: {} }))
jest.mock('openpgp', () => mockDeepStub())
jest.mock('pdfjs-dist', () => mockDeepStub())
jest.mock('pdfjs-dist/legacy/build/pdf', () => mockDeepStub())
const mockChatStarts: unknown[] = []
const mockAaEnsures: unknown[] = []
const mockPushBinds: unknown[] = []
jest.mock('@/services/chat', () => new Proxy({ initChat: async () => { mockChatStarts.push(1) }, retryShellChatNow: () => undefined }, { get: (t: any, k: string) => (k in t ? t[k] : mockDeepStub()) }), { virtual: true })
jest.mock('@/utils/ensureConetAa', () => ({ ensureConetAaForProfileAndPersist: (...a: unknown[]) => { mockAaEnsures.push(a); return Promise.resolve() } }))
jest.mock('@/utils/cashTreesPushBind', () => new Proxy({ ensureNativePushBoundForWallet: (...a: unknown[]) => { mockPushBinds.push(a); return true } }, { get: (t: any, k: string) => (k in t ? t[k] : mockDeepStub()) }))
jest.mock('@/components/SplashScreen', () => () => null)
jest.mock('@/components/PasscodeLockScreen', () => () => null)
jest.mock('@/components/EmbeddedPwaUpdateBanner', () => ({ EmbeddedPwaUpdateBanner: () => null }))
jest.mock('@/pages/Home/LoadingPage', () => () => null)

function renderApp() {
	installNativeHost()
	jest.spyOn(require('ethers').Wallet, 'fromPhrase').mockReturnValue({ address: SAMPLE_EOA } as never)
	return render(
		<DaemonProvider>
			<MemoryRouter initialEntries={['/home']}>
				<App />
			</MemoryRouter>
		</DaemonProvider>,
	)
}

describe('A+B: no record, or a failed read (the read ends empty before the native wallet arrives)', () => {
	beforeEach(() => {
		race.storage = 'null'
		race.preadAsked = 0
		race.writes = 0
		race.writeback = 'verified'
		race.prereadAnswer = 'valid'
		mockChatStarts.length = 0
		mockAaEnsures.length = 0
		mockPushBinds.length = 0
		startupLogs.length = 0
	})
	it('an unreadable page record gets one native pre-read; a valid native phrase follows verified account-bound adoption', async () => {
		race.storage = 'unknown'
		race.writeback = 'verified'
		race.preadAsked = 0
		race.writes = 0
		renderApp()
		await waitFor(() => expect(race.preadAsked).toBe(1), { timeout: 3000 })
		await waitFor(() => expect(screen.getByRole('button', { name: 'search' })).toBeTruthy(), { timeout: 3000 })
		expect(race.writes).toBe(1)
		expect(mockChatStarts.length).toBe(1)
		expect(startupLogs.some((line) => line.includes('native mnemonic pre-read valid'))).toBe(true)
	})

	it('an unreadable page record plus native confirmed_missing enters onboarding without treating the page as empty or writing', async () => {
		race.storage = 'unknown'
		race.prereadAnswer = 'absent'
		race.preadAsked = 0
		race.writes = 0
		renderApp()
		await waitFor(() => expect(race.preadAsked).toBe(1), { timeout: 3000 })
		await waitFor(() => expect(startupLogs.some((line) => line.includes('final_route=onboarding'))).toBe(true), { timeout: 3000 })
		expect(startupLogs.some((line) => line.includes('page read unavailable (invalid_document); native explicitly confirmed no usable wallet'))).toBe(true)
		expect(race.writes).toBe(0)
	})

})
