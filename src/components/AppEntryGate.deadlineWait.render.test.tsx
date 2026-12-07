/**
 * F4 (2026-12-06): a start that waits on a read or a write ends at the 12 s read deadline and goes to the existing onboarding, with the
 * stored data kept and nothing removed. The four waits: a write that is not confirmed (write_failed), the hold of a pre-read absent with
 * walletStatus unlocked or phrase_only, the store that is migrating or whose import is not done (page read, native_store_pending), and the
 * same wait before the deadline (it still holds). The clock is a fake clock. The harness is the one of AppEntryGate.startupTwoState.test.tsx
 * (the storage, native bridge and PouchDB are replaced at their I/O boundary; the gate code is the production code). Synthetic values only.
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
	setPageWritePermit: (permit: unknown) => {
		;(globalThis as { __permits?: unknown[] }).__permits!.push(permit)
	},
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
	g.__permits = []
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

const flush = async (): Promise<void> => {
	await act(async () => {
		for (let i = 0; i < 40; i++) await Promise.resolve()
	})
}
const advance = async (ms: number): Promise<void> => {
	await act(async () => {
		jest.advanceTimersByTime(ms)
	})
	await flush()
}
// Small steps: a re-read that starts in one step continues (its promise chain) before the next timer is due. A single long advance would
// run the deadline timer before the re-read it is waiting for.
const advanceSteady = async (ms: number): Promise<void> => {
	for (let elapsed = 0; elapsed < ms; elapsed += 250) await advance(250)
}
const advanceUntil = async (done: () => boolean, maxMs = 60_000): Promise<void> => {
	for (let elapsed = 0; elapsed < maxMs && !done(); elapsed += 250) await advance(250)
}
const logged = (fragment: string): boolean => g.__logs.some((message: string) => message.includes(fragment))
const countLogged = (fragment: string): number => g.__logs.filter((message: string) => message.includes(fragment)).length

describe('F4: a wait ends at the 12 s read deadline and goes to the onboarding (fake clock, stored data kept)', () => {
	beforeEach(() => {
		jest.useFakeTimers()
	})
	afterEach(() => {
		jest.useRealTimers()
	})

	it('write_failed: the pre-read valid and the page write not confirmed: entered on the pre-read account in memory at once (no 12 s wait, no onboarding); one write attempt, for that phrase only; no permit', async () => {
		g.__prereadAnswers = [{ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE }]
		g.__writeVerdict = 'write_failed'
		renderAt('/home')
		await flush()
		// (a) the entry is on the pre-read account (its mnemonic), in memory: the home is shown without waiting for the 12 s mark
		expect(logged('entering on the pre-read account in memory')).toBe(true)
		expect(screen.getByText('HOME-PAGE')).toBeTruthy()
		await advance(11_000)
		await advance(1_500)
		expect(screen.getByText('HOME-PAGE')).toBeTruthy()
		expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
		// (b) zero writes beyond the one attempt the pre-read flow made
		expect(g.__persistCalls.n).toBe(1)
		// (c) no write permit opened (only null resets are allowed)
		expect((g.__permits as unknown[]).filter((p) => p !== null)).toEqual([])
		// (d) no write into another account's group: the only phrase written is the pre-read one
		expect(g.__persistCalls.phrases).toEqual([PHRASE_NATIVE])
	})

	it('hold (pre-read absent, walletStatus unlocked): held until 12 s, then the onboarding; no account is written', async () => {
		g.__prereadAnswers = [{ kind: 'absent' }]
		g.__walletStatus = 'unlocked'
		renderAt('/home')
		await flush()
		await advance(11_000)
		expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
		expect(screen.queryByText('HOME-PAGE')).toBeNull()
		await advance(1_500)
		expect(screen.getByText('ONBOARDING-PAGE')).toBeTruthy()
		expect(screen.queryByText('HOME-PAGE')).toBeNull()
		expect(g.__persistCalls.n).toBe(0)
	})
})

describe('a native lock between two waits of the same kind ends the earlier clock (fake clock, stored data kept)', () => {
	beforeEach(() => {
		jest.useFakeTimers()
	})
	afterEach(() => {
		jest.useRealTimers()
	})

	it('a read failure again after a lock of more than 12 s waits its own 12 s; the earlier failure does not count', async () => {
		g.__prereadAnswers = [{ kind: 'unknown', reason: 'not_ready' }, { kind: 'locked' }]
		renderAt('/home')
		await flush()
		// the native side stays locked for longer than the 12 s mark of the first failure
		await advanceSteady(20_000)
		expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
		// the read fails again after the lock: this failure starts its own clock
		const waitsBefore = countLogged('(not_ready): retry, no verdict')
		g.__prereadAnswers = [{ kind: 'unknown', reason: 'not_ready' }]
		await advanceUntil(() => countLogged('(not_ready): retry, no verdict') > waitsBefore || screen.queryByText('ONBOARDING-PAGE') !== null)
		expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
		await advanceSteady(11_000)
		expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
		await advanceSteady(1_500)
		expect(screen.getByText('ONBOARDING-PAGE')).toBeTruthy()
		expect(screen.queryByText('HOME-PAGE')).toBeNull()
	})

	it('a hold again after a lock of more than 12 s waits its own 12 s; the earlier hold does not count', async () => {
		g.__prereadAnswers = [{ kind: 'absent' }]
		g.__walletStatus = 'unlocked'
		renderAt('/home')
		await flush()
		await advanceSteady(1_000)
		g.__prereadAnswers = [{ kind: 'locked' }]
		await advanceSteady(20_000)
		expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
		// the hold is entered again after the lock: it starts its own clock
		const holdsBefore = countLogged('has no readable wallet record here: hold')
		g.__prereadAnswers = [{ kind: 'absent' }]
		await advanceUntil(() => countLogged('has no readable wallet record here: hold') > holdsBefore || screen.queryByText('ONBOARDING-PAGE') !== null)
		expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
		await advanceSteady(11_000)
		expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
		await advanceSteady(1_500)
		expect(screen.getByText('ONBOARDING-PAGE')).toBeTruthy()
		expect(screen.queryByText('HOME-PAGE')).toBeNull()
		expect(g.__persistCalls.n).toBe(0)
	})
})

describe('a wait after a recovered read failure starts its own 12 s clock (fake clock, stored data kept)', () => {
	beforeEach(() => {
		jest.useFakeTimers()
	})
	afterEach(() => {
		jest.useRealTimers()
	})

	// the first read fails (the read clock starts), then the native side reports locked: a lock is a legitimate wait and the
	// read failure has recovered. The lock ends after the 12 s mark of the failure.
	const failThenLock = async (): Promise<void> => {
		g.__prereadAnswers = [{ kind: 'unknown', reason: 'not_ready' }, { kind: 'locked' }]
		renderAt('/home')
		await flush()
		await advanceSteady(13_000)
		expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
	}

	it('a persistent read failure still goes to the onboarding at the 12 s deadline', async () => {
		g.__prereadAnswers = [{ kind: 'unknown', reason: 'not_ready' }]
		renderAt('/home')
		await flush()
		await advanceSteady(11_000)
		expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
		await advanceSteady(1_500)
		expect(screen.getByText('ONBOARDING-PAGE')).toBeTruthy()
		expect(g.__persistCalls.n).toBe(0)
	})

	it('a definite empty answer keeps its verdict: the onboarding at once, no wait', async () => {
		g.__prereadAnswers = [{ kind: 'absent' }]
		g.__walletStatus = 'no_key'
		renderAt('/home')
		await flush()
		expect(screen.getByText('ONBOARDING-PAGE')).toBeTruthy()
		expect(screen.queryByText('HOME-PAGE')).toBeNull()
	})

	it('a hold after a recovered read failure is held until its own 12 s, not ended by the old failure', async () => {
		await failThenLock()
		g.__prereadAnswers = [{ kind: 'absent' }]
		g.__walletStatus = 'unlocked'
		await advanceUntil(() => logged('has no readable wallet record here: hold'))
		expect(logged('has no readable wallet record here: hold')).toBe(true)
		expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
		await advanceSteady(11_000)
		expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
		await advanceSteady(1_500)
		expect(screen.getByText('ONBOARDING-PAGE')).toBeTruthy()
		expect(screen.queryByText('HOME-PAGE')).toBeNull()
		expect(g.__persistCalls.n).toBe(0)
	})

	it('a migration wait after a recovered read failure is held until its own 12 s, not ended by the old failure', async () => {
		await failThenLock()
		// an old shell (no pre-read command): the page read is empty, the storage judgement that follows reports the store as migrating
		g.__prereadAnswers = [{ kind: 'unknown', reason: 'unsupported' }]
		g.__pageSeq = [{ status: 'empty' }]
		g.__idbPage = { status: 'unavailable', reason: 'native_store_pending' }
		await advanceUntil(() => logged('native_store_pending is not a decision yet'))
		expect(logged('native_store_pending is not a decision yet')).toBe(true)
		expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
		await advanceSteady(11_000)
		expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
		await advanceSteady(1_500)
		expect(screen.getByText('ONBOARDING-PAGE')).toBeTruthy()
		expect(screen.queryByText('HOME-PAGE')).toBeNull()
	})

	it('a write failure after a recovered read failure enters the pre-read account in memory at once (its own clock is not started); one write attempt for that phrase only; no permit; not onboarding', async () => {
		await failThenLock()
		g.__writeVerdict = 'write_failed'
		g.__prereadAnswers = [{ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE }]
		await advanceUntil(() => g.__persistCalls.n >= 1)
		// (a) the entry is on the pre-read account (its mnemonic), in memory
		expect(logged('entering on the pre-read account in memory')).toBe(true)
		expect(screen.getByText('HOME-PAGE')).toBeTruthy()
		await advanceSteady(11_000)
		await advanceSteady(1_500)
		expect(screen.getByText('HOME-PAGE')).toBeTruthy()
		expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
		// (b) zero writes beyond the one attempt
		expect(g.__persistCalls.n).toBe(1)
		// (c) no write permit opened
		expect((g.__permits as unknown[]).filter((p) => p !== null)).toEqual([])
		// (d) no write into another account's group: the only phrase written is the pre-read one
		expect(g.__persistCalls.phrases).toEqual([PHRASE_NATIVE])
	})
})
