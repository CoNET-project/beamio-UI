/**
 * Item 7 (PM r3, 2026-12-04): the gateway flow of the cold-start unreadable class, rendered for real (AppEntryGate mounted).
 * Only the native bridge, the page store and the loading screen are stubs. Synthetic values only; nothing is written.
 *
 * Cases: the explicit G1 unreadable with a checked category goes to the onboarding; the same without a category, with
 * mnemonic_unverified, or with a passcode answer waits; and the start/confirmation race (start reads absent, confirmation reads
 * read_error + unreadable) sends no explicit-empty signal, while a confirmed absence still does (positive control).
 */
import { act, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import AppEntryGate from './AppEntryGate'
import { ShellChatGate } from './ShellChatUnavailableNotice'
import { setShellChatUiState } from '../services/shellChatUiState'
import { probeNativeCapabilities } from '@/services/nativeChatRouteRegister'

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
					<Route path="/Chat" element={<ShellChatGate><div>CHAT-PAGE</div></ShellChatGate>} />
				</Route>
			</Routes>
		</MemoryRouter>,
	)
}

const CAPS = ['identity.native-keys.v1', 'identity.kpresent.v1']
const UNREADABLE_WITH_CATEGORY = { status: 'not_ready', notReadyReason: 'unreadable', unreadableExplicit: true, reasonCategory: 'record_unreadable' }

beforeEach(() => {
	setShellChatUiState('chat_unavailable')
	;(probeNativeCapabilities as unknown as jest.Mock).mockImplementation(async () => ({ answered: true, capabilities: CAPS }))
	;(jest.requireMock('@/services/beamio') as { checkStorageWithTransientRetry: jest.Mock }).checkStorageWithTransientRetry.mockResolvedValue({ status: 'empty' })
	mockEmptySignal.mockClear()
	// the real coupon-claim provision is async (a Promise, null when nothing is provisioned). craco sets resetMocks, so the
	// implementation is set here per test; a bare jest.fn() returned undefined and the gate's .catch threw into the read_error path.
	;(jest.requireMock('@/utils/ephemeralCouponClaimWallet') as { ensureEphemeralWalletForCouponClaim: jest.Mock }).ensureEphemeralWalletForCouponClaim.mockResolvedValue(null)
	mockPrereadCalls = 0
	mockPrereadQueue = [{ kind: 'unknown' }]
	mockNativeAnswer = { status: 'unknown' }
})

afterEach(() => {
	const probe = probeNativeCapabilities as unknown as jest.Mock
	probe.mockReset()
	probe.mockImplementation(async () => ({ answered: true, capabilities: [] }))
})

describe('item 7 r3 gateway: the cold-start unreadable class goes to the onboarding only with an explicit unreadable and a checked category', () => {
	it('positive: read_error + explicit unreadable with a category, page empty: the onboarding, and no explicit-empty signal', async () => {
		mockPrereadQueue = [{ kind: 'unknown', reason: 'read_error' }]
		mockNativeAnswer = UNREADABLE_WITH_CATEGORY
		renderAt('/settings')
		expect(await screen.findByText('ONBOARDING-PAGE', undefined, { timeout: 8000 })).toBeTruthy()
		// the signal, if any, is sent after the route: let the gate settle before the negative assertion
		await act(async () => { await new Promise((r) => setTimeout(r, 300)) })
		expect(mockEmptySignal).not.toHaveBeenCalled()
	}, 15000)

	it('explicit unreadable WITHOUT a category: the startup wait, no onboarding', async () => {
		mockPrereadQueue = [{ kind: 'unknown', reason: 'read_error' }]
		mockNativeAnswer = { status: 'not_ready', notReadyReason: 'unreadable', unreadableExplicit: true }
		renderAt('/settings')
		await act(async () => { await new Promise((r) => setTimeout(r, 1800)) })
		expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
		expect(mockEmptySignal).not.toHaveBeenCalled()
	}, 15000)

	it('a normalised unreadable (no explicit field, a reason present): the startup wait, no onboarding (R-29 is not an unreadable answer)', async () => {
		mockPrereadQueue = [{ kind: 'unknown', reason: 'read_error' }]
		mockNativeAnswer = { status: 'not_ready', notReadyReason: 'unreadable' }
		renderAt('/settings')
		await act(async () => { await new Promise((r) => setTimeout(r, 1800)) })
		expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
	}, 15000)

	it('a normalised answer that carries a category but no explicit field: the startup wait (R-29: only the raw unreadable is explicit)', async () => {
		mockPrereadQueue = [{ kind: 'unknown', reason: 'read_error' }]
		mockNativeAnswer = { status: 'not_ready', notReadyReason: 'unreadable', reasonCategory: 'record_unreadable' }
		renderAt('/settings')
		await act(async () => { await new Promise((r) => setTimeout(r, 1800)) })
		expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
		expect(mockEmptySignal).not.toHaveBeenCalled()
	}, 15000)

	it('reason mnemonic_unverified: the startup wait, never the onboarding (passcode-lock category)', async () => {
		mockPrereadQueue = [{ kind: 'unknown', reason: 'read_error' }]
		mockNativeAnswer = { status: 'not_ready', notReadyReason: 'unreadable', unreadableExplicit: true, reasonCategory: 'mnemonic_unverified' }
		renderAt('/settings')
		await act(async () => { await new Promise((r) => setTimeout(r, 1800)) })
		expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
		expect(mockEmptySignal).not.toHaveBeenCalled()
	}, 15000)

	it('a passcode answer (passcode_not_provided): the startup wait, never the onboarding', async () => {
		mockPrereadQueue = [{ kind: 'unknown', reason: 'read_error' }]
		mockNativeAnswer = { status: 'not_ready', notReadyReason: 'passcode_not_provided' }
		renderAt('/settings')
		await act(async () => { await new Promise((r) => setTimeout(r, 1800)) })
		expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
	}, 15000)
})

describe('item 7 r3 F2: the start/confirmation race never sends an explicit-empty signal on an unreadable proceed', () => {
	it('start reads absent, the confirmation reads read_error + explicit unreadable: the onboarding opens and no signal is sent', async () => {
		mockPrereadQueue = [{ kind: 'absent' }, { kind: 'unknown', reason: 'read_error' }]
		mockNativeAnswer = UNREADABLE_WITH_CATEGORY
		renderAt('/settings')
		expect(await screen.findByText('ONBOARDING-PAGE', undefined, { timeout: 8000 })).toBeTruthy()
		expect(mockPrereadCalls).toBeGreaterThanOrEqual(2)
		await act(async () => { await new Promise((r) => setTimeout(r, 300)) })
		expect(mockEmptySignal).not.toHaveBeenCalled()
	}, 15000)

	it('positive control: start reads absent, the confirmation reads no_key: the onboarding opens and the explicit-empty signal IS sent', async () => {
		mockPrereadQueue = [{ kind: 'absent' }]
		mockNativeAnswer = { status: 'no_key' }
		renderAt('/settings')
		expect(await screen.findByText('ONBOARDING-PAGE', undefined, { timeout: 8000 })).toBeTruthy()
		await waitFor(() => expect(mockEmptySignal).toHaveBeenCalled(), { timeout: 3000 })
	}, 15000)
})

/**
 * Regression (pins the current routes, no code change): a shell with no native mnemonic and a page account record
 * (keyID and accountName, no mnemonic) goes to the onboarding and keeps the record on the new shell, and waits on the old shell;
 * it never opens the home. A new shell whose pre-read is absent and whose walletStatus is unlocked is held by the explicit hold.
 */
describe('regression: a shell with no native mnemonic and a page account record never opens the home', () => {
	const ACCOUNT_RECORD = { profiles: [{ keyID: '0x' + '11'.repeat(20) }], beamio: { accountName: 'alice' } }
	const logLines = (): string[] =>
		(jest.requireMock('@/utils/cashTreesNativePwaLog') as { publishNativePwaLog: jest.Mock }).publishNativePwaLog.mock.calls.map((c) => String(c[1]))

	beforeEach(() => {
		;(jest.requireMock('@/services/beamio') as { checkStorageWithTransientRetry: jest.Mock }).checkStorageWithTransientRetry.mockResolvedValue({ status: 'loaded', data: ACCOUNT_RECORD })
		;(jest.requireMock('@/utils/cashTreesNativePwaLog') as { publishNativePwaLog: jest.Mock }).publishNativePwaLog.mockClear()
	})

	it('new shell (pre-read absent, walletStatus no_key): the onboarding opens, the record is kept, the home is not opened', async () => {
		mockPrereadQueue = [{ kind: 'absent' }]
		mockNativeAnswer = { status: 'no_key' }
		const before = JSON.stringify(ACCOUNT_RECORD)
		renderAt('/settings')
		expect(await screen.findByText('ONBOARDING-PAGE', undefined, { timeout: 8000 })).toBeTruthy()
		await act(async () => { await new Promise((r) => setTimeout(r, 300)) })
		expect(screen.queryByText('SETTINGS-PAGE')).toBeNull()
		// the record is read and kept: the same content after the onboarding opened (the object is the one the store mock returns)
		expect(JSON.stringify(ACCOUNT_RECORD)).toBe(before)
		// current behaviour, measured before pinning (temporary probe, removed): the page record has no mnemonic field, so the explicit-empty signal is sent once.
		// pwaEmptySignal.ts documents that this signal alone deletes no native material. Pinned as observed; to be confirmed by the owner.
		expect(mockEmptySignal).toHaveBeenCalledTimes(1)
	}, 15000)

	it('old shell (pre-read not supported, walletStatus no_key): the startup wait, no onboarding, the home is not opened', async () => {
		mockPrereadQueue = [{ kind: 'unknown', reason: 'unsupported' }]
		mockNativeAnswer = { status: 'no_key' }
		const before = JSON.stringify(ACCOUNT_RECORD)
		renderAt('/settings')
		await act(async () => { await new Promise((r) => setTimeout(r, 1800)) })
		expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
		expect(screen.queryByText('SETTINGS-PAGE')).toBeNull()
		expect(JSON.stringify(ACCOUNT_RECORD)).toBe(before)
		// measured before pinning (temporary probe, removed): the old shell sends no explicit-empty signal in this state
		expect(mockEmptySignal).not.toHaveBeenCalled()
	}, 15000)
})

describe('regression: a new shell with the pre-read absent and walletStatus unlocked is held, never the home', () => {
	beforeEach(() => {
		;(jest.requireMock('@/utils/cashTreesNativePwaLog') as { publishNativePwaLog: jest.Mock }).publishNativePwaLog.mockClear()
	})

	it('the explicit hold (confirmNoMnemonicOnNative): no home, no onboarding, and the hold line is logged', async () => {
		mockPrereadQueue = [{ kind: 'absent' }]
		mockNativeAnswer = { status: 'unlocked' }
		renderAt('/settings')
		await act(async () => { await new Promise((r) => setTimeout(r, 1800)) })
		expect(screen.queryByText('SETTINGS-PAGE')).toBeNull()
		expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
		const lines = (jest.requireMock('@/utils/cashTreesNativePwaLog') as { publishNativePwaLog: jest.Mock }).publishNativePwaLog.mock.calls.map((c) => String(c[1]))
		expect(lines.some((m) => m.includes('pre-read absent but walletStatus unlocked has no readable wallet record here: hold'))).toBe(true)
	}, 15000)
})
