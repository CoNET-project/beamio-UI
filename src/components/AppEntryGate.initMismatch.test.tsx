/**
 * Gate level (synthetic accounts only). The G1 local home starts the identity-only init with the local home's own account,
 * and an address_mismatch from that init only logs: the local home stays, no startup wait. The fixtures are the resume-create ones
 * (the native bridge, the page store and the loading screen are stubs); the gate and its decisions are the real code.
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
	reachNativeWallet: (...a: unknown[]) => {
		;(globalThis as any).__reachArgs = [...((globalThis as any).__reachArgs ?? []), a[0]]
		const g = globalThis as any
		g.__reach = (g.__reach ?? 0) + 1
		if (g.__reach > 50) {
			g.__runaway = true
			return new Promise(() => undefined) // never answers: the loop stops here
		}
		if (g.__reachMode === 'not_ready') return Promise.resolve({ status: 'not_ready', notReadyReason: 'g1_uninitialized' })
		if (g.__reachMode === 'no_key') return Promise.resolve({ status: 'no_key' })
		if (g.__reachMode === 'locked') return Promise.resolve({ status: 'locked', eoa: g.__reachUnlocked })
			// S16 R3 (J816 2): an unlocked answer that carries no account (no eoa field)
			if (g.__reachMode === 'unlocked_no_eoa') return Promise.resolve({ status: 'unlocked' })
		if (g.__reachUnlocked) return Promise.resolve({ status: 'unlocked', eoa: g.__reachUnlocked })
		return g.__reachHold ? new Promise(() => undefined) : Promise.resolve({ status: 'unknown' })
	},
	rememberNativeEoa: jest.fn(),
	releaseInitLockedHold: jest.fn(),
	takeInitRefusal: () => {
		const g = globalThis as any
		const r = g.__refusal ?? null
		g.__refusal = null
		return r
	},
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

describe('the G1 local home keeps its account and an address_mismatch from the init only logs', () => {
	const g = globalThis as Record<string, any>
	const renderHome = () =>
		render(
			<MemoryRouter initialEntries={['/settings']}>
				<Routes>
					<Route element={<AppEntryGate />}>
						<Route path="/settings" element={<div>SETTINGS-PAGE</div>} />
					</Route>
				</Routes>
			</MemoryRouter>,
		)
	const settleMs = (ms: number) =>
		act(async () => {
			await new Promise((resolve) => setTimeout(resolve, ms))
		})
	/** the G1 wallet reached from the local home: the page mnemonic (EOA_NATIVE) is the local home account */
	const g1LocalHome = () => {
		g.__idbPage = { status: 'empty' }
		g.__prereadAnswers = [{ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE }]
		g.__reachMode = 'not_ready'
	}
	const startupWaitLogged = () => (g.__logs as string[]).some((m) => m.includes('address mismatch') && m.includes('startup wait'))

	beforeEach(() => {
		g.__logs = []
		g.__refusal = null
		g.__reachArgs = []
		g.__readyEvents = 0
	})

	it('G1 coldStartPageValidHintMismatchNoHome: an address_mismatch keeps the local home, with no startup wait', async () => {
		g.__refusal = 'address_mismatch'
		g1LocalHome()
		renderHome()
		await waitFor(() => expect(screen.getByText('SETTINGS-PAGE')).toBeTruthy(), { timeout: 3000 })
		await waitFor(() => expect(g.__reach).toBe(1), { timeout: 1000 })
		await settleMs(100)
		expect(screen.getByText('SETTINGS-PAGE')).toBeTruthy()
		expect(startupWaitLogged()).toBe(false)
		expect((g.__logs as string[]).some((m) => m.includes('address_mismatch'))).toBe(true)
	})

	it('G2 localHomePassesPageAccount: the reach for the local home receives the local home account', async () => {
		g1LocalHome()
		renderHome()
		await waitFor(() => expect(g.__reach).toBe(1), { timeout: 3000 })
		expect(g.__reachArgs[0]).toBe(EOA_NATIVE)
	})

	it('G3 beatSurvivesMismatch: after a mismatch the 30 s beat still asks, and an unlocked answer sends the ready event', async () => {
		const beats: Array<() => void> = []
		const realSet = window.setInterval.bind(window)
		const spy = jest.spyOn(window, 'setInterval').mockImplementation(((fn: () => void, ms?: number) => {
			if (ms === 30_000) {
				beats.push(fn)
				return 0 as never
			}
			return realSet(fn, ms)
		}) as never)
		g.__refusal = 'address_mismatch'
		g1LocalHome()
		renderHome()
		await waitFor(() => expect(g.__reach).toBe(1), { timeout: 3000 })
		await settleMs(100)
		expect(screen.getByText('SETTINGS-PAGE')).toBeTruthy()
		expect(startupWaitLogged()).toBe(false)
		expect(beats.length).toBeGreaterThan(0)
		g.__reachMode = undefined
		g.__reachUnlocked = EOA_NATIVE
		await act(async () => {
			beats.forEach((f) => f())
		})
		await settleMs(100)
		spy.mockRestore()
		expect(g.__reach).toBeGreaterThanOrEqual(2)
		expect(g.__readyEvents).toBeGreaterThanOrEqual(1)
		expect(screen.getByText('SETTINGS-PAGE')).toBeTruthy()
	})
})

/**
 * S16 evidence 2 (R3, J816 2): an unlocked answer for another account withholds the ready event; the own account, and an unlocked answer
 * with no account, still send it. Synthetic values only. Evidence 1 (no persisted address, the phrase still reaches the shell over pwaWalletSync) is pinned in
 * services/s16NoKeyHandoff.test.ts: the first-home sync runs from Home, which this harness does not mount.
 */
describe('S16 evidence 2: an unlocked answer for another account', () => {
	const g = globalThis as Record<string, any>
	beforeEach(() => {
		g.__reachArgs = []
	})

	it('S16-2 unlockedOtherAccountWithholdsReady: the local home (EOA_NATIVE) is answered unlocked for EOA_OLD, so no ready event is sent and the log says so', async () => {
		g.__idbPage = { status: 'empty' }
		g.__prereadAnswers = [{ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE }]
		g.__reachMode = undefined
		g.__reachUnlocked = EOA_OLD
		renderAt('/settings')
		await waitFor(() => expect(screen.getByText('SETTINGS-PAGE')).toBeTruthy(), { timeout: 3000 })
		await waitFor(() => expect(g.__reachArgs).toContain(EOA_NATIVE), { timeout: 3000 })
		await settle(150)
		expect(g.__readyEvents).toBe(0)
		expect((g.__logs as string[]).some((m) => m.includes('ready withheld'))).toBe(true)
	})

	it('S16-2b withheldThenOwnAccountSendsReady: after a withheld answer, the own account answered by the next beat sends the ready event once', async () => {
		const beats: Array<() => void> = []
		const realSet = window.setInterval.bind(window)
		const spy = jest.spyOn(window, 'setInterval').mockImplementation(((fn: () => void, ms?: number) => {
			if (ms === 30_000) {
				beats.push(fn)
				return 0 as never
			}
			return realSet(fn, ms)
		}) as never)
		try {
			g.__idbPage = { status: 'empty' }
			g.__prereadAnswers = [{ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE }]
			g.__reachMode = undefined
			g.__reachUnlocked = EOA_OLD
			renderAt('/settings')
			await waitFor(() => expect(g.__reachArgs).toContain(EOA_NATIVE), { timeout: 3000 })
			await settle(150)
			expect(g.__readyEvents).toBe(0)
			g.__reachUnlocked = EOA_NATIVE
			await act(async () => {
				beats.forEach((f) => f())
			})
			await settle(150)
			expect(g.__readyEvents).toBe(1)
			expect(screen.getByText('SETTINGS-PAGE')).toBeTruthy()
		} finally {
			spy.mockRestore()
		}
	})

	it('S16-2c unlockedWithoutAccountSendsReady: an unlocked answer with no account is not a mismatch, so the ready event is still sent (status quo)', async () => {
		g.__idbPage = { status: 'empty' }
		g.__prereadAnswers = [{ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE }]
		g.__reachMode = 'unlocked_no_eoa'
		renderAt('/settings')
		await waitFor(() => expect(screen.getByText('SETTINGS-PAGE')).toBeTruthy(), { timeout: 3000 })
		await waitFor(() => expect(g.__reachArgs).toContain(EOA_NATIVE), { timeout: 3000 })
		await waitFor(() => expect(g.__readyEvents).toBeGreaterThanOrEqual(1), { timeout: 3000 })
	})

	it('S16-2d unlockedSameAccountOtherCaseSendsReady: the same account answered in another letter case sends the ready event', async () => {
		const MIXED = '0xabcdef0123456789abcdef0123456789abcdef01'
		g.__idbPage = { status: 'empty' }
		g.__prereadAnswers = [{ kind: 'valid', eoa: MIXED, phrase: 'mixed synthetic phrase' }]
		g.__reachMode = undefined
		g.__reachUnlocked = '0x' + MIXED.slice(2).toUpperCase()
		renderAt('/settings')
		await waitFor(() => expect(screen.getByText('SETTINGS-PAGE')).toBeTruthy(), { timeout: 3000 })
		await waitFor(() => expect(g.__reachArgs).toContain(MIXED), { timeout: 3000 })
		await waitFor(() => expect(g.__readyEvents).toBeGreaterThanOrEqual(1), { timeout: 3000 })
	})

	it('S16-2e staleReachedMemoryDoesNotBlockNextAsk: after a withheld answer for another account, the next entry asks the native side again', async () => {
		const beats: Array<() => void> = []
		const realSet = window.setInterval.bind(window)
		const spy = jest.spyOn(window, 'setInterval').mockImplementation(((fn: () => void, ms?: number) => {
			if (ms === 30_000) {
				beats.push(fn)
				return 0 as never
			}
			return realSet(fn, ms)
		}) as never)
		try {
			g.__idbPage = { status: 'empty' }
			g.__prereadAnswers = [{ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE }]
			g.__reachMode = undefined
			g.__reachUnlocked = EOA_NATIVE
			renderAt('/settings')
			await waitFor(() => expect(g.__readyEvents).toBeGreaterThanOrEqual(1), { timeout: 3000 })
			await settle(150)
			const readyAfterOwn = g.__readyEvents
			g.__reachUnlocked = EOA_OLD
			await act(async () => {
				beats.forEach((f) => f())
			})
			await settle(150)
			expect(g.__readyEvents).toBe(readyAfterOwn)
			const reachBefore = g.__reach
			window.dispatchEvent(new Event('beamio:native-wallet-ready'))
			await waitFor(() => expect(g.__reach).toBeGreaterThan(reachBefore), { timeout: 3000 })
			expect(g.__reachArgs[g.__reachArgs.length - 1]).toBe(EOA_NATIVE)
		} finally {
			spy.mockRestore()
		}
	})
})
