/**
 * the spec 与 the decision（unit f2，两状态启动流程，合成账号）。Runtime cases on the real gate code:
 * ① plaintext current: validated, written to the page IndexedDB, read back, home;
 * ② ciphertext current, no passcode on the pre-read: the passcode page; the six digits decrypt in the PWA, then write, read back, home;
 * ③ empty (confirmed_missing) → onboarding; read failure (read_error) → held, data kept, never onboarding, no button in the shell;
 * ④ IndexedDB valid → home with zero pre-read queries.
 * Also PRR-06 (pre-read absent but another record shows ciphertext: diagnostic, no onboarding, no button) and PRR-07 (another command's
 * passcode state does not answer the pre-read). The storage, native bridge and PouchDB are replaced at their I/O boundary; the decisions
 * and the v3 decrypt are the real code. Argon2id runs as noble (the Worker bridge is replaced: jsdom has no Worker).
 * SYNTHETIC values only. The synthetic v3 envelope is the MCF3-01 vector (passcode 482913).
 */
import { webcrypto } from 'crypto'
import { TextDecoder, TextEncoder } from 'util'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import AppEntryGate from './AppEntryGate'
import { setNativeReadCapMsForTest } from '@/services/nativeReadDeadline'
import { argon2id } from '@noble/hashes/argon2.js'
import { setMnemonicKdfForTest } from '@/services/passcode/mnemonicCipherV3'
import { setPasscodeKdfForTest } from '@/services/passcode/walletWrap'

if (!(globalThis as { crypto?: { subtle?: unknown } }).crypto?.subtle) {
	Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true })
}
Object.assign(globalThis, { TextEncoder: globalThis.TextEncoder ?? TextEncoder, TextDecoder: globalThis.TextDecoder ?? TextDecoder })

const EOA_LOCAL = '0x1111111111111111111111111111111111111111'
const EOA_NATIVE = '0x2222222222222222222222222222222222222222'
const PHRASE_LOCAL = 'local synthetic phrase one'
const PHRASE_NATIVE = 'native synthetic phrase two'
// MCF3-01 synthetic vector: the phrase derives 0xd492… (ethers, real derivation inside the PWA decrypt)
const PHRASE_CIPHER = 'fog spot notable regret pizza coffee harvest ensure fog spot notable reflect'
const EOA_CIPHER = '0xd49251e1e9f4d4d5bac808861fa4ce23053c986f'
const CIPHER_ENVELOPE = {
	v: 3,
	mode: 'passcode',
	eoa: EOA_CIPHER,
	kdf: 'argon2id/m=32768/t=3/p=1/dkLen=32',
	salt: 'AAECAwQFBgcICQoLDA0ODw==',
	iv: 'AAECAwQFBgcICQoL',
	alg: 'AES-256-GCM',
	ct: 'diJrzOt3Kj4OV+2RgkYviy/MVT7Zv9/sEdeDl58hRg1GChr8OLJv/xs5AEXM9cvzWIZVCHKjDsW1UB8AqBKhqhVUpOImaTLkmq816W0abAHJvt5SzkAnyYQEys0=',
}
const PASSCODE_OK = '482913'
const PASSCODE_WRONG = '111111'

jest.setTimeout(90_000)

jest.mock('../locale/beamioLocale', () => ({ tu: (key: string) => key }))
jest.mock('@/locale/beamioLocale', () => ({ tu: (key: string) => key }), { virtual: true })
// 模块加载桩：argon2 worker bridge 含 import.meta（Jest 无法解析）。Argon2id 经 setMnemonicKdfForTest / setPasscodeKdfForTest 注入，见下方。
jest.mock('@/services/argon2WorkerBridge', () => ({}))
const argon2Test = async (password: Uint8Array, salt: Uint8Array, opts: { m: number; t: number; p: number; dkLen: number }) =>
	Uint8Array.from(argon2id(password, salt, { m: opts.m, t: opts.t, p: opts.p, dkLen: opts.dkLen }))
beforeAll(() => {
	setMnemonicKdfForTest(argon2Test)
	setPasscodeKdfForTest(argon2Test)
})
afterAll(() => {
	setMnemonicKdfForTest(null)
	setPasscodeKdfForTest(null)
})
// The decrypt is the real code (f1 openMnemonicV3: envelope check, Argon2id, AES-256-GCM with the EOA-bound AAD). Only the phrase-to-EOA
// derivation of the one synthetic phrase is a fixture: ethers cannot derive under jsdom (Buffer/Uint8Array realm). The real derivation
// is covered by the node test (passcode/mnemonicCipherV3 vectors); any other phrase keeps the real derivation.
jest.mock('ethers', () => {
	const actual = jest.requireActual('ethers')
	class FixtureWallet extends actual.Wallet {
		static fromPhrase(phrase: string, provider?: unknown) {
			if (phrase.trim() === 'fog spot notable regret pizza coffee harvest ensure fog spot notable reflect') {
				return { address: '0xd49251e1e9f4d4d5bac808861fa4ce23053c986f' }
			}
			return actual.Wallet.fromPhrase(phrase, provider)
		}
	}
	return { ...actual, Wallet: FixtureWallet }
})
// The passcode documents: the production store is IndexedDB (not in jsdom). The page's counter uses the real passcodeAttemptStore over a Map.
jest.mock('@/services/passcode/passcodeWrapStore', () => {
	const actual = jest.requireActual('../services/passcode/passcodeWrapStore')
	const mapDb = () => {
		const m = () => (globalThis as { __attemptDb?: Map<string, unknown> }).__attemptDb!
		return {
			get: async (k: string) => m().get(k),
			put: async (k: string, v: unknown) => {
				m().set(k, v)
			},
			delete: async (k: string) => {
				m().delete(k)
			},
		}
	}
	return { ...actual, idbKeyValueDb: () => mapDb() }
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
	checkStorageWithStatus: jest.fn(async () => ({ status: 'empty' })),
	checkStorageWithStatusWithTimeout: jest.fn(async () => ({ status: 'empty' })),
	checkStorageWithTransientRetry: async () => {
		const g = globalThis as { __idbPage?: unknown; __pageSeq?: unknown[]; __hang?: boolean; __hangResolve?: (v: unknown) => void }
		// a stalled read (in flight until the test resolves it), then a sequence of page reads, then the steady __idbPage
		if (g.__hang) return new Promise((resolve) => { g.__hangResolve = resolve })
		if (g.__pageSeq && g.__pageSeq.length) return g.__pageSeq.shift()
		return g.__idbPage
	},
	persistPageIdbMnemonic: async (_record: unknown, phrase: string) => {
		const g = globalThis as { __persistCalls?: { n: number; phrases: string[] } }
		g.__persistCalls!.n += 1
		g.__persistCalls!.phrases.push(phrase)
		return (globalThis as { __writeVerdict?: string }).__writeVerdict ?? 'verified'
	},
	// M6: a ciphertext pre-read is written to the page IndexedDB as the passcode record (the envelope), never as plaintext; the record's own
	// sync sends the one cipher+passcode request. Only the account and the passcode's length are recorded (never the passcode or the phrase).
	persistPageIdbPasscodeRecord: async (_record: unknown, _phrase: string, eoa: string, passcode: string) => {
		const g = globalThis as { __passcodeRecordCalls?: { n: number; eoas: string[]; passcodeDigits: number[] } }
		g.__passcodeRecordCalls!.n += 1
		g.__passcodeRecordCalls!.eoas.push(eoa)
		g.__passcodeRecordCalls!.passcodeDigits.push(passcode.length)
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
	ensureShellChatState: () => Promise.resolve('chat_unavailable'),
	shellChatBlockedNow: () => true,
}), { virtual: true })
jest.mock('@/services/nativeChatRouteRegister', () => ({
	helloWithinWindow: () => true,
	onHelloValid: () => () => undefined,
	getCachedHello: () => undefined,
	getCachedHelloRaw: () => undefined,
	// nativeApp: the shell's own declaration of its platform (hello ack); a test sets globalThis.__nativeApp
	probeNativeCapabilities: async () => ({ answered: true, capabilities: ['identity.native-keys.v1'], nativeApp: (globalThis as { __nativeApp?: unknown }).__nativeApp }),
	requestNativeAck: jest.fn(async () => ({ kind: 'none' })),
}), { virtual: true })
jest.mock('@/services/nativeWallet', () => ({
	NATIVE_WALLET_READY_EVENT: 'beamio:native-wallet-ready',
	notifyNativeWalletReady: jest.fn(),
	publicWalletSeed: (eoa: string) => ({ profiles: [{ keyID: eoa, isPrimary: true }] }),
	reachNativeWallet: async () => ({ status: 'unknown' }),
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
jest.mock('@/components/PasscodeLockScreen', () => () => null, { virtual: true })
jest.mock('@/services/walletVaultEvents', () => ({ VAULT_LOCKED_EVENT: 'beamio:vault-locked' }), { virtual: true })
jest.mock('@/components/SplashScreen', () => () => null, { virtual: true })
jest.mock('@/components/EmbeddedPwaUpdateBanner', () => ({ EmbeddedPwaUpdateBanner: () => null }), { virtual: true })
jest.mock('@/pages/Home/LoadingPage', () => {
	const R = require('react')
	return () => R.createElement('div', null, 'ONBOARDING-PAGE')
}, { virtual: true })
jest.mock('@/utils/cashTreesNativeNfc', () => ({ isCashTreesNativeWebView: () => true, getCashTreesNativeNfcHost: () => null }), { virtual: true })
jest.mock('@/utils/cashTreesNativePwaLog', () => ({
	publishNativePwaLog: (_level: string, message: string) => {
		;(globalThis as { __logs?: string[] }).__logs!.push(String(message))
	},
}), { virtual: true })
jest.mock('@/services/shellContext', () => ({ isShellContext: () => true }), { virtual: true })
jest.mock('@/services/shellStoreWait', () => {
	const actual = jest.requireActual('../services/shellStoreWait')
	return { ...actual, nativeStoreWaitDelayMs: () => 0, splashDeadlineAction: actual.splashDeadlineAction }
}, { virtual: true })
jest.mock('@/services/shellMnemonicSync', () => {
	const actual = jest.requireActual('../services/shellMnemonicSync')
	return {
		...actual,
		pageSyncPayload: (ev: { kind: string; phrase?: string; eoa?: string }) => (ev.kind === 'valid' && ev.phrase && ev.eoa ? { phrase: ev.phrase, eoa: ev.eoa } : null),
		shellMnemonicSync: {
			...actual.shellMnemonicSync,
			syncCipher: async (cipher: Record<string, unknown>, eoa: string) => {
				const g = globalThis as { __cipherCalls?: Array<{ cipher: Record<string, unknown>; eoa: string }>; __cipherAnswers?: unknown[] }
				g.__cipherCalls!.push({ cipher, eoa })
				const list = g.__cipherAnswers ?? []
				return list.length > 1 ? list.shift() : (list[0] ?? { kind: 'synced', tx: 1 })
			},
			sync: async (phrase: string, eoa: string) => {
				const g = globalThis as { __syncCalls?: Array<{ phrase: string; eoa: string }>; __syncAnswers?: unknown[] }
				g.__syncCalls!.push({ phrase, eoa })
				const list = g.__syncAnswers ?? []
				return list.length > 1 ? list.shift() : (list[0] ?? { kind: 'synced', tx: 1 })
			},
		},
	}
}, { virtual: true })
jest.mock('@/services/nativeRecovery', () => ({
	queryNativeWalletStatus: async () => {
		;(globalThis as { __calls?: { walletStatus: number } }).__calls!.walletStatus += 1
		const eoa = (globalThis as { __walletEoa?: string }).__walletEoa
		return { status: (globalThis as { __walletStatus?: string }).__walletStatus ?? 'no_key', ...(eoa ? { eoa } : {}) }
	},
	nativeRecoveryOpen: jest.fn(),
	onNativeRecoveryResult: jest.fn(() => () => undefined),
	recoveryOpenErrorKey: () => '',
	nativeRecoveryCopyKey: () => null,
	queryNativeWalletState: jest.fn(async () => ({ status: 'unknown' })),
	queryNativePasscodeStatus: async () => {
		const g = globalThis as { __calls?: { passcode: number }; __passcode?: unknown; __passcodeAfterMs?: number }
		g.__calls!.passcode += 1
		if (g.__passcodeAfterMs) await new Promise((resolve) => setTimeout(resolve, g.__passcodeAfterMs))
		return g.__passcode ?? { walletState: 'not_reported', hasKey: 'not_reported' }
	},
	queryNativeMnemonicPreread: async () => {
		const g = globalThis as { __calls?: { preread: number }; __prereadAnswers?: unknown[] }
		g.__calls!.preread += 1
		const list = g.__prereadAnswers ?? []
		const item = (list.length > 1 ? list.shift() : (list[0] ?? { kind: 'unknown' })) as { answerAfterMs?: number; answer?: unknown; hangForever?: boolean }
		// test items: { answerAfterMs, answer } answers late (a timeout past the cap); { hangForever } never answers
		if (item && typeof item === 'object' && item.hangForever) return new Promise(() => undefined)
		// deferred: the answer is released by the test (no timer race): (globalThis as any).__deferredResolvers.shift()(answer)
		if (item && typeof item === 'object' && 'deferred' in (item as object)) {
			return new Promise((resolve) => {
				;(globalThis as { __deferredResolvers?: Array<(v: unknown) => void> }).__deferredResolvers!.push(resolve)
			})
		}
		if (item && typeof item === 'object' && 'answerAfterMs' in item) {
			await new Promise((resolve) => setTimeout(resolve, item.answerAfterMs))
			return item.answer
		}
		return item
	},
}), { virtual: true })
jest.mock('@/utils/ephemeralCouponClaimWallet', () => ({ ensureEphemeralWalletForCouponClaim: jest.fn() }), { virtual: true })
jest.mock('@/utils/beamioWalletReadyEvent', () => ({ BEAMIO_WALLET_READY_EVENT: 'beamio:wallet-ready', dispatchBeamioWalletReady: jest.fn() }), { virtual: true })
jest.mock('@/utils/consumerWalletGate', () => {
	const fixtures: Record<string, string> = {
		'local synthetic phrase one': '0x1111111111111111111111111111111111111111',
		'native synthetic phrase two': '0x2222222222222222222222222222222222222222',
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

const pageLocal = () => ({ status: 'loaded', data: { mnemonicPhrase: PHRASE_LOCAL, profiles: [{ keyID: EOA_LOCAL }], beamio: {} } })

function renderAt(path: string) {
	return render(
		<MemoryRouter initialEntries={[path]}>
			<Routes>
				<Route element={<AppEntryGate />}>
					<Route path="/home" element={<div>HOME-PAGE</div>} />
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
	g.__passcode = undefined
	g.__calls = { preread: 0, walletStatus: 0, passcode: 0 }
	g.__persistCalls = { n: 0, phrases: [] }
	g.__passcodeRecordCalls = { n: 0, eoas: [], passcodeDigits: [] }
	g.__syncCalls = []
	g.__pendingMarks = []
	g.__logs = []
	g.__pageSeq = []
	g.__hang = false
	g.__attemptDb = new Map()
	g.__cipherCalls = []
	g.__cipherAnswers = []
	g.__deferredResolvers = []
	g.__passcodeAfterMs = 0
	g.__syncAnswers = []
	g.__syncCalls = []
})

const settle = (ms: number) => act(async () => {
	await new Promise((resolve) => setTimeout(resolve, ms))
})
const g = globalThis as Record<string, any>

// S25 D1 (synthetic values only). A native plaintext that is a confirmed invalid BIP-39 phrase (`invalid`) is no usable phrase, and only the
// start route may confirm an onboarding on it (acceptInvalid); every other caller, and every other native or page state, waits. Nothing is
// written, and no account is created, on any of these paths. The page store, native bridge and the real gate code are as in the suite above.
describe('S25 D1: both sides corrupt → onboarding (existing page only); every other combination holds or waits', () => {
	const declare = (platform: 'ios' | 'android' | null) => {
		;(globalThis as { __nativeApp?: unknown }).__nativeApp = platform ? { platform, version: '1.0', build: '1' } : undefined
	}
	afterEach(() => {
		declare(null)
		;(globalThis as { __walletEoa?: string }).__walletEoa = undefined
	})
	const noWrites = () => {
		expect(g.__persistCalls.n).toBe(0)
		expect(g.__passcodeRecordCalls.n).toBe(0)
		expect(g.__syncCalls.length).toBe(0)
	}

	it('A1 page absent + native invalid + walletStatus no_key: the start confirms once more and goes to onboarding; nothing written, no account created', async () => {
		g.__prereadAnswers = [{ kind: 'invalid' }]
		g.__walletStatus = 'no_key'
		renderAt('/home')
		await waitFor(() => expect(screen.getByText('ONBOARDING-PAGE')).toBeTruthy(), { timeout: 8000 })
		expect(screen.queryByText('HOME-PAGE')).toBeNull()
		expect(g.__calls.preread).toBe(2)
		noWrites()
	})

	it('A2 page read reports invalid_phrase (the page is corrupt too) + native invalid + no_key: onboarding, nothing written', async () => {
		g.__idbPage = { status: 'unavailable', reason: 'invalid_phrase' }
		g.__prereadAnswers = [{ kind: 'invalid' }]
		g.__walletStatus = 'no_key'
		renderAt('/home')
		await waitFor(() => expect(screen.getByText('ONBOARDING-PAGE')).toBeTruthy(), { timeout: 8000 })
		expect(screen.queryByText('HOME-PAGE')).toBeNull()
		noWrites()
	})

	it('A3 page absent + native invalid + walletStatus not_ready: onboarding (the not_ready branch of the three-way)', async () => {
		g.__prereadAnswers = [{ kind: 'invalid' }]
		g.__walletStatus = 'not_ready'
		renderAt('/home')
		await waitFor(() => expect(screen.getByText('ONBOARDING-PAGE')).toBeTruthy(), { timeout: 8000 })
		noWrites()
	})

	it.each([['unlocked'], ['phrase_only']])('A4 page absent + native invalid + walletStatus %s: hold (no home on the address, no onboarding), nothing written', async (status) => {
		declare('android')
		g.__prereadAnswers = [{ kind: 'invalid' }]
		g.__walletStatus = status
		g.__walletEoa = EOA_NATIVE
		renderAt('/home')
		await waitFor(() => expect(g.__logs.some((l: string) => /onboarding confirmation read=invalid/.test(l))).toBe(true), { timeout: 8000 })
		await settle(400)
		expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
		expect(screen.queryByText('HOME-PAGE')).toBeNull()
		noWrites()
	})

	it('A5 page absent + native invalid + walletStatus locked: the unlock wait, no onboarding, no home, nothing written', async () => {
		g.__prereadAnswers = [{ kind: 'invalid' }]
		g.__walletStatus = 'locked'
		renderAt('/home')
		await waitFor(() => expect(g.__logs.some((l: string) => /onboarding confirmation read=invalid/.test(l))).toBe(true), { timeout: 8000 })
		await settle(400)
		expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
		expect(screen.queryByText('HOME-PAGE')).toBeNull()
		noWrites()
	})

	it('A6 page absent + native invalid + walletStatus unknown: waits (retry), no onboarding', async () => {
		g.__prereadAnswers = [{ kind: 'invalid' }]
		g.__walletStatus = 'unknown'
		renderAt('/home')
		await settle(1500)
		expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
		expect(screen.queryByText('HOME-PAGE')).toBeNull()
		noWrites()
	})

	it('A7 page unreadable (read_failed, the :1766 route) + native invalid: wait, never onboarding (the confirmation does not accept invalid there)', async () => {
		g.__idbPage = { status: 'unavailable', reason: 'read_failed' }
		g.__prereadAnswers = [{ kind: 'invalid' }]
		g.__walletStatus = 'no_key'
		renderAt('/home')
		await waitFor(() => expect(g.__logs.some((l: string) => /onboarding confirmation read=invalid/.test(l))).toBe(true), { timeout: 8000 })
		await settle(400)
		expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
		expect(screen.queryByText('HOME-PAGE')).toBeNull()
		noWrites()
	})

	// D142 B3 (T3-1, J489 W2): the keyID-mismatch hold is retired. A valid page mnemonic is the account: the home on its derived EOA, nothing written
	it('A8 (T3-1) page holds a valid phrase whose EOA differs from the stored keyID + native invalid: the home on the phrase account, nothing written', async () => {
		g.__idbPage = { status: 'loaded', data: { mnemonicPhrase: PHRASE_LOCAL, profiles: [{ keyID: EOA_NATIVE }], beamio: {} } }
		g.__prereadAnswers = [{ kind: 'invalid' }]
		g.__walletStatus = 'no_key'
		renderAt('/home')
		await waitFor(() => expect(g.__logs.some((l: string) => /page_mnemonic_keyid_mismatch/.test(l))).toBe(true), { timeout: 8000 })
		await settle(400)
		expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
		expect(screen.queryByText('HOME-PAGE')).not.toBeNull()
		noWrites()
	})

	it('A9 page absent + an injected read_error: still a wait, no onboarding, nothing written (unchanged)', async () => {
		g.__prereadAnswers = [{ kind: 'unknown', reason: 'read_error' }]
		g.__walletStatus = 'no_key'
		renderAt('/home')
		await settle(1500)
		expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
		expect(screen.queryByText('HOME-PAGE')).toBeNull()
		noWrites()
	})

	it('A10 page absent + an unknown with no reason (the shape of a legal 15/18/21-word phrase today): wait, never invalid, no onboarding', async () => {
		g.__prereadAnswers = [{ kind: 'unknown' }]
		g.__walletStatus = 'no_key'
		renderAt('/home')
		await settle(1500)
		expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
		expect(screen.queryByText('HOME-PAGE')).toBeNull()
		expect(g.__logs.some((l: string) => /onboarding confirmation read=invalid/.test(l))).toBe(false)
		noWrites()
	})

	it.each([['invalid'], ['absent']])('A11 native %s after a valid page read in this session: the native-ready re-run with the page now empty holds (sessionSawValidRef), no onboarding, no write', async (kind) => {
		// pass 1: a valid page mnemonic (the harness fixture for PHRASE_LOCAL, EOA_LOCAL) enters home and sets sessionSawValidRef
		g.__idbPage = { status: 'loaded', data: { mnemonicPhrase: PHRASE_LOCAL, profiles: [{ keyID: EOA_LOCAL, isPrimary: true }], beamio: {} } }
		g.__walletStatus = 'no_key'
		renderAt('/home')
		await waitFor(() => expect(screen.getByText('HOME-PAGE')).toBeTruthy(), { timeout: 8000 })
		await settle(400)
		const writesBefore = g.__persistCalls.n
		// pass 2: the page now reads empty; the native-ready event re-runs the start with the native answer under test
		g.__idbPage = { status: 'empty' }
		g.__prereadAnswers = [{ kind }]
		await act(async () => {
			window.dispatchEvent(new Event('beamio:native-wallet-ready'))
		})
		await settle(1200)
		expect(g.__logs.some((l: string) => /session_read_valid_page_mnemonic/.test(l))).toBe(true)
		expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
		expect(g.__persistCalls.n).toBe(writesBefore)
		expect(g.__passcodeRecordCalls.n).toBe(0)
	})
	// r2 (real entry; a guard that holds before and after the r2 fix): the native invalid answer is decided on the start route. The sealed-copy
	// check (nativeNoKeyRoute, the other caller of an invalid answer) is not reached on this path: its judgement needs a start route that passed
	// through, and an invalid answer never does. Two pre-reads only (the start and its confirmation); no sealed-copy log line.
	it('A12 native invalid on the start route is decided there: two pre-reads, the sealed-copy check is not run, onboarding only via the start route', async () => {
		g.__prereadAnswers = [{ kind: 'invalid' }]
		g.__walletStatus = 'no_key'
		renderAt('/home')
		await waitFor(() => expect(screen.getByText('ONBOARDING-PAGE')).toBeTruthy(), { timeout: 8000 })
		expect(screen.queryByText('HOME-PAGE')).toBeNull()
		expect(g.__calls.preread).toBe(2)
		expect(g.__logs.some((l: string) => /native start route=onboard/.test(l))).toBe(true)
		expect(g.__logs.some((l: string) => /sealed-copy check/.test(l))).toBe(false)
		noWrites()
	})
})
