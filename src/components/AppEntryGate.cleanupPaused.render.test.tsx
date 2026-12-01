/**
 * Real render of the gate's start. While deletion is paused a start sends no old-account cleanup, also when a marker of an earlier version is stored; the marker stays exactly as it is and none is written.
 * (The native-recovery screen is not reached by any start path in this version, so what follows a recovery answer is covered by the source check and by the unit test of that step.) SYNTHETIC values only; the
 * bridge senders are recorders.
 */
import { act, render } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import AppEntryGate from './AppEntryGate'

const mockListeners: Array<(r: { code: string; eoa?: string }) => void> = []
const mockSent: unknown[] = []
let mockPrereadAsked = 0
let mockStorage: unknown = { status: 'empty' }
let mockRecordAccount: string | null = null
jest.mock('../services/accountCleanupOld', () => ({
	ACCOUNT_CLEANUP_OLD_COMMAND: 'accountCleanupOld',
	sendAccountCleanupOld: async (...a: unknown[]) => { mockSent.push(a); return { kind: 'ok' } },
	runAccountCleanupOld: async (...a: unknown[]) => { mockSent.push(a); return { kind: 'incomplete' } },
}))
jest.mock('@/services/accountCleanupPending', () => jest.requireActual('../services/accountCleanupPending'), { virtual: true })
jest.mock('@/services/afterNativeRecovery', () => jest.requireActual('../services/afterNativeRecovery'), { virtual: true })

// The copy is the key itself, so the test reads which line is shown.
jest.mock('../locale/beamioLocale', () => ({ tu: (key: string) => key }))
jest.mock('@/locale/beamioLocale', () => ({ tu: (key: string) => key }), { virtual: true })
// The PGP notices pull in the PGP stack, which does not load under jest here (same as ShellChatUnavailableNotice.back.test.tsx).
jest.mock('./PgpRestoreFailedNotice', () => () => null)
jest.mock('./PgpFirstIdentityNotice', () => () => null)
jest.mock('../services/pgpRestore', () => ({
	getPgpRestoreFailure: () => null,
	subscribePgpRestoreFailure: () => () => undefined,
}))
jest.mock('../services/shellIdentitySource', () => ({
	getShellFirstIdentity: () => false,
	getShellIdentityPending: () => false,
	subscribeShellFirstIdentity: () => () => undefined,
	subscribeShellIdentityPending: () => () => undefined,
	setShellIdentityPending: () => undefined,
	setShellFirstIdentity: () => undefined,
	persistShellEoa: () => undefined,
	readPersistedShellEoa: jest.fn(() => ''),
}))

// The gate's own dependencies: the '@/' alias does not resolve under jest here, so each one is a virtual stub.
// The gate owns the global bar: it clears the loading flag on entry and sets it on each screen it shows.
jest.mock('@/providers/DaemonProvider', () => ({ useDaemonContext: () => ({ setIsInitialLoading: () => undefined }) }), { virtual: true })
jest.mock('@/services/beamio', () => ({
	checkStorageWithTransientRetry: async () => ({ status: 'unavailable', reason: 'native_recovery_needed' }),
	checkStorageWithStatus: async () => mockStorage,
	shellCiphertextRecordAccount: () => mockRecordAccount,
	persistPageIdbMnemonic: async () => 'verified', persistPageIdbPasscodeRecord: async () => 'verified',
	sendPendingProfileSync: jest.fn(), setPageWritePermit: () => undefined, allowRestoreWrite: () => undefined,
}), { virtual: true })
jest.mock('@/services/pendingServerSync', () => ({ registerPendingSender: jest.fn() }), { virtual: true })
jest.mock('@/services/shellRecordStore', () => ({ resumeDeferredWrite: jest.fn() }), { virtual: true })
jest.mock('@/services/nativeKeyState', () => ({ installNativeNoKeyWatcher: () => null }), { virtual: true })
jest.mock('@/services/nativeWalletEstablished', () => ({
	NATIVE_WALLET_ESTABLISHED_EVENT: 'beamio:native-wallet-established',
	announceNativeWalletEstablished: jest.fn(),
}), { virtual: true })
jest.mock('@/services/nativeFlowPending', () => ({ NATIVE_FLOW_PENDING_EVENT: 'beamio:native-flow-pending' }), { virtual: true })
jest.mock('@/services/pgpMigrationRunner', () => ({ startPgpMigrationOnce: jest.fn() }), { virtual: true })
jest.mock('@/services/shellChatCapability', () => ({ ensureShellChatState: async () => 'chat_unavailable', shellChatBlockedNow: () => true }), { virtual: true })
jest.mock('@/services/nativeChatRouteRegister', () => ({
	helloWithinWindow: () => true,
	onHelloValid: () => () => undefined,
	getCachedHello: () => undefined,
	getCachedHelloRaw: () => undefined,
	probeNativeCapabilities: jest.fn(async () => ({ answered: true, capabilities: [] })),
}), { virtual: true })
// a holder read by the mock (CRA resets jest.fn implementations between tests; a plain function is not reset)
let mockNativeAnswer: unknown = { status: 'unknown' }
// the start-up pre-read answer (spec r2.4 item 42(2)): unknown until a case sets it
let mockPrereadAnswer: unknown = { kind: 'unknown' }
jest.mock('@/services/nativeWallet', () => ({
	NATIVE_WALLET_READY_EVENT: 'beamio:native-wallet-ready',
	notifyNativeWalletReady: jest.fn(),
	publicWalletSeed: jest.fn(),
	reachNativeWallet: async () => mockNativeAnswer,
	rememberNativeEoa: jest.fn(),
}), { virtual: true })
jest.mock('@/utils/globals', () => ({ setCoNET_Data: jest.fn() }), { virtual: true })
jest.mock('@/components/PasscodeLockScreen', () => () => null, { virtual: true })
jest.mock('@/services/walletVaultEvents', () => ({ VAULT_LOCKED_EVENT: 'beamio:vault-locked' }), { virtual: true })
jest.mock('@/components/SplashScreen', () => () => null, { virtual: true })
jest.mock('@/components/EmbeddedPwaUpdateBanner', () => ({ EmbeddedPwaUpdateBanner: () => null }), { virtual: true })
jest.mock('@/pages/Home/LoadingPage', () => {
	const R = require('react')
	return () => R.createElement('div', null, 'ONBOARDING-PAGE')
}, { virtual: true })
jest.mock('@/utils/cashTreesNativeNfc', () => ({ isCashTreesNativeWebView: () => true }), { virtual: true })
jest.mock('@/utils/cashTreesNativePwaLog', () => ({ publishNativePwaLog: jest.fn() }), { virtual: true })
jest.mock('@/services/shellContext', () => ({ isShellContext: () => true }), { virtual: true })
jest.mock('@/services/shellStoreWait', () => ({ nativeStoreWaitDelayMs: () => 0, splashDeadlineAction: () => 'release' }), { virtual: true })
jest.mock('@/services/nativeRecovery', () => ({
	queryNativeWalletStatus: async () => mockNativeAnswer,
	nativeRecoveryOpen: jest.fn(),
	onNativeRecoveryResult: (listener: (r: { code: string; eoa?: string }) => void) => { mockListeners.push(listener); return () => { const i = mockListeners.indexOf(listener); if (i >= 0) mockListeners.splice(i, 1) } },
	recoveryOpenErrorKey: () => '',
	nativeRecoveryCopyKey: () => null,
	queryNativeWalletState: jest.fn(async () => ({ status: 'unknown' })),
	// 0.53.39: the start route reads passcodeStatus (walletState and hasKey) after the pre-read; the stub reports no state and no key marker
	queryNativePasscodeStatus: async () => ({ walletState: 'not_reported', hasKey: 'not_reported' }),
	// spec r2.4 item 42(2): the start-up pre-read; a plain function (CRA resets jest.fn implementations between tests)
	queryNativeMnemonicPreread: async () => { mockPrereadAsked += 1; return mockPrereadAnswer },
}), { virtual: true })
jest.mock('@/utils/ephemeralCouponClaimWallet', () => ({ ensureEphemeralWalletForCouponClaim: jest.fn() }), { virtual: true })
jest.mock('@/utils/beamioWalletReadyEvent', () => ({ BEAMIO_WALLET_READY_EVENT: 'beamio:wallet-ready', dispatchBeamioWalletReady: jest.fn() }), { virtual: true })
jest.mock('@/utils/consumerWalletGate', () => ({
	hasCompletedBeamioAccount: () => false,
	validMnemonicEoa: jest.fn(() => ''),
	// 2026-11-30: the verdict follows the mocked validMnemonicEoa (phrase present and no EOA = confirmed invalid, the earlier rule)
	mnemonicEoaVerdict: (d: any) => {
		const p = typeof d?.mnemonicPhrase === 'string' ? d.mnemonicPhrase.trim() : ''
		const e = (jest.requireMock('@/utils/consumerWalletGate') as { validMnemonicEoa: (x: unknown) => string }).validMnemonicEoa(d)
		if (e) return { kind: 'eoa', eoa: e }
		return p ? { kind: 'invalid' } : { kind: 'none' }
	},
	hasLocalPlaintextMnemonic: () => false,
	isTrustedEmptyWalletBlob: () => false,
	pageWalletRecoverNeeded: () => false,
}), { virtual: true })
// The decision is the real pure function: the test is about what the gate renders with it.
jest.mock('@/services/shellEntryDecision', () => jest.requireActual('../services/shellEntryDecision'), { virtual: true })
jest.mock('@/services/bridgeGuard', () => ({ IDENTITY_CAPABILITY_MISSING: 'identity_capability_missing' }), { virtual: true })

const EOA = '0x2222222222222222222222222222222222222222'
const MARKER = 'beamio.accountCleanupOld.pending.v1'
const OLD = JSON.stringify({ accountKey: EOA, idempotencyKey: 'synthetic-earlier', keepNewAccount: true })
const settle = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 120)) }) }
const mount = () => render(
	<MemoryRouter initialEntries={['/settings']}>
		<Routes><Route element={<AppEntryGate />}><Route path="/settings" element={<div>SETTINGS-PAGE</div>} /></Route></Routes>
	</MemoryRouter>,
)
const cleanupKeys = () => Object.keys(window.localStorage).filter((k) => k.startsWith('beamio.accountCleanupOld'))

beforeEach(() => { window.localStorage.clear(); mockSent.length = 0; mockListeners.length = 0; mockPrereadAsked = 0; mockRecordAccount = null })

for (const [label, marker] of [['a marker of an earlier version', OLD], ['no marker', null]] as const) {
	it(`a start with ${label}: nothing is sent, and the stored cleanup keys stay exactly as they were`, async () => {
		if (marker !== null) window.localStorage.setItem(MARKER, marker)
		mockStorage = { status: 'loaded', data: { profiles: [{ keyID: EOA }] } }
		const view = mount()
		await settle()
		expect(mockSent).toEqual([])
		expect(window.localStorage.getItem(MARKER)).toBe(marker)
		expect(cleanupKeys()).toEqual(marker === null ? [] : [MARKER])
		view.unmount()
	})
}
