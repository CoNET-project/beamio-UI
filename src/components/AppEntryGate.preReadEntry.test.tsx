/**
 * Cold start rule (第 1、2、9 条). A qualifying mnemonic from the native pre-read enters the home,
 * in memory, whatever the page record or the write-back answered. Nothing is written by the in-memory entry (no permit, no page record), and it ends
 * with the same pwaWalletSync the normal /home entry sends.
 * Only the native bridge, the page store, the passcode page, the sync sender and the signer hold are stubs. The phrase is the public BIP-39 test vector.
 */
import * as fs from 'fs'
import * as path from 'path'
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
jest.mock('../services/pgpRestore', () => ({ getPgpRestoreFailure: () => null, subscribePgpRestoreFailure: () => () => undefined }))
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

// the page store: the probe answers from the globals (a first answer, then later answers), the write answers the global verdict
jest.mock('@/services/beamio', () => {
	const g = globalThis as any
	const pageAnswer = async (_opts?: unknown) => g.__pageRead
	// the probe (the derived-address read and the copy checks of the adopt path) has its own sequence: its first answer is the derived-address read
	const probeAnswer = async (_opts?: unknown) => {
		g.__probeSeq = (g.__probeSeq ?? 0) + 1
		if (g.__probeSeq === 1 && g.__pageProbeFirst) return g.__pageProbeFirst
		if (g.__probeSeq > 1 && g.__pageProbeLater) return g.__pageProbeLater
		return g.__pageRead
	}
	return {
		checkStorageWithStatus: probeAnswer,
		checkStorageWithStatusWithTimeout: pageAnswer,
		checkStorageWithTransientRetry: pageAnswer,
		readPageCipherEnvelope: async () => null,
		shellCiphertextRecordAccount: () => null,
		registrationStateVia: async () => 'unknown',
		persistPageIdbMnemonic: async () => {
			g.__persistCalls = (g.__persistCalls ?? 0) + 1
			return g.__verdict ?? 'verified'
		},
		persistPageIdbPasscodeRecord: async () => {
			g.__persistCalls = (g.__persistCalls ?? 0) + 1
			return g.__verdict ?? 'verified'
		},
		readStoredRecordForVerify: async () => null,
		storeSystemDataAndWait: async () => true,
		sendPendingProfileSync: jest.fn(),
		setPageWritePermit: jest.fn(),
		allowRestoreWrite: jest.fn(),
		endRestoreWriteWindow: jest.fn(),
		dropStorageCheckInFlight: jest.fn(),
	}
}, { virtual: true })

// the sync sender: a call is recorded (the normal entry and the in-memory entry send through the same sender)
jest.mock('@/services/shellMnemonicSync', () => {
	return {
		pageSyncPayload: (ev: { kind: string; phrase?: string; passcodeOn?: boolean }) =>
			ev.kind === 'valid' && typeof ev.phrase === 'string' ? { phrase: ev.phrase, passcodeOn: ev.passcodeOn !== false } : null,
		shellMnemonicSync: {
			sync: async (phrase: string) => {
				;(globalThis as any).__syncCalls = [...((globalThis as any).__syncCalls ?? []), phrase]
				return { kind: 'synced', tx: 1 }
			},
			syncCipher: async (cipher: unknown) => {
				;(globalThis as any).__cipherSyncCalls = [...((globalThis as any).__cipherSyncCalls ?? []), cipher]
				return { kind: 'synced', tx: 1 }
			},
		},
	}
}, { virtual: true })

// the signer hold: the answer is a global (ok, or a refusal with its code)
jest.mock('@/services/shellSessionSigner', () => {
	return {
		loadShellSessionSigner: () => null,
		recordCarriesAccountKey: () => false,
		holdShellSessionFromPhrase: (_phrase: string, eoa: string) => {
			const g = globalThis as any
			g.__holdCalls = (g.__holdCalls ?? 0) + 1
			return g.__hold ?? { kind: 'ok', eoa }
		},
		refreshShellSessionInMemory: jest.fn(),
		releaseShellSessionSignerHold: jest.fn(),
		shellSessionEoa: () => '',
	}
}, { virtual: true })

jest.mock('@/services/shellLegacyIdbInit', () => ({
	...jest.requireActual('@/services/shellLegacyIdbInit'),
	mnemonicEoa: (phrase: string) => (phrase === 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about' ? '0x9858effd232b4033e47d90003d41ec34ecaeda94' : phrase === 'synthetic other account phrase for the page copy only' ? '0x3333333333333333333333333333333333333333' : ''),
}))
jest.mock('@/services/pendingServerSync', () => ({ registerPendingSender: jest.fn() }), { virtual: true })
jest.mock('@/services/pendingSync', () => ({ markPendingSync: jest.fn(), takePendingSync: () => null }), { virtual: true })
jest.mock('@/services/shellRecordStore', () => ({ resumeDeferredWrite: jest.fn(), allowFirstNativeWrite: jest.fn(), retryDeferredWriteNow: jest.fn(), retryDeferredWriteNow2: jest.fn() }), { virtual: true })
jest.mock('@/services/nativeKeyState', () => ({ installNativeNoKeyWatcher: () => null, NO_KEY_ERROR: 'no_key' }), { virtual: true })
jest.mock('@/services/nativeWalletEstablished', () => ({ NATIVE_WALLET_ESTABLISHED_EVENT: 'beamio:native-wallet-established', announceNativeWalletEstablished: jest.fn() }), { virtual: true })
jest.mock('@/services/nativeFlowPending', () => ({ NATIVE_FLOW_PENDING_EVENT: 'beamio:native-flow-pending' }), { virtual: true })
jest.mock('@/services/pgpMigrationRunner', () => ({ startPgpMigrationOnce: jest.fn() }), { virtual: true })
jest.mock('@/services/shellChatCapability', () => ({ ensureShellChatState: async () => 'chat_unavailable', shellChatBlockedNow: () => true }), { virtual: true })
jest.mock('@/services/nativeChatRouteRegister', () => ({
	helloWithinWindow: () => true,
	onHelloValid: () => () => undefined,
	getCachedHello: () => undefined,
	getCachedHelloRaw: () => undefined,
	probeNativeCapabilities: jest.fn(async () => ({ answered: true, capabilities: [] })),
	requestNativeAck: jest.fn(async () => ({ kind: 'none' })),
}), { virtual: true })
jest.mock('@/services/walletEoaAddress', () => ({ readWalletEoaAddress: async () => ({ kind: 'none' }) }), { virtual: true })
jest.mock('@/services/nativeWallet', () => {
	return {
		NATIVE_WALLET_READY_EVENT: 'beamio:native-wallet-ready',
		reachNativeWallet: async () => ({ status: 'unknown' }),
		releaseInitLockedHold: jest.fn(),
		takeInitRefusal: () => null,
		rememberNativeEoa: jest.fn(),
		forgetNativeEoa: jest.fn(),
		notifyNativeWalletReady: jest.fn(),
		publicWalletSeed: (eoa: string) => ({
			profiles: [{ keyID: eoa, isPrimary: true, referrer: null, isNode: false, type: 'ethereum', webFilter: true }],
		}),
	}
}, { virtual: true })
jest.mock('@/utils/globals', () => ({ setCoNET_Data: jest.fn() }), { virtual: true })
// the passcode page: a stub button that unlocks with the synthetic phrase (the real unlock is the page's own flow)
jest.mock('@/components/PrereadPasscodeUnlock', () => {
	const R = require('react')
	return {
		PrereadPasscodeUnlock: (props: { onUnlocked: (p: string, e: string, pc: string) => void }) =>
			R.createElement('button', { type: 'button', onClick: () => props.onUnlocked((globalThis as any).__unlockPhrase, (globalThis as any).__unlockEoa, '1234') }, 'UNLOCK-STUB'),
	}
}, { virtual: true })
jest.mock('@/components/PasscodeLockScreen', () => () => null, { virtual: true })
jest.mock('@/services/walletVaultEvents', () => ({ VAULT_LOCKED_EVENT: 'beamio:vault-locked' }), { virtual: true })
jest.mock('@/components/SplashScreen', () => () => null, { virtual: true })
jest.mock('@/components/EmbeddedPwaUpdateBanner', () => ({ EmbeddedPwaUpdateBanner: () => null }), { virtual: true })
jest.mock('@/pages/Home/LoadingPage', () => {
	const R = require('react')
	return () => R.createElement('div', null, 'ONBOARDING-PAGE')
}, { virtual: true })
jest.mock('@/utils/cashTreesNativeNfc', () => ({ isCashTreesNativeWebView: () => true }), { virtual: true })
jest.mock('@/utils/cashTreesNativePwaLog', () => ({
	// the gate's own log lines are kept (the test reads them on failure)
	publishNativePwaLog: (_level: string, message: string) => {
		;(globalThis as any).__logs = [...((globalThis as any).__logs ?? []), String(message)]
	},
}), { virtual: true })
jest.mock('@/services/shellContext', () => ({ isShellContext: () => true }), { virtual: true })
jest.mock('@/services/shellStoreWait', () => ({ nativeStoreWaitDelayMs: () => 0, splashDeadlineAction: () => 'release' }), { virtual: true })
jest.mock('@/services/nativeRecovery', () => ({
	queryNativeWalletStatus: async () => ({ status: 'unknown' }),
	nativeRecoveryOpen: jest.fn(),
	onNativeRecoveryResult: jest.fn(),
	recoveryOpenErrorKey: () => '',
	nativeRecoveryCopyKey: () => null,
	queryNativeWalletState: jest.fn(async () => ({ status: 'unknown' })),
	queryNativePasscodeStatus: async () => ({ walletState: 'not_reported', hasKey: 'not_reported' }),
	queryNativeMnemonicPreread: async () => (globalThis as any).__preread,
}), { virtual: true })
jest.mock('@/services/pgpRestore', () => ({ getPgpRestoreFailure: () => null, subscribePgpRestoreFailure: () => () => undefined }))
jest.mock('@/services/bridgeGuard', () => ({ IDENTITY_CAPABILITY_MISSING: 'identity_capability_missing' }), { virtual: true })

const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
// the standard test vector derives to the address below (the same derivation the existing gate tests rely on); the other account is synthetic
const EOA_NATIVE = '0x9858effd232b4033e47d90003d41ec34ecaeda94'
const EOA_OTHER = '0x3333333333333333333333333333333333333333'
const EOA_OTHER_PHRASE = 'synthetic other account phrase for the page copy only'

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

const g = globalThis as any
const CAPS = ['identity.native-keys.v1', 'identity.kpresent.v1']
const VALID_PREREAD = { kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE }

beforeEach(() => {
	setShellChatUiState('chat_unavailable')
	;(probeNativeCapabilities as unknown as jest.Mock).mockImplementation(async () => ({ answered: true, capabilities: CAPS }))
	g.__probeSeq = 0
	g.__pageProbeFirst = undefined
	g.__pageProbeLater = undefined
	g.__pageRead = { status: 'empty' }
	g.__verdict = 'verified'
	g.__hold = undefined
	g.__preread = VALID_PREREAD
	g.__persistCalls = 0
	g.__holdCalls = 0
	g.__syncCalls = []
	g.__cipherSyncCalls = []
	g.__logs = []
	g.__unlockPhrase = PHRASE
	g.__unlockEoa = EOA_NATIVE
	;(jest.requireMock('@/services/beamio') as { setPageWritePermit: jest.Mock }).setPageWritePermit.mockClear()
})

afterEach(() => {
	const probe = probeNativeCapabilities as unknown as jest.Mock
	probe.mockReset()
	probe.mockImplementation(async () => ({ answered: true, capabilities: [] }))
})

const KEY_ONLY_OTHER = { status: 'loaded', data: { profiles: [{ keyID: EOA_OTHER }] } }
const HOLDS_OTHER_PHRASE = { status: 'loaded', data: { profiles: [{ keyID: EOA_OTHER, mnemonicPhrase: EOA_OTHER_PHRASE }] } }

describe('pre-read entry: a qualifying mnemonic enters the home in memory', () => {
	it('the page record names another account and the second read cannot tell the copy: the home opens, nothing is written', async () => {
		g.__pageProbeFirst = KEY_ONLY_OTHER
		g.__pageProbeLater = { status: 'unavailable', reason: 'read_error' }
		renderAt('/settings')
		expect(await screen.findByText('SETTINGS-PAGE', undefined, { timeout: 8000 })).toBeTruthy()
		expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
		if (g.__persistCalls !== 0) throw new Error(`writes=${g.__persistCalls} log: ${(g.__logs ?? []).join(' | ')}`)
	}, 15000)

	it('the guard path hold refuses (stub): the home opens on the pre-read account', async () => {
		g.__pageRead = HOLDS_OTHER_PHRASE
		g.__pageProbeLater = HOLDS_OTHER_PHRASE
		g.__hold = { kind: 'refused', code: 'eoa_mismatch' }
		renderAt('/settings')
		expect(await screen.findByText('SETTINGS-PAGE', undefined, { timeout: 8000 })).toBeTruthy()
		expect(g.__persistCalls).toBe(0)
	}, 15000)

	it('the adoption hold refuses with eoa_mismatch (stub): the home opens and the writer is not called', async () => {
		g.__hold = { kind: 'refused', code: 'eoa_mismatch' }
		renderAt('/settings')
		expect(await screen.findByText('SETTINGS-PAGE', undefined, { timeout: 8000 })).toBeTruthy()
		expect(g.__persistCalls).toBe(0)
	}, 15000)

	it('the adoption hold refuses with bad_phrase (stub): the start waits, the home does not open', async () => {
		g.__hold = { kind: 'refused', code: 'bad_phrase' }
		renderAt('/settings')
		await act(async () => { await new Promise((r) => setTimeout(r, 500)) })
		expect(screen.queryByText('SETTINGS-PAGE')).toBeNull()
		expect(g.__persistCalls).toBe(0)
	}, 15000)

	it('the plaintext write-back refuses another account: the home opens, no further write', async () => {
		g.__verdict = 'refused_other_account'
		renderAt('/settings')
		expect(await screen.findByText('SETTINGS-PAGE', undefined, { timeout: 8000 })).toBeTruthy()
		expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
		expect(g.__persistCalls).toBe(1)
	}, 15000)

	it('the plaintext write-back fails: the home opens after the 12 s read deadline, no onboarding', async () => {
		g.__verdict = 'write_failed'
		renderAt('/settings')
		// the 12 s read deadline is the old onboarding point: real time, so the deadline timer really fires
		await act(async () => { await new Promise((r) => setTimeout(r, 13000)) })
		expect(screen.getByText('SETTINGS-PAGE')).toBeTruthy()
		expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
	}, 30000)

	it('the in-memory entry never opens the write permit (no before hook)', async () => {
		g.__verdict = 'write_failed'
		renderAt('/settings')
		expect(await screen.findByText('SETTINGS-PAGE', undefined, { timeout: 8000 })).toBeTruthy()
		const beamio = jest.requireMock('@/services/beamio') as { setPageWritePermit: jest.Mock }
		expect(beamio.setPageWritePermit).not.toHaveBeenCalledWith('native_restore', expect.anything())
	}, 15000)

	it('a passcode account entered in memory: the ready event does not bring the passcode page back', async () => {
		g.__preread = { kind: 'cipher', cipher: { mode: 'passcode', alg: 'AES-256-GCM', kdf: 'PBKDF2', salt: 'eHl6eHl6eHl6eHl6', iv: 'eHl6eHl6eHl6', ct: 'eHl6eHl6', v: 4 } }
		g.__verdict = 'write_failed'
		renderAt('/settings')
		const unlock = await screen.findByText('UNLOCK-STUB', undefined, { timeout: 8000 })
		await act(async () => { unlock.click() })
		expect(await screen.findByText('SETTINGS-PAGE', undefined, { timeout: 8000 })).toBeTruthy()
		await act(async () => { window.dispatchEvent(new Event('beamio:native-wallet-ready')) })
		await act(async () => { await new Promise((r) => setTimeout(r, 300)) })
		expect(screen.queryByText('UNLOCK-STUB')).toBeNull()
		expect(screen.getByText('SETTINGS-PAGE')).toBeTruthy()
	}, 20000)

	it('after the in-memory entry the pwaWalletSync of the normal entry is sent (plaintext phrase)', async () => {
		g.__verdict = 'write_failed'
		renderAt('/settings')
		expect(await screen.findByText('SETTINGS-PAGE', undefined, { timeout: 8000 })).toBeTruthy()
		await waitFor(() => expect(g.__syncCalls).toContain(PHRASE), { timeout: 3000 })
	}, 15000)

	it('static pin of the sealed-copy call site (not driven at render level): the eoa_mismatch branch enters in memory on the sealed phrase', () => {
		const src = fs.readFileSync(path.join(__dirname, 'AppEntryGate.tsx'), 'utf8')
		const at = src.indexOf("if (sealedOutcome === 'eoa_mismatch') {")
		expect(at).toBeGreaterThan(0)
		expect(src.slice(at, at + 200)).toContain('enterPrereadInMemory(sealed.eoa, sealed.phrase, reqId, undefined, { entered: false })')
	})
})
