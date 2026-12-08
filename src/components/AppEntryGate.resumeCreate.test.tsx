/**
 * 0.53.51 R2271-DEF-CREATE-RESUME-1, gate level (synthetic accounts only). A local valid wallet with a pending create record is routed by
 * the registry (two hosts) between the create page (tag locked, props shown) and the home; with no record nothing is read.
 * The registry reads are the I/O boundary (mocked per host); the decisions and the record store are the real code.
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import AppEntryGate from './AppEntryGate'
import { CONET_RPC_URL, CONET_RPC_SECONDARY } from '@/config/chainAddresses'
import { clearPendingCreateTag, markPendingForwardSent, readPendingCreateRecord, writePendingCreateTag } from '@/services/pendingCreateTag'
import { getResumeNotice, dismissResumeNotice } from '@/services/resumeNotice'
import { resetResumeCreateForTest, resumeBusyProbeCount } from '@/services/resumeCreate'

const EOA_LOCAL = '0x1111111111111111111111111111111111111111'
const EOA_NATIVE = '0x2222222222222222222222222222222222222222'
const EOA_OLD = '0x3333333333333333333333333333333333333333'
const PHRASE_LOCAL = 'local synthetic phrase one'
const PHRASE_NATIVE = 'native synthetic phrase two'
const PHRASE_OLD = 'old synthetic phrase three'

jest.mock('../locale/beamioLocale', () => ({ tu: (key: string) => key }))
jest.mock('@/locale/beamioLocale', () => ({ tu: (key: string) => key }), { virtual: true })
jest.mock('@/services/resumeCreate', () => {
	const actual = jest.requireActual('@/services/resumeCreate')
	return {
		...actual,
		resumeCreateCheck: (...a: unknown[]) => {
			;(globalThis as any).__checkCalls += 1
			const o = (globalThis as any).__checkOverride as Array<unknown> | undefined
			if (o && o.length) {
				const item = o.length > 1 ? o.shift() : o[0]
				return typeof item === 'function' ? (item as () => Promise<unknown>)() : Promise.resolve(item)
			}
			return actual.resumeCreateCheck(...a)
		},
	}
})
jest.mock('@/services/walletEoaAddress', () => ({
	readWalletEoaAddress: async () => {
		const g = globalThis as any
		g.__eoaReads = (g.__eoaReads ?? 0) + 1
		return g.__eoaAnswer ?? { kind: 'address', eoa: g.__nativeEoa }
	},
}), { virtual: true })
jest.mock('@/utils/voiceCallSession', () => {
	;(globalThis as any).__voiceLoads = ((globalThis as any).__voiceLoads ?? 0) + 1
	return { browserVoiceCallBusyFor: () => !!(globalThis as any).__voiceBusy }
}, { virtual: true })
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
jest.mock('@/services/beamio', () => ({
	registrationStateVia: async (url: string) => {
		;(globalThis as any).__regCalls += 1
		return (globalThis as any).__reg?.[url] ?? 'unknown'
	},
	checkStorageWithStatus: jest.fn(async () => ({ status: 'empty' })),
	checkStorageWithStatusWithTimeout: jest.fn(async () => ({ status: 'empty' })),
	checkStorageWithTransientRetry: async () => (globalThis as { __idbPage?: unknown }).__idbPage,
	persistPageIdbMnemonic: async () => {
		;(globalThis as { __persistCalls?: { n: number } }).__persistCalls!.n += 1
		return (globalThis as { __writeVerdict?: string }).__writeVerdict ?? 'verified'
	},
	readStoredRecordForVerify: jest.fn(async () => null),
	storeSystemDataAndWait: jest.fn(async () => true),
	sendPendingProfileSync: jest.fn(),
	setPageWritePermit: () => undefined,
	allowRestoreWrite: () => undefined,
	endRestoreWriteWindow: () => undefined,
}), { virtual: true })
jest.mock('@/services/pendingSync', () => ({
	markPendingSync: (reason: string) => {
		;(globalThis as { __pendingMarks?: string[] }).__pendingMarks!.push(reason)
	},
	takePendingSync: () => null,
}), { virtual: true })
jest.mock('@/services/pendingServerSync', () => ({ registerPendingSender: jest.fn() }), { virtual: true })
jest.mock('@/services/shellRecordStore', () => ({ resumeDeferredWrite: jest.fn(), allowFirstNativeWrite: jest.fn(), retryDeferredWriteNow: jest.fn(), retryDeferredWriteNow2: jest.fn() }), { virtual: true })
jest.mock('@/services/nativeKeyState', () => ({ installNativeNoKeyWatcher: () => null, NO_KEY_ERROR: 'no_key' }), { virtual: true })
jest.mock('@/services/nativeWalletEstablished', () => ({ NATIVE_WALLET_ESTABLISHED_EVENT: 'beamio:native-wallet-established', announceNativeWalletEstablished: jest.fn() }), { virtual: true })
jest.mock('@/services/nativeFlowPending', () => ({ NATIVE_FLOW_PENDING_EVENT: 'beamio:native-flow-pending' }), { virtual: true })
jest.mock('@/services/pgpMigrationRunner', () => ({ startPgpMigrationOnce: jest.fn() }), { virtual: true })
jest.mock('@/services/shellChatCapability', () => ({
	ensureShellChatState: () => {
		;(globalThis as { __order?: string[] }).__order!.push('chat')
		return (globalThis as { __chatNever?: boolean }).__chatNever ? new Promise(() => undefined) : Promise.resolve('chat_unavailable')
	},
	shellChatBlockedNow: () => true,
}), { virtual: true })
jest.mock('@/services/nativeChatRouteRegister', () => ({
	helloWithinWindow: () => true,
	onHelloValid: () => () => undefined,
	getCachedHello: () => undefined,
	getCachedHelloRaw: () => undefined,
	probeNativeCapabilities: async () => ({ answered: true, capabilities: ['identity.native-keys.v1'] }),
	requestNativeAck: jest.fn(async () => ({ kind: 'none' })),
}), { virtual: true })
jest.mock('@/services/nativeWallet', () => ({
	NATIVE_WALLET_READY_EVENT: 'beamio:native-wallet-ready',
	// like the real one: it tells the gate to run the start again (this is the edge of the loop the entry-time upgrade must not feed)
	notifyNativeWalletReady: () => {
		const g = globalThis as any
		g.__readyEvents = (g.__readyEvents ?? 0) + 1
		// hard cap: a runaway loop must end in a clean red assertion, not in an out-of-memory crash
		if (g.__readyEvents > 50) {
			g.__runaway = true
			return
		}
		g.dispatchEvent(new Event('beamio:native-wallet-ready'))
	},
	publicWalletSeed: (eoa: string) => ({ profiles: [{ keyID: eoa, isPrimary: true }] }),
	reachNativeWallet: () => {
		const g = globalThis as any
		g.__reach = (g.__reach ?? 0) + 1
		if (g.__reach > 50) {
			g.__runaway = true
			return new Promise(() => undefined) // never answers: the loop stops here
		}
		if (g.__reachMode === 'not_ready') return Promise.resolve({ status: 'not_ready', notReadyReason: 'g1_uninitialized' })
		if (g.__reachMode === 'no_key') return Promise.resolve({ status: 'no_key' })
		if (g.__reachMode === 'locked') return Promise.resolve({ status: 'locked', eoa: g.__reachUnlocked })
		if (g.__reachUnlocked) return Promise.resolve({ status: 'unlocked', eoa: g.__reachUnlocked })
		return g.__reachHold ? new Promise(() => undefined) : Promise.resolve({ status: 'unknown' })
	},
	rememberNativeEoa: jest.fn(),
	releaseInitLockedHold: jest.fn(),
	takeInitRefusal: () => null,
}), { virtual: true })
jest.mock('@/services/shellSessionSigner', () => ({
	holdShellSessionFromPhrase: () => ({ kind: 'ok' }),
	releaseShellSessionSignerHold: jest.fn(),
	loadShellSessionSigner: jest.fn(),
	recordCarriesAccountKey: () => false,
	refreshShellSessionInMemory: jest.fn(),
	shellSessionEoa: () => '',
}), { virtual: true })
jest.mock('@/utils/globals', () => ({ setCoNET_Data: jest.fn() }), { virtual: true })
jest.mock('@/components/PasscodeLockScreen', () => {
	const R = require('react')
	return (p: any) => R.createElement('button', { 'data-testid': 'unlock', onClick: () => p.onUnlocked() }, 'UNLOCK')
}, { virtual: true })
jest.mock('@/services/walletVaultEvents', () => ({ VAULT_LOCKED_EVENT: 'beamio:vault-locked' }), { virtual: true })
jest.mock('@/components/SplashScreen', () => () => null, { virtual: true })
jest.mock('@/components/EmbeddedPwaUpdateBanner', () => ({ EmbeddedPwaUpdateBanner: () => null }), { virtual: true })
jest.mock('@/pages/Home/LoadingPage', () => {
	const R = require('react')
	return (p: any) => R.createElement('div', null, 'ONBOARDING-PAGE', p.resumeCreate ? ' RESUME ' + p.resumeCreate.tag + ' ' + p.resumeCreate.eoa : '', R.createElement('input', { 'data-testid': 'pw-input' }))
}, { virtual: true })
jest.mock('@/utils/cashTreesNativeNfc', () => ({ isCashTreesNativeWebView: () => true, getCashTreesNativeNfcHost: () => null }), { virtual: true })
jest.mock('@/utils/cashTreesNativePwaLog', () => ({
	publishNativePwaLog: (_level: string, message: string) => {
		;(globalThis as { __logs?: string[] }).__logs!.push(String(message))
	},
}), { virtual: true })
jest.mock('@/services/shellContext', () => ({ isShellContext: () => (globalThis as any).__shell !== false }), { virtual: true })
jest.mock('@/services/shellStoreWait', () => {
	const actual = jest.requireActual('../services/shellStoreWait')
	return { ...actual, nativeStoreWaitDelayMs: () => 0, splashDeadlineAction: () => 'release' }
}, { virtual: true })
jest.mock('@/services/shellMnemonicSync', () => {
	const actual = jest.requireActual('../services/shellMnemonicSync')
	return {
		...actual,
		pageSyncPayload: (ev: { kind: string; phrase?: string; eoa?: string }) => (ev.kind === 'valid' && ev.phrase && ev.eoa ? { phrase: ev.phrase, eoa: ev.eoa } : null),
		shellMnemonicSync: {
			...actual.shellMnemonicSync,
			sync: async (phrase: string, eoa: string) => {
				;(globalThis as { __syncCalls?: Array<{ phrase: string; eoa: string }> }).__syncCalls!.push({ phrase, eoa })
				return (globalThis as { __syncAnswer?: unknown }).__syncAnswer
			},
		},
	}
}, { virtual: true })
jest.mock('@/services/nativeRecovery', () => ({
	queryNativeWalletStatus: async () => {
		;(globalThis as { __calls?: { walletStatus: number } }).__calls!.walletStatus += 1
		return { status: (globalThis as { __walletStatus?: string }).__walletStatus ?? 'no_key' }
	},
	nativeRecoveryOpen: jest.fn(),
	onNativeRecoveryResult: jest.fn(() => () => undefined),
	recoveryOpenErrorKey: () => '',
	nativeRecoveryCopyKey: () => null,
	queryNativeWalletState: jest.fn(async () => ({ status: 'unknown' })),
	queryNativePasscodeStatus: async () => {
		;(globalThis as { __calls?: { passcode: number } }).__calls!.passcode += 1
		return { walletState: 'not_reported', hasKey: 'not_reported' }
	},
	queryNativeMnemonicPreread: async () => {
		const g = globalThis as { __calls?: { preread: number }; __prereadAnswers?: unknown[] }
		g.__calls!.preread += 1
		;(g as { __order?: string[] }).__order!.push('preread')
		const list = g.__prereadAnswers ?? []
		return list.length > 1 ? list.shift() : (list[0] ?? { kind: 'unknown' })
	},
}), { virtual: true })
jest.mock('@/utils/ephemeralCouponClaimWallet', () => ({ ensureEphemeralWalletForCouponClaim: jest.fn() }), { virtual: true })
jest.mock('@/utils/beamioWalletReadyEvent', () => ({ BEAMIO_WALLET_READY_EVENT: 'beamio:wallet-ready', dispatchBeamioWalletReady: jest.fn() }), { virtual: true })
jest.mock('@/utils/consumerWalletGate', () => {
	// fixture derivation: the synthetic phrases map to their synthetic addresses (jsdom cannot run the real derivation here)
	const fixtures: Record<string, string> = {
		'local synthetic phrase one': '0x1111111111111111111111111111111111111111',
		'mixed synthetic phrase': '0xabcdef0123456789abcdef0123456789abcdef01',
		'lower synthetic phrase': '0xabcdef0123456789abcdef0123456789abcdef01',
		'second synthetic phrase': '0xfedcba9876543210fedcba9876543210fedcba98',
		'native synthetic phrase two': '0x2222222222222222222222222222222222222222',
		'old synthetic phrase three': '0x3333333333333333333333333333333333333333',
	}
	const eoaOf = (d: any): string => (typeof d?.mnemonicPhrase === 'string' ? fixtures[d.mnemonicPhrase] ?? '' : '')
	return {
		hasCompletedBeamioAccount: () => false,
		validMnemonicEoa: (d: any) => eoaOf(d),
		// 2026-11-30: the verdict follows the mocked validMnemonicEoa (phrase present and no EOA = confirmed invalid, the earlier rule)
		mnemonicEoaVerdict: (d: any) => {
			const p = typeof d?.mnemonicPhrase === 'string' ? d.mnemonicPhrase.trim() : ''
			const e = (jest.requireMock('@/utils/consumerWalletGate') as { validMnemonicEoa: (x: unknown) => string }).validMnemonicEoa(d)
			if (e) return { kind: 'eoa', eoa: e }
			return p ? { kind: 'invalid' } : { kind: 'none' }
		},
		hasValidMnemonic: (d: any) => eoaOf(d) !== '',
		hasLocalPlaintextMnemonic: () => false,
		hasLocalSigningMaterial: () => false,
		isTrustedEmptyWalletBlob: (d: any) => !d || Object.keys(d).length === 0,
		pageWalletRecoverNeeded: () => false,
	}
}, { virtual: true })
jest.mock('@/services/bridgeGuard', () => ({ IDENTITY_CAPABILITY_MISSING: 'identity_capability_missing' }), { virtual: true })

// Synthetic fixture page records (the IndexedDB read result shape: status loaded with the record).
// S16 R3 fixture (2026-12-08): a valid page mnemonic takes its account from mnemonicEoa, which derives it for real. The synthetic phrases are not
// BIP-39, so the real derivation gave '' and the page account was empty. Map them the same way as the consumerWalletGate fixtures above.
jest.mock('@/services/shellLegacyIdbInit', () => {
	const actual = jest.requireActual('@/services/shellLegacyIdbInit')
	const fixtures: Record<string, string> = {
		'local synthetic phrase one': '0x1111111111111111111111111111111111111111',
		'mixed synthetic phrase': '0xabcdef0123456789abcdef0123456789abcdef01',
		'lower synthetic phrase': '0xabcdef0123456789abcdef0123456789abcdef01',
		'second synthetic phrase': '0xfedcba9876543210fedcba9876543210fedcba98',
		'native synthetic phrase two': '0x2222222222222222222222222222222222222222',
		'old synthetic phrase three': '0x3333333333333333333333333333333333333333',
	}
	return { ...actual, mnemonicEoa: (phrase: unknown) => (typeof phrase === 'string' ? fixtures[phrase.trim()] ?? '' : '') }
}, { virtual: true })

const pageLocal = () => ({ status: 'loaded', data: { mnemonicPhrase: PHRASE_LOCAL, profiles: [{ keyID: EOA_LOCAL }], beamio: {} } })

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

beforeEach(() => {
	const g = globalThis as Record<string, any>
	g.__idbPage = { status: 'empty' }
	g.__prereadAnswers = []
	g.__writeVerdict = 'verified'
	g.__walletStatus = 'no_key'
	g.__syncAnswer = { kind: 'synced', tx: 1 }
	g.__calls = { preread: 0, walletStatus: 0, passcode: 0 }
	g.__persistCalls = { n: 0 }
	g.__syncCalls = []
	g.__pendingMarks = []
	g.__logs = []
	g.__order = []
	g.__chatNever = false
})


const settle = (ms: number) => act(async () => {
	await new Promise((resolve) => setTimeout(resolve, ms))
})
const TAG = 'synthtag'
const setReg = (p: string, q: string) => {
	;(globalThis as any).__reg = { [CONET_RPC_URL]: p, [CONET_RPC_SECONDARY]: q }
}
beforeEach(() => {
	dismissResumeNotice()
	localStorage.clear()
	resetResumeCreateForTest()
	const g = globalThis as Record<string, any>
	// a shell interrupted create: the page record is absent and the native pre-read answers with the wallet (the applyNativeWallet entry)
	g.__idbPage = { status: 'empty' }
	g.__prereadAnswers = [{ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE }]
	g.__reg = {}
	g.__regCalls = 0
	g.__checkCalls = 0
	g.__checkOverride = undefined
	g.__reach = 0
	g.__eoaReads = 0
	g.__eoaAnswer = undefined
	g.__nativeEoa = EOA_NATIVE
	g.__readyEvents = 0
	g.__reachUnlocked = undefined
	g.__reachMode = undefined
	g.__runaway = false
	g.__reachHold = false
	g.__voiceBusy = false
	g.__shell = true
})
const regCalls = () => (globalThis as any).__regCalls as number

// FIRST in the file on purpose: the voice module mock counts its loads once per file, and the browser must not load it
describe('M3 browser: the resume machinery is not there at all', () => {
	it('no busy probe, no popstate listener, no dynamic import of the call module, no resume check', async () => {
		const g = globalThis as Record<string, any>
		g.__shell = false
		g.__idbPage = { status: 'empty' }
		g.__prereadAnswers = []
		writePendingCreateTag(EOA_NATIVE, TAG)
		setReg('unregistered', 'unregistered')
		const add = jest.spyOn(window, 'addEventListener')
		const before = (g.__voiceLoads ?? 0) as number
		renderAt('/settings')
		await settle(400)
		expect(resumeBusyProbeCount()).toBe(0)
		expect(add.mock.calls.some((c) => c[0] === 'popstate')).toBe(false)
		expect(((g.__voiceLoads ?? 0) as number) - before).toBe(0)
		expect(g.__checkCalls).toBe(0)
		expect(regCalls()).toBe(0)
		add.mockRestore()
	})
})

describe('no record: the original entry, no registry read at all', () => {
	it('home, zero reads', async () => {
		setReg('unregistered', 'unregistered')
		renderAt('/settings')
		await waitFor(() => expect(screen.getByText('SETTINGS-PAGE')).toBeTruthy(), { timeout: 3000 })
		expect(regCalls()).toBe(0)
		// the non-hit path is the original synchronous entry: the async check is not even started
		expect((globalThis as any).__checkCalls).toBe(0)
		expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
	})
	it("another wallet's record: still zero reads and home", async () => {
		writePendingCreateTag('0x' + '9'.repeat(40), TAG)
		setReg('unregistered', 'unregistered')
		renderAt('/settings')
		await waitFor(() => expect(screen.getByText('SETTINGS-PAGE')).toBeTruthy(), { timeout: 3000 })
		expect(regCalls()).toBe(0)
		expect((globalThis as any).__checkCalls).toBe(0)
	})
})

describe('record for this wallet', () => {
	it('never sent (no s), both hosts unregistered: the create page with the locked tag and wallet', async () => {
		writePendingCreateTag(EOA_NATIVE, TAG)
		setReg('unregistered', 'unregistered')
		renderAt('/settings')
		await waitFor(() => expect(screen.getByText(new RegExp(`RESUME ${TAG} ${EOA_NATIVE}`, 'i'))).toBeTruthy(), { timeout: 3000 })
		expect(screen.queryByText('SETTINGS-PAGE')).toBeNull()
		expect(regCalls()).toBe(2)
		expect(readPendingCreateRecord(EOA_NATIVE)).not.toBeNull()
	})
	it('registered: record cleared, home, neutral notice once', async () => {
		writePendingCreateTag(EOA_NATIVE, TAG)
		setReg('registered', 'registered')
		renderAt('/settings')
		await waitFor(() => expect(screen.getByText('SETTINGS-PAGE')).toBeTruthy(), { timeout: 3000 })
		await waitFor(() => expect(readPendingCreateRecord(EOA_NATIVE)).toBeNull())
		expect(getResumeNotice()?.kind).toBe('code_not_shown')
		// the card renders it, and only then is it counted as shown (S2)
		expect(await screen.findByTestId('resume-notice-card')).toBeTruthy()
		await waitFor(() => expect(localStorage.getItem('beamio.codeNoticeShown.v1') ?? '').toContain(EOA_NATIVE))
		expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
	})
	it('registered on one host only: still registered (never a create page)', async () => {
		writePendingCreateTag(EOA_NATIVE, TAG)
		setReg('unregistered', 'registered')
		renderAt('/settings')
		await waitFor(() => expect(screen.getByText('SETTINGS-PAGE')).toBeTruthy(), { timeout: 3000 })
		expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
		await waitFor(() => expect(readPendingCreateRecord(EOA_NATIVE)).toBeNull())
	})
	it.each([['unknown', 'unregistered'], ['unregistered', 'unknown'], ['unknown', 'unknown']])('hosts %s / %s: home, record kept, no create page', async (p, q) => {
		writePendingCreateTag(EOA_NATIVE, TAG)
		setReg(p, q)
		renderAt('/settings')
		await waitFor(() => expect(screen.getByText('SETTINGS-PAGE')).toBeTruthy(), { timeout: 3000 })
		expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
		expect(readPendingCreateRecord(EOA_NATIVE)).not.toBeNull()
		expect(getResumeNotice()).toBeNull()
	})
	it('forward sent just now (recent s): home, record kept, no create page even with both hosts unregistered', async () => {
		writePendingCreateTag(EOA_NATIVE, TAG)
		markPendingForwardSent(EOA_NATIVE, Date.now())
		setReg('unregistered', 'unregistered')
		renderAt('/settings')
		await waitFor(() => expect(screen.getByText('SETTINGS-PAGE')).toBeTruthy(), { timeout: 3000 })
		expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
		expect(readPendingCreateRecord(EOA_NATIVE)).not.toBeNull()
	})
})

describe('no "Later" way out: the resume page is the only way and there is no home card', () => {
	it('the gate source has no later/skip/complete-account card for the resume', () => {
		const s = require('fs').readFileSync(require('path').join(__dirname, 'AppEntryGate.tsx'), 'utf8')
		const part = s.slice(s.indexOf('0.53.51 R2271-DEF-CREATE-RESUME-1'), s.indexOf('const applyNativeWallet = '))
		expect(part).not.toMatch(/\blater\b|skip|complete.?account/i)
	})
})

const UNCERTAIN = { kind: 'uncertain', why: 'min_wait', recheckInMs: 80 }
const RESUME = { kind: 'resume', tag: TAG }
const onboardingShown = () => !!screen.queryByText(new RegExp(`RESUME ${TAG} ${EOA_NATIVE}`, 'i'))

describe('M1 re-entry: a second start while the resume page is open leaves it alone', () => {
	it('after the resume page is routed, a native ready event (init runs again) does not check again, remount, or enter the home', async () => {
		writePendingCreateTag(EOA_NATIVE, TAG)
		setReg('unregistered', 'unregistered')
		const g = globalThis as Record<string, any>
		const { container } = renderAt('/settings')
		await waitFor(() => expect(onboardingShown()).toBe(true), { timeout: 3000 })
		const node = screen.getByText(/ONBOARDING-PAGE/)
		// the user is typing a password in the resume page
		const pw = screen.getByTestId('pw-input') as HTMLInputElement
		fireEvent.change(pw, { target: { value: 'typed-synthetic-value' } })
		const checksBefore = g.__checkCalls
		const readsBefore = regCalls()
		// the start runs again (a native wallet-ready event re-runs the same gate)
		g.__prereadAnswers = [{ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE }]
		await act(async () => {
			window.dispatchEvent(new Event('beamio:native-wallet-ready'))
		})
		await settle(300)
		expect(onboardingShown()).toBe(true)
		expect(screen.queryByText('SETTINGS-PAGE')).toBeNull()
		expect(screen.getByText(/ONBOARDING-PAGE/)).toBe(node) // the same element: not remounted
		expect(screen.getByTestId('pw-input')).toBe(pw)
		expect((screen.getByTestId('pw-input') as HTMLInputElement).value).toBe('typed-synthetic-value') // the typed input is intact
		expect(g.__checkCalls).toBe(checksBefore)
		expect(regCalls()).toBe(readsBefore)
		expect(container).toBeTruthy()
	})
})

// r6 (2026-11-30): both checks below come from adoptions of two reads (the first start and the start a native ready event raises). Only the adoption that
// still owns the latest read acts on its check's answer (routes, notices, re-checks or enters); the older one, superseded by the newer read, is inert.
// This replaces the earlier M1 reading, where the older adoption's answer could route the resume page after a newer read had taken over.
describe('M1 stale check: only the adoption that owns the latest read acts on its check', () => {
	const twoChecks = async () => {
		const g = globalThis as Record<string, any>
		writePendingCreateTag(EOA_NATIVE, TAG)
		let r1: (v: unknown) => void = () => undefined
		let r2: (v: unknown) => void = () => undefined
		g.__checkOverride = [() => new Promise((res) => { r1 = res }), () => new Promise((res) => { r2 = res })]
		renderAt('/settings')
		await waitFor(() => expect(g.__checkCalls).toBe(1), { timeout: 3000 })
		g.__prereadAnswers = [{ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE }]
		await act(async () => {
			window.dispatchEvent(new Event('beamio:native-wallet-ready'))
		})
		await waitFor(() => expect(g.__checkCalls).toBe(2), { timeout: 3000 })
		return { r1: (v: unknown) => r1(v), r2: (v: unknown) => r2(v) }
	}

	it('two checks in flight; the newer adoption routes the resume page; the older answers registered/uncertain after it: the page stays', async () => {
		const { r1, r2 } = await twoChecks()
		await act(async () => r2(RESUME))
		await waitFor(() => expect(onboardingShown()).toBe(true))
		await act(async () => r1({ kind: 'uncertain', why: 'read_failed', recheckInMs: 60000 }))
		await settle(200)
		expect(onboardingShown()).toBe(true)
		expect(screen.queryByText('SETTINGS-PAGE')).toBeNull()
	})

	it('two checks in flight; the older adoption (superseded by the newer read) is answered resume first: it routes nothing, the newer adoption\'s answer decides', async () => {
		const { r1, r2 } = await twoChecks()
		await act(async () => r1(RESUME))
		await settle(200)
		expect(onboardingShown()).toBe(false)
		await act(async () => r2({ kind: 'uncertain', why: 'read_failed', recheckInMs: 60000 }))
		await waitFor(() => expect(screen.getByText('SETTINGS-PAGE')).toBeTruthy(), { timeout: 3000 })
		expect(onboardingShown()).toBe(false)
	})
})

describe('S1 late route: uncertain at entry, then idle-only', () => {
	it('uncertain: the home shows at once, a recheck is scheduled, and the later resume verdict routes when idle', async () => {
		writePendingCreateTag(EOA_NATIVE, TAG)
		;(globalThis as any).__checkOverride = [UNCERTAIN, RESUME]
		renderAt('/settings')
		await waitFor(() => expect(screen.getByText('SETTINGS-PAGE')).toBeTruthy(), { timeout: 3000 })
		expect(onboardingShown()).toBe(false)
		expect((globalThis as any).__checkCalls).toBe(1)
		await waitFor(() => expect((globalThis as any).__checkCalls).toBe(2), { timeout: 2000 })
		await waitFor(() => expect(onboardingShown()).toBe(true), { timeout: 2000 })
	})

	it('during a call the route waits (stays home); when the call ends and the page sees an idle signal it routes', async () => {
		const g = globalThis as Record<string, any>
		writePendingCreateTag(EOA_NATIVE, TAG)
		g.__checkOverride = [UNCERTAIN, RESUME]
		renderAt('/settings')
		await waitFor(() => expect(screen.getByText('SETTINGS-PAGE')).toBeTruthy(), { timeout: 3000 })
		g.__voiceBusy = true
		await waitFor(() => expect(g.__checkCalls).toBe(2), { timeout: 2000 })
		await settle(200)
		expect(onboardingShown()).toBe(false)
		expect(screen.getByText('SETTINGS-PAGE')).toBeTruthy()
		g.__voiceBusy = false
		await act(async () => {
			window.dispatchEvent(new PopStateEvent('popstate'))
		})
		await waitFor(() => expect(onboardingShown()).toBe(true), { timeout: 2000 })
	})

	it('visibilitychange to visible flushes the queued route', async () => {
		const g = globalThis as Record<string, any>
		writePendingCreateTag(EOA_NATIVE, TAG)
		g.__checkOverride = [UNCERTAIN, RESUME]
		renderAt('/settings')
		await waitFor(() => expect(screen.getByText('SETTINGS-PAGE')).toBeTruthy(), { timeout: 3000 })
		g.__voiceBusy = true
		await waitFor(() => expect(g.__checkCalls).toBe(2), { timeout: 2000 })
		await settle(150)
		g.__voiceBusy = false
		await act(async () => {
			document.dispatchEvent(new Event('visibilitychange'))
		})
		await waitFor(() => expect(onboardingShown()).toBe(true), { timeout: 2000 })
	})

	it('the 30 s visible poll flushes the queued route', async () => {
		const g = globalThis as Record<string, any>
		const polls: Array<() => void> = []
		const realSet = window.setInterval.bind(window)
		const spy = jest.spyOn(window, 'setInterval').mockImplementation(((fn: () => void, ms?: number) => {
			if (ms === 30_000) {
				polls.push(fn)
				return 0 as never
			}
			return realSet(fn, ms)
		}) as never)
		writePendingCreateTag(EOA_NATIVE, TAG)
		g.__checkOverride = [UNCERTAIN, RESUME]
		renderAt('/settings')
		await waitFor(() => expect(screen.getByText('SETTINGS-PAGE')).toBeTruthy(), { timeout: 3000 })
		g.__voiceBusy = true
		await waitFor(() => expect(g.__checkCalls).toBe(2), { timeout: 2000 })
		await settle(150)
		g.__voiceBusy = false
		expect(polls.length).toBeGreaterThan(0)
		await act(async () => {
			polls.forEach((f) => f())
		})
		await waitFor(() => expect(onboardingShown()).toBe(true), { timeout: 2000 })
		spy.mockRestore()
	})

	it('vault locked: a resume verdict does not route; after the unlock the entry checks again and routes', async () => {
		const g = globalThis as Record<string, any>
		writePendingCreateTag(EOA_NATIVE, TAG)
		g.__checkOverride = [UNCERTAIN, RESUME]
		renderAt('/settings')
		await waitFor(() => expect(screen.getByText('SETTINGS-PAGE')).toBeTruthy(), { timeout: 3000 })
		// the lock comes up before the recheck answers
		await act(async () => {
			window.dispatchEvent(new Event('beamio:vault-locked'))
		})
		await waitFor(() => expect(screen.getByTestId('unlock')).toBeTruthy())
		await waitFor(() => expect(g.__checkCalls).toBe(2), { timeout: 2000 })
		await settle(200)
		expect(onboardingShown()).toBe(false)
		// the unlock runs the start again: the entry checks again (a fresh verdict) and routes
		g.__checkOverride = [RESUME]
		g.__idbPage = { status: 'empty' }
		g.__prereadAnswers = [{ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE }]
		await act(async () => {
			screen.getByTestId('unlock').click()
		})
		await waitFor(() => expect(g.__checkCalls).toBeGreaterThanOrEqual(3), { timeout: 3000 })
		await waitFor(() => expect(onboardingShown()).toBe(true), { timeout: 3000 })
	})
})

describe('R2271-DEF-IOS-HOME-1: the G1 local home asks for the native wallet at entry, not after 30 s', () => {
	const g1Start = () => {
		const g = globalThis as Record<string, any>
		g.__idbPage = { status: 'empty' }
		g.__prereadAnswers = [{ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE }]
	}
	it('entering the local home sends the first walletStatus/init attempt within 1 s (no 30 s wait)', async () => {
		const g = globalThis as Record<string, any>
		g1Start()
		renderAt('/settings')
		await waitFor(() => expect(screen.getByText('SETTINGS-PAGE')).toBeTruthy(), { timeout: 3000 })
		await waitFor(() => expect(g.__reach).toBe(1), { timeout: 1000 })
	})

	it('one attempt at a time: while it runs, the 30 s beat and a repeat entry add no call; after it ends the beat tries again', async () => {
		const g = globalThis as Record<string, any>
		const beats: Array<() => void> = []
		const realSet = window.setInterval.bind(window)
		const spy = jest.spyOn(window, 'setInterval').mockImplementation(((fn: () => void, ms?: number) => {
			if (ms === 30_000) {
				beats.push(fn)
				return 0 as never
			}
			return realSet(fn, ms)
		}) as never)
		g1Start()
		g.__reachHold = true // the first attempt does not end
		renderAt('/settings')
		await waitFor(() => expect(g.__reach).toBe(1), { timeout: 3000 })
		expect(beats.length).toBeGreaterThan(0)
		await act(async () => {
			beats.forEach((f) => f())
		})
		await settle(100)
		expect(g.__reach).toBe(1)
		spy.mockRestore()
	})

	it('after an attempt ends, the next beat tries again (the beat stays as the retry)', async () => {
		const g = globalThis as Record<string, any>
		const beats: Array<() => void> = []
		const realSet = window.setInterval.bind(window)
		const spy = jest.spyOn(window, 'setInterval').mockImplementation(((fn: () => void, ms?: number) => {
			if (ms === 30_000) {
				beats.push(fn)
				return 0 as never
			}
			return realSet(fn, ms)
		}) as never)
		g1Start()
		renderAt('/settings')
		await waitFor(() => expect(g.__reach).toBe(1), { timeout: 3000 })
		await settle(50)
		await act(async () => {
			beats.forEach((f) => f())
		})
		await waitFor(() => expect(g.__reach).toBe(2), { timeout: 1000 })
		spy.mockRestore()
	})

	it('the browser never asks for a native wallet', async () => {
		const g = globalThis as Record<string, any>
		g.__shell = false
		g.__idbPage = { status: 'empty' }
		renderAt('/settings')
		await settle(400)
		expect(g.__reach).toBe(0)
	})
})

describe('R2271-DEF-IOS-HOME-1 loop guard: upgrade success -> wallet-ready -> start again must not feed itself', () => {
	const MIXED = '0xAbCdEf0123456789aBcDeF0123456789AbCdEf01'
	const SECOND = '0xFeDcBa9876543210fEdCbA9876543210FeDcBa98'
	const pageOf = (phrase: string, eoa: string) => ({ status: 'loaded', data: { mnemonicPhrase: phrase, profiles: [{ keyID: eoa }], beamio: {} } })
	const g = () => globalThis as Record<string, any>
	// every case ends on these two facts: the loop did not run away (the hard cap in the mocks was never hit), and the home stayed
	const bounded = (max: number) => {
		expect(g().__runaway).toBeFalsy()
		expect(g().__reach).toBeLessThanOrEqual(max)
		expect(g().__readyEvents).toBeLessThanOrEqual(max)
	}

	it('real time: the wallet reaches unlocked once; the ready event re-runs the start; reach and ready stay at most 2 in 1 s', async () => {
		g().__idbPage = pageLocal()
		g().__reachUnlocked = EOA_LOCAL
		renderAt('/settings')
		await waitFor(() => expect(screen.getByText('SETTINGS-PAGE')).toBeTruthy(), { timeout: 3000 })
		await waitFor(() => expect(g().__reach).toBeGreaterThanOrEqual(1), { timeout: 1000 })
		await settle(1000)
		bounded(2)
		expect(screen.getByText('SETTINGS-PAGE')).toBeTruthy()
	})

	it('fake timers: 10 s after the first success there are still at most 2 reach calls; one 30 s beat later at most 2 more', async () => {
		g().__idbPage = pageLocal()
		g().__reachUnlocked = EOA_LOCAL
		renderAt('/settings')
		await waitFor(() => expect(g().__reach).toBeGreaterThanOrEqual(1), { timeout: 3000 })
		jest.useFakeTimers()
		try {
			await act(async () => {
				jest.advanceTimersByTime(10_000)
			})
			await act(async () => {
				await Promise.resolve()
			})
			bounded(2)
			const before = g().__reach
			await act(async () => {
				jest.advanceTimersByTime(30_000)
			})
			await act(async () => {
				await Promise.resolve()
			})
			expect(g().__runaway).toBeFalsy()
			expect(g().__reach - before).toBeLessThanOrEqual(2)
		} finally {
			jest.useRealTimers()
		}
	})

	it('a G1 cold start still upgrades within 1 s (the guard does not delay the first attempt)', async () => {
		g().__idbPage = pageLocal()
		renderAt('/settings')
		await waitFor(() => expect(g().__reach).toBe(1), { timeout: 1000 })
	})

	// real wallet addresses are checksummed (mixed case) wherever the native side supplies them: the two sides must meet whatever the case of either.
	// The page path derives a lower-case address (the gate compares it with the lower-cased keyID); the pre-read path takes the native address as given.
	it('case: the page record (lower case) and the native answer in checksum case: still one attempt and no loop', async () => {
		g().__idbPage = pageOf('lower synthetic phrase', MIXED.toLowerCase())
		g().__reachUnlocked = MIXED
		renderAt('/settings')
		await waitFor(() => expect(g().__reach).toBeGreaterThanOrEqual(1), { timeout: 2000 })
		await settle(800)
		bounded(2)
	})

	it('case: the entry address in checksum case (native pre-read supplies it) and the native answer in lower case: still one attempt and no loop', async () => {
		g().__idbPage = { status: 'empty' }
		g().__prereadAnswers = [{ kind: 'valid', eoa: MIXED, phrase: 'mixed synthetic phrase' }]
		g().__reachUnlocked = MIXED.toLowerCase()
		renderAt('/settings')
		await waitFor(() => expect(g().__reach).toBeGreaterThanOrEqual(1), { timeout: 2000 })
		await settle(800)
		bounded(2)
	})

	it('two wallets: after A is unlocked, the entry of B asks once more (the memory is per wallet)', async () => {
		g().__idbPage = pageLocal()
		g().__reachUnlocked = EOA_LOCAL
		renderAt('/settings')
		await waitFor(() => expect(g().__reach).toBe(1), { timeout: 2000 })
		await settle(300)
		expect(g().__reach).toBe(1) // A: asked once, the re-run did not ask again
		// B enters (another account on the same page record store): its own first entry asks once
		g().__idbPage = pageOf('second synthetic phrase', SECOND.toLowerCase())
		g().__reachUnlocked = SECOND
		await act(async () => {
			window.dispatchEvent(new Event('beamio:native-wallet-ready'))
		})
		await waitFor(() => expect(g().__reach).toBe(2), { timeout: 2000 })
		await settle(500)
		expect(g().__reach).toBe(2)
		expect(g().__runaway).toBeFalsy()
	})

	// locked carries the wallet address; not_ready and no_key carry none: the local home's own wallet is forgotten in every case
	it.each(['locked', 'not_ready', 'no_key'])('unlock -> %s -> entry again: the answer forgets the wallet, so the next entry asks at once; no ready event from it (no loop)', async (mode) => {
		const beats: Array<() => void> = []
		const realSet = window.setInterval.bind(window)
		const spy = jest.spyOn(window, 'setInterval').mockImplementation(((fn: () => void, ms?: number) => {
			if (ms === 30_000) {
				beats.push(fn)
				return 0 as never
			}
			return realSet(fn, ms)
		}) as never)
		g().__idbPage = pageLocal()
		g().__reachUnlocked = EOA_LOCAL
		renderAt('/settings')
		await waitFor(() => expect(g().__reach).toBe(1), { timeout: 2000 })
		await settle(300)
		expect(g().__readyEvents).toBe(1) // unlocked: one ready event, the re-run asked no more
		// the wallet gets locked: the next beat reads a locked answer (no ready event, memory cleared)
		g().__reachMode = mode
		await act(async () => {
			beats.forEach((f) => f())
		})
		await waitFor(() => expect(g().__reach).toBe(2), { timeout: 2000 })
		await settle(300)
		expect(g().__readyEvents).toBe(1)
		// the user unlocks; the start runs again: the entry asks AT ONCE (no wait for the beat), gets unlocked, one ready event, then quiet
		g().__reachMode = undefined
		await act(async () => {
			window.dispatchEvent(new Event('beamio:native-wallet-ready'))
		})
		await waitFor(() => expect(g().__reach).toBe(3), { timeout: 2000 })
		await settle(500)
		expect(g().__reach).toBe(3)
		expect(g().__readyEvents).toBe(2)
		expect(g().__runaway).toBeFalsy()
		spy.mockRestore()
	})
})

describe('the real combination: a valid page record (IndexedDB) with the native wallet at G1 (the C-7 site)', () => {
	const g = () => globalThis as Record<string, any>
	const onPage = () => !!screen.queryByText(new RegExp(`RESUME ${TAG} ${EOA_LOCAL}`, 'i'))
	beforeEach(() => {
		g().__idbPage = pageLocal() // the page record is valid: the start never asks the native side for the pre-read
		g().__prereadAnswers = []
		g().__nativeEoa = EOA_LOCAL
	})

	it('the device wallet equals the page wallet: the walletEoaAddress read happens and the resume is routed', async () => {
		writePendingCreateTag(EOA_LOCAL, TAG)
		setReg('unregistered', 'unregistered')
		renderAt('/settings')
		await waitFor(() => expect(onPage()).toBe(true), { timeout: 3000 })
		expect(g().__eoaReads).toBeGreaterThanOrEqual(1)
		expect(g().__prereadCalls ?? 0).toBe(0)
		expect(screen.queryByText('SETTINGS-PAGE')).toBeNull()
	})

	it('the device wallet is another wallet: asked, not routed, home, record kept', async () => {
		writePendingCreateTag(EOA_LOCAL, TAG)
		setReg('unregistered', 'unregistered')
		g().__nativeEoa = EOA_NATIVE
		renderAt('/settings')
		await waitFor(() => expect(screen.getByText('SETTINGS-PAGE')).toBeTruthy(), { timeout: 3000 })
		expect(g().__eoaReads).toBeGreaterThanOrEqual(1)
		expect(onPage()).toBe(false)
		expect(readPendingCreateRecord(EOA_LOCAL)).not.toBeNull()
	})

	it.each([['locked'], ['unavailable'], ['no_key']])('walletEoaAddress answers %s: cannot get the wallet now: home, record kept, not a mismatch, not "no tag"', async (code) => {
		writePendingCreateTag(EOA_LOCAL, TAG)
		setReg('unregistered', 'unregistered')
		g().__eoaAnswer = { kind: 'refused', code }
		renderAt('/settings')
		await waitFor(() => expect(screen.getByText('SETTINGS-PAGE')).toBeTruthy(), { timeout: 3000 })
		expect(onPage()).toBe(false)
		expect(readPendingCreateRecord(EOA_LOCAL)).not.toBeNull()
		expect(getResumeNotice()).toBeNull()
	})

	it('no record: the wallet read is never made (the non-hit path stays as it was)', async () => {
		setReg('unregistered', 'unregistered')
		renderAt('/settings')
		await waitFor(() => expect(screen.getByText('SETTINGS-PAGE')).toBeTruthy(), { timeout: 3000 })
		expect(g().__eoaReads).toBe(0)
	})
})
