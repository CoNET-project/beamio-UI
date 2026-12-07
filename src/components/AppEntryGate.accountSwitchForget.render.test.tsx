/**
 * Account switch without a sign-out: the home retry with a held record of another account clears that record and forgets the
 * kept native address (the held-record clear branch of AppEntryGate). Rendered for real (AppEntryGate mounted); the native bridge,
 * the page store and the sync transport are stubs. Synthetic values only: a public BIP-39 test phrase and test addresses.
 */
import { act, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import AppEntryGate from './AppEntryGate'
import { ShellChatGate } from './ShellChatUnavailableNotice'
import { setShellChatUiState } from '../services/shellChatUiState'
import { probeNativeCapabilities } from '@/services/nativeChatRouteRegister'
import { accountMarker, PWA_SYNC_FAILURE_KEY } from '@/services/pwaSyncFailureRecord'

jest.mock('../locale/beamioLocale', () => ({ tu: (key: string) => key }))
jest.mock('@/locale/beamioLocale', () => ({ tu: (key: string) => key }), { virtual: true })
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
jest.mock('@/providers/DaemonProvider', () => ({ useDaemonContext: () => ({ setIsInitialLoading: () => undefined }) }), { virtual: true })
jest.mock('@/services/beamio', () => ({ checkStorageWithTransientRetry: jest.fn(), sendPendingProfileSync: jest.fn(), setPageWritePermit: () => undefined, allowRestoreWrite: () => undefined }), { virtual: true })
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
// the empty-signal sender: recorded, never sent (the assertion is that the gate does or does not call it)
const mockEmptySignal = jest.fn()
jest.mock('@/services/pwaEmptySignal', () => ({ sendPwaEmptySignalIfExplicitEmpty: (...args: unknown[]) => mockEmptySignal(...args) }), { virtual: true })
// the native answers: walletStatus is the parsed shape the gate receives; the pre-read is a queue (the last entry repeats)
let mockNativeAnswer: unknown = { status: 'unknown' }
let mockPrereadQueue: unknown[] = [{ kind: 'unknown' }]
let mockPrereadCalls = 0
let mockForgetCalls = 0
jest.mock('@/services/nativeWallet', () => ({
	NATIVE_WALLET_READY_EVENT: 'beamio:native-wallet-ready',
	notifyNativeWalletReady: jest.fn(),
	publicWalletSeed: jest.fn(),
	reachNativeWallet: async () => mockNativeAnswer,
	rememberNativeEoa: jest.fn(),
	// the kept native address of the account: forgotten by the held-clear branch (the account changed without a sign-out)
	forgetNativeEoa: () => { mockForgetCalls += 1 },
}), { virtual: true })
// the derivation of the phrase is pinned to its test account here (the jest environment does not derive it for the gate and the sync module)
jest.mock('@/services/shellLegacyIdbInit', () => {
	const actual = jest.requireActual('@/services/shellLegacyIdbInit') as Record<string, unknown>
	return { ...actual, mnemonicEoa: (phrase: unknown) => (typeof phrase === 'string' && phrase.trim() === 'test test test test test test test test test test test junk' ? '0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266' : '') }
}, { virtual: true })
// the home's retry callback is captured here, so the test can run the held-record path exactly as the home does
const mockRetryHolder: { fn: (() => void) | null } = { fn: null }
jest.mock('@/services/shellSyncStatus', () => {
	const actual = jest.requireActual('@/services/shellSyncStatus') as Record<string, unknown>
	return { ...actual, setShellSyncRetry: (fn: (() => void) | null) => { mockRetryHolder.fn = fn } }
}, { virtual: true })
jest.mock('@/utils/globals', () => ({ setCoNET_Data: jest.fn() }), { virtual: true })
jest.mock('@/components/PasscodeLockScreen', () => () => null, { virtual: true })
jest.mock('@/services/walletVaultEvents', () => ({ VAULT_LOCKED_EVENT: 'beamio:vault-locked' }), { virtual: true })
jest.mock('@/components/SplashScreen', () => () => null, { virtual: true })
jest.mock('@/components/EmbeddedPwaUpdateBanner', () => ({ EmbeddedPwaUpdateBanner: () => null }), { virtual: true })
jest.mock('@/pages/Home/LoadingPage', () => {
	const R = require('react')
	return () => R.createElement('div', null, 'ONBOARDING-PAGE')
}, { virtual: true })
jest.mock('@/utils/cashTreesNativeNfc', () => ({ ...(jest.requireActual('@/utils/cashTreesNativeNfc') as Record<string, unknown>), isCashTreesNativeWebView: () => true }), { virtual: true })
jest.mock('@/utils/cashTreesNativePwaLog', () => ({ publishNativePwaLog: jest.fn() }), { virtual: true })
jest.mock('@/services/shellContext', () => ({ isShellContext: () => true }), { virtual: true })
jest.mock('@/services/shellStoreWait', () => ({ nativeStoreWaitDelayMs: () => 0, splashDeadlineAction: () => 'release' }), { virtual: true })
jest.mock('@/services/nativeRecovery', () => ({
	queryNativeWalletStatus: async () => mockNativeAnswer,
	nativeRecoveryOpen: jest.fn(),
	onNativeRecoveryResult: jest.fn(),
	recoveryOpenErrorKey: () => '',
	nativeRecoveryCopyKey: () => null,
	queryNativeWalletState: jest.fn(async () => ({ status: 'unknown' })),
	queryNativePasscodeStatus: async () => ({ walletState: 'not_reported', hasKey: 'not_reported' }),
	queryNativeMnemonicPreread: async () => {
		mockPrereadCalls += 1
		const i = Math.min(mockPrereadCalls - 1, mockPrereadQueue.length - 1)
		return mockPrereadQueue[i]
	},
}), { virtual: true })
jest.mock('@/utils/ephemeralCouponClaimWallet', () => ({ ensureEphemeralWalletForCouponClaim: jest.fn() }), { virtual: true })
jest.mock('@/utils/beamioWalletReadyEvent', () => ({ BEAMIO_WALLET_READY_EVENT: 'beamio:wallet-ready', dispatchBeamioWalletReady: jest.fn() }), { virtual: true })
jest.mock('@/utils/consumerWalletGate', () => ({
	// the two account predicates are the real implementations: an account record is judged by the gate's own rules
	hasCompletedBeamioAccount: (d: unknown) => (jest.requireActual('@/utils/consumerWalletGate') as { hasCompletedBeamioAccount: (x: unknown) => boolean }).hasCompletedBeamioAccount(d),
	hasValidMnemonic: (d: unknown) => (jest.requireActual('@/utils/consumerWalletGate') as { hasValidMnemonic: (x: unknown) => boolean }).hasValidMnemonic(d),
	validMnemonicEoa: jest.fn(() => ''),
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
jest.mock('@/services/shellEntryDecision', () => jest.requireActual('../services/shellEntryDecision'), { virtual: true })
jest.mock('@/services/bridgeGuard', () => ({ IDENTITY_CAPABILITY_MISSING: 'identity_capability_missing' }), { virtual: true })

function renderAt(path: string) {
	return render(
		<MemoryRouter initialEntries={[path]}>
			<Routes>
				<Route element={<AppEntryGate />}>
					<Route path="/settings" element={<div>SETTINGS-PAGE</div>} />
				</Route>
			</Routes>
		</MemoryRouter>,
	)
}

// synthetic values only: the public BIP-39 test phrase and the two Hardhat test addresses it and a second one stand for
const EOA_A = '0x70997970c51812dc3a010c7d01b50e0d17dc79c8'
const EOA_B = '0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266'
const PHRASE_B = 'test test test test test test test test test test test junk'

beforeEach(() => {
	setShellChatUiState('chat_unavailable')
	;(probeNativeCapabilities as unknown as jest.Mock).mockImplementation(async () => ({ answered: true, capabilities: ['identity.native-keys.v1', 'identity.kpresent.v1'] }))
	;(jest.requireMock('@/services/beamio') as { checkStorageWithTransientRetry: jest.Mock }).checkStorageWithTransientRetry.mockResolvedValue({ status: 'empty' })
	;(jest.requireMock('@/utils/ephemeralCouponClaimWallet') as { ensureEphemeralWalletForCouponClaim: jest.Mock }).ensureEphemeralWalletForCouponClaim.mockResolvedValue(null)
	mockPrereadCalls = 0
	mockPrereadQueue = [{ kind: 'unknown' }]
	mockNativeAnswer = { status: 'unknown' }
	mockForgetCalls = 0
	mockRetryHolder.fn = null
	localStorage.clear()
})

describe('account switch without a sign-out: the held record of another account is cleared and the kept native address is forgotten (render)', () => {
	it('the home retry with a held record of account A and a page mnemonic of account B: the record is cleared and forgetNativeEoa runs', async () => {
		localStorage.setItem(PWA_SYNC_FAILURE_KEY, JSON.stringify({ reason: 'rollback_pending', account: accountMarker(EOA_A), at: new Date().toISOString() }))
		;(jest.requireMock('@/services/beamio') as { checkStorageWithTransientRetry: jest.Mock }).checkStorageWithTransientRetry.mockResolvedValue({
			status: 'loaded',
			data: { mnemonicPhrase: PHRASE_B, profiles: [{ keyID: EOA_B }] },
		})
		;(jest.requireMock('@/utils/consumerWalletGate') as { validMnemonicEoa: jest.Mock }).validMnemonicEoa.mockImplementation(() => EOA_B)
		renderAt('/settings')
		await waitFor(() => expect(mockRetryHolder.fn).toBeTruthy(), { timeout: 8000 })
		await act(async () => { mockRetryHolder.fn?.(); await new Promise((r) => setTimeout(r, 400)) })
		await waitFor(() => expect(localStorage.getItem(PWA_SYNC_FAILURE_KEY)).toBeNull(), { timeout: 8000 })
		expect(mockForgetCalls).toBeGreaterThanOrEqual(1)
	}, 20000)
})
