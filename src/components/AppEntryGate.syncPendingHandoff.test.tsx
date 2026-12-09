/**
 * C 的 AppEntryGate 级 sync_pending 交接测试（2026-11-22, item 1）。
 *
 * 渲染真实 AppEntryGate（原生壳）。其注册的 setSyncPendingHandler、真实的 handOffSyncPending、sendCipherOnce、
 * shellMnemonicSync.syncCipher、sendPwaWalletSyncCipher 与 mapCipherSyncReply 全部参与；只在 I/O 边界替换：
 * 原生桥 sendShellWalletSyncCommand、IndexedDB 读取及其余原生服务。时间由 fake timers 确定性推进。
 * 合成数据：无真实口令、助记词或地址。
 *
 * 退避节奏：带口令的请求只发一次（syncCipher 不做内层重试）；gate 外层未确认后按 startupRetryDelayMs 2 s、4 s…重试。
 * C20（决定 12）：原生桥回 ok 即完成（读回字段不参与判定）；write_failed 等非 ok 答复仍按排期重发；完成后不再发送。
 * D439 rvd1 U-02（J1324）：口令交接的发送语义恢复（发送一次、ok 完成、write_failed 重发、终态拒绝只发一次、同密文去重）。
 * 解密（openMnemonicV3）与合成短语的地址派生（mnemonicEoa）为合成桩；其余发送链路真实。
 * 环境与 harness 参照 AppEntryGate.unitGPasscode.test.tsx。
 */
import { act, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import AppEntryGate from './AppEntryGate'
import { handOffSyncPending, setSyncPendingHandler } from '@/services/passcode/syncPendingHandoff'
import { allowFirstNativeWrite, retryDeferredWriteNow } from '@/services/shellRecordStore'
import { getShellSyncState, resetShellSyncStatus } from '@/services/shellSyncStatus'

// D142 B2 (D-07): the hand-off is (cipher, passcode?). These cases pass no passcode: the cipher is held without one.
const CIPHER = { v: 3, mode: 'passcode', alg: 'AES-256-GCM', kdf: 'pbkdf2', salt: 'synthetic-salt', iv: 'synthetic-iv', ct: 'synthetic-ct-A' }
// the MCF3-01 synthetic v3 envelope (the same one AppEntryGate.s25Invalid.test.tsx uses); it is sent only with its passcode
const SEALED = {
	v: 3,
	mode: 'passcode',
	eoa: '0xd49251e1e9f4d4d5bac808861fa4ce23053c986f',
	kdf: 'argon2id/m=32768/t=3/p=1/dkLen=32',
	salt: 'AAECAwQFBgcICQoLDA0ODw==',
	iv: 'AAECAwQFBgcICQoL',
	alg: 'AES-256-GCM',
	ct: 'diJrzOt3Kj4OV+2RgkYviy/MVT7Zv9/sEdeDl58hRg1GChr8OLJv/xs5AEXM9cvzWIZVCHKjDsW1UB8AqBKhqhVUpOImaTLkmq816W0abAHJvt5SzkAnyYQEys0=',
}
const PASS = '482913'
const ACCOUNT = '0xd49251e1e9f4d4d5bac808861fa4ce23053c986f'

type Reply = { ok: boolean; result?: Record<string, unknown>; error?: string; reason?: string } | 'throw'
type BridgeState = { script: Reply[]; fallback: Reply; sends: Array<{ at: number; seq: number; hasPasscode: boolean; pass: string; ct: string }>; t0: number }

const OK_CONFIRMED: Reply = { ok: true, result: { code: 'ok', stored: true, readback: 'match', decrypted: false } }

jest.mock('../locale/beamioLocale', () => ({ tu: (key: string) => key }))
jest.mock('@/locale/beamioLocale', () => ({ tu: (key: string) => key }), { virtual: true })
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
	checkStorageWithTransientRetry: async () => (globalThis as { __idbPage?: unknown }).__idbPage,
	// the page record's current cipher (D439 U-02): a passcode hand-off is sent only while the page still holds the same envelope
	readPageCipherEnvelope: async () => (globalThis as { __pageCipher?: unknown }).__pageCipher ?? null,
	persistPageIdbMnemonic: async () => 'verified',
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
// D439 U-02: the session's account for the page cipher (an unlocked passcode session); the test sets it per case, null by default
jest.mock('@/services/passcode/walletVault', () => ({
	...jest.requireActual('@/services/passcode/walletVault'),
	sessionAccountOf: async () => (globalThis as { __sessionAccount?: string | null }).__sessionAccount ?? null,
}), { virtual: true })
// D439 U-02 decrypt boundary: the synthetic envelope opens with its passcode to the synthetic phrase (Argon2id is not run in this harness)
jest.mock('@/services/passcode/mnemonicCipherV3', () => ({
	...jest.requireActual('@/services/passcode/mnemonicCipherV3'),
	openMnemonicV3: async (_cipher: unknown, passcode: string) =>
		passcode === '482913'
			? { code: 'ok', phrase: 'fog spot notable regret pizza coffee harvest ensure fog spot notable reflect', eoa: '0xd49251e1e9f4d4d5bac808861fa4ce23053c986f' }
			: { code: 'unlock_failed' },
}), { virtual: true })
// D439 U-02: the phrase-to-address derivation of that one synthetic phrase (ethers cannot derive under jsdom); any other phrase derives nothing
jest.mock('@/services/shellLegacyIdbInit', () => ({
	...jest.requireActual('@/services/shellLegacyIdbInit'),
	mnemonicEoa: (phrase: unknown) =>
		typeof phrase === 'string' && phrase.trim() === 'fog spot notable regret pizza coffee harvest ensure fog spot notable reflect'
			? '0xd49251e1e9f4d4d5bac808861fa4ce23053c986f'
			: '',
}), { virtual: true })
jest.mock('@/services/nativeKeyState', () => ({ installNativeNoKeyWatcher: () => null, NO_KEY_ERROR: 'no_key' }), { virtual: true })
jest.mock('@/services/nativeWalletEstablished', () => ({ NATIVE_WALLET_ESTABLISHED_EVENT: 'beamio:native-wallet-established', announceNativeWalletEstablished: jest.fn() }), { virtual: true })
jest.mock('@/services/nativeFlowPending', () => ({ NATIVE_FLOW_PENDING_EVENT: 'beamio:native-flow-pending' }), { virtual: true })
jest.mock('@/services/pgpMigrationRunner', () => ({ startPgpMigrationOnce: jest.fn() }), { virtual: true })
jest.mock('@/services/shellChatCapability', () => ({
	ensureShellChatState: () => {
		;(globalThis as { __order?: string[] }).__order!.push('chat')
		return Promise.resolve('chat_unavailable')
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
// the native shell flag is switched per test (globalThis.__native); the default is the native shell
jest.mock('@/utils/cashTreesNativeNfc', () => ({
	isCashTreesNativeWebView: () => (globalThis as { __native?: boolean }).__native !== false,
	getCashTreesNativeNfcHost: () => null,
}), { virtual: true })
jest.mock('@/utils/cashTreesNativePwaLog', () => ({
	publishNativePwaLog: (_level: string, message: string) => {
		;(globalThis as { __logs?: string[] }).__logs!.push(String(message))
	},
}), { virtual: true })
jest.mock('@/services/shellContext', () => ({ isShellContext: () => true }), { virtual: true })
jest.mock('@/services/shellStoreWait', () => {
	const actual = jest.requireActual('../services/shellStoreWait')
	return { ...actual, nativeStoreWaitDelayMs: () => 0, splashDeadlineAction: () => 'release' }
}, { virtual: true })
// I/O boundary only: the native bridge. The page code above it (pwaWalletSyncTransport mapping, shellMnemonicSync retries) is real.
jest.mock('@/services/shellRecordTransport', () => {
	const actual = jest.requireActual('../services/shellRecordTransport')
	return {
		...actual,
		shellRecordTransportKind: () => 'window',
		sendShellWalletSyncCommand: async (cmd: { type?: string; seq?: number; cipher?: { ct?: unknown }; passcode?: unknown }) => {
			const b = (globalThis as { __bridge?: BridgeState }).__bridge!
			if (cmd.type !== 'pwaWalletSync') return { kind: 'none' }
			b.sends.push({ at: Date.now() - b.t0, seq: Number(cmd.seq), hasPasscode: 'passcode' in cmd, pass: typeof cmd.passcode === 'string' ? cmd.passcode : '', ct: String(cmd.cipher?.ct) })
			const next = b.script.length > 0 ? b.script.shift()! : b.fallback
			if (next === 'throw') throw new Error('synthetic bridge: no answer')
			return { kind: 'payload', payload: next }
		},
	}
}, { virtual: true })
jest.mock('@/services/nativeRecovery', () => ({
	queryNativeWalletStatus: async () => (globalThis as { __walletStatusAnswer?: unknown }).__walletStatusAnswer ?? { status: 'no_key' },
	queryNativeWalletState: jest.fn(async () => ({ status: 'unknown' })),
	queryNativePasscodeStatus: async () => ({ walletState: 'not_reported', hasKey: 'not_reported' }),
	queryNativeMnemonicPreread: async () => ({ kind: 'unknown' }),
}), { virtual: true })
jest.mock('@/utils/ephemeralCouponClaimWallet', () => ({ ensureEphemeralWalletForCouponClaim: jest.fn() }), { virtual: true })
jest.mock('@/utils/beamioWalletReadyEvent', () => ({ BEAMIO_WALLET_READY_EVENT: 'beamio:wallet-ready', dispatchBeamioWalletReady: jest.fn() }), { virtual: true })
jest.mock('@/utils/consumerWalletGate', () => ({
	hasCompletedBeamioAccount: () => false,
	validMnemonicEoa: () => '',
	// 2026-11-30: the verdict follows the mocked validMnemonicEoa (phrase present and no EOA = confirmed invalid, the earlier rule)
	mnemonicEoaVerdict: (d: any) => {
		const p = typeof d?.mnemonicPhrase === 'string' ? d.mnemonicPhrase.trim() : ''
		const e = (jest.requireMock('@/utils/consumerWalletGate') as { validMnemonicEoa: (x: unknown) => string }).validMnemonicEoa(d)
		if (e) return { kind: 'eoa', eoa: e }
		return p ? { kind: 'invalid' } : { kind: 'none' }
	},
	hasValidMnemonic: () => false,
	hasLocalPlaintextMnemonic: () => false,
	hasLocalSigningMaterial: () => false,
	isTrustedEmptyWalletBlob: (d: unknown) => !d || Object.keys(d as object).length === 0,
	pageWalletRecoverNeeded: () => false,
}), { virtual: true })
jest.mock('@/services/bridgeGuard', () => ({ IDENTITY_CAPABILITY_MISSING: 'identity_capability_missing' }), { virtual: true })

/** Lets the async sync chain run between fake-timer steps (Jest 27: no advanceTimersByTimeAsync). */
const flush = async () => {
	for (let i = 0; i < 300; i++) await Promise.resolve()
}

/** Advances the fake clock in 1 s steps; each step lets the chain set its next timer at the right time. */
async function runFor(ms: number) {
	for (let elapsed = 0; elapsed < ms; elapsed += 1000) {
		await act(async () => {
			// run pending continuations first, so each timer is set at the current fake time
			await flush()
			jest.advanceTimersByTime(1000)
			await flush()
		})
	}
}

const bridge = () => (globalThis as { __bridge?: BridgeState }).__bridge!
const sentAt = () => bridge().sends.map((s) => s.at)
const logs = () => (globalThis as { __logs?: string[] }).__logs!
const confirmedLogged = () => logs().some((l) => l.includes('cipher confirmed by the shell read-back'))

function renderGate() {
	return render(
		<MemoryRouter initialEntries={['/settings']}>
			<Routes>
				<Route element={<AppEntryGate />}>
					<Route path="/settings" element={<div>SETTINGS-PAGE</div>} />
				</Route>
			</Routes>
		</MemoryRouter>,
	)
}

beforeEach(() => {
	jest.useFakeTimers()
	const g = globalThis as Record<string, unknown>
	g.__native = true
	// IndexedDB unknown: the gate holds and sends nothing by itself, so every bridge call below comes from the hand-off
	g.__idbPage = { status: 'unavailable', reason: 'native_retry' }
	g.__walletStatusAnswer = { status: 'no_key' }
	const bridgeState: BridgeState = { script: [], fallback: 'throw', sends: [], t0: Date.now() }
	g.__bridge = bridgeState
	g.__logs = []
	g.__pendingMarks = []
	g.__order = []
	g.__chatNever = false
	g.__pageCipher = SEALED
	g.__sessionAccount = null
	g.__persistCalls = { n: 0 }
	g.__calls = { preread: 0, walletStatus: 0, passcode: 0 }
	jest.clearAllMocks()
	resetShellSyncStatus()
	setSyncPendingHandler(null)
})

afterEach(() => {
	setSyncPendingHandler(null)
	jest.useRealTimers()
})

describe('AppEntryGate sync_pending 交接（原生壳，真实 handOff 与 sendCipherOnce）', () => {
	it('未注册时 handOffSyncPending 返回 false，不发送，也不在此重试', async () => {
		expect(handOffSyncPending(CIPHER)).toBe(false)
		await runFor(5000)
		expect(bridge().sends).toHaveLength(0)
	})

	// SPEC v5 §1.1 (rewritten 0.53.83 c2): a cipher with no passcode is never sent (bad_request before the bridge). The entry is unchanged.
	it('原生壳渲染 AppEntryGate 后已注册：交接给 sendCipherOnce；无口令的密文不发送，进入判定不变', async () => {
		bridge().script = [OK_CONFIRMED]
		renderGate()
		await runFor(1000)
		expect(bridge().sends).toHaveLength(0) // the gate sends nothing by itself while IndexedDB is unknown
		const entered = screen.queryByText('SETTINGS-PAGE') !== null
		expect(handOffSyncPending(CIPHER)).toBe(true)
		await runFor(1000)
		expect(bridge().sends).toHaveLength(0)
		expect(screen.queryByText('SETTINGS-PAGE') !== null).toBe(entered)
	})

	it('a cipher handed off with its passcode is sent once, with the passcode on the request', async () => {
		bridge().script = [OK_CONFIRMED]
		renderGate()
		expect(handOffSyncPending(SEALED, PASS)).toBe(true)
		await runFor(1000)
		expect(bridge().sends).toHaveLength(1)
		expect(bridge().sends[0]).toMatchObject({ hasPasscode: true, ct: SEALED.ct })
	})

	it('the shell ok completes the cipher sync: synced, confirmed, first native write for the session account, deferred write retried; never resent', async () => {
		;(globalThis as { __sessionAccount?: string | null }).__sessionAccount = ACCOUNT
		bridge().script = [OK_CONFIRMED]
		renderGate()
		handOffSyncPending(SEALED, PASS)
		await runFor(1000)
		expect(getShellSyncState().kind).toBe('synced')
		expect(confirmedLogged()).toBe(true)
		expect(allowFirstNativeWrite).toHaveBeenCalledWith(ACCOUNT)
		expect(retryDeferredWriteNow).toHaveBeenCalled()
		await runFor(43000)
		expect(sentAt()).toEqual([0])
	})

	it('a write_failed is resent once after 2 s with the passcode; the ok then completes it', async () => {
		bridge().script = [{ ok: false, error: 'write_failed', reason: 'storage_write' }, OK_CONFIRMED]
		renderGate()
		handOffSyncPending(SEALED, PASS)
		await runFor(3000)
		expect(sentAt()).toEqual([0, 2000])
		expect(bridge().sends.every((s) => s.hasPasscode)).toBe(true)
		expect(confirmedLogged()).toBe(true)
	})

	// J1343 (D439 U-02 close-out): the outer schedule of a passcode cipher on the real gate. The module sends it once (no inner retry);
	// the gate resends it with the passcode on startupRetryDelayMs (2, 4, 8, 16 s, then 30 s), so the sends are at 0, 2, 6, 14 and 30 s.
	async function passcodeOuterScheduleCase(fallback: Reply) {
		bridge().script = []
		bridge().fallback = fallback
		renderGate()
		expect(handOffSyncPending(SEALED, PASS)).toBe(true)
		await runFor(31000)
		expect(sentAt()).toEqual([0, 2000, 6000, 14000, 30000])
		expect(bridge().sends.every((s) => s.hasPasscode && s.pass === PASS && s.ct === SEALED.ct)).toBe(true)
		expect(confirmedLogged()).toBe(false)
		expect(logs().join('\n')).not.toContain(PASS)
	}
	it('a passcode cipher that never gets an answer is resent by the gate at 0, 2, 6, 14, 30 s, each time with the passcode (no_answer)', async () => {
		await passcodeOuterScheduleCase('throw')
	})
	it('a passcode cipher that is always write_failed is resent by the gate at 0, 2, 6, 14, 30 s, each time with the passcode', async () => {
		await passcodeOuterScheduleCase({ ok: false, error: 'write_failed', reason: 'storage_write' })
	})

	it('卸载 AppEntryGate 后注销：之后 handOffSyncPending 返回 false，不发送', async () => {
		const { unmount } = renderGate()
		await runFor(1000)
		unmount()
		expect(handOffSyncPending(CIPHER)).toBe(false)
		await runFor(5000)
		expect(bridge().sends).toHaveLength(0)
	})

	it('非原生壳（浏览器）不注册：handOffSyncPending 返回 false', async () => {
		;(globalThis as { __native?: boolean }).__native = false
		renderGate()
		await runFor(1000)
		expect(handOffSyncPending(CIPHER)).toBe(false)
		await runFor(5000)
		expect(bridge().sends).toHaveLength(0)
	})

	// J1343 (D439 U-02 close-out): the old schedule [0, 2000, 12000, 42000, 44000] is withdrawn. It was written by 850f6850 for a cipher handed
	// off WITHOUT a passcode, whose inner schedule (2 s, 10 s, 30 s) belongs to that no-passcode path only. That path no longer sends:
	// SPEC v5 §1.1 and src/services/pwaWalletSyncTransport.ts:126 refuse a cipher with no passcode before the bridge (bad_request, nothing sent).
	// The passcode path's outer schedule (2, 4, 8, 16, 30 s) is covered by the passcode cases above. The case below is kept unchanged.
	it('the backoff schedule does not run for a cipher with no passcode: nothing is sent, nothing is confirmed; the entry is unchanged', async () => {
		bridge().script = ['throw', 'throw', 'throw', 'throw', OK_CONFIRMED]
		renderGate()
		const entered = screen.queryByText('SETTINGS-PAGE') !== null
		handOffSyncPending(CIPHER)
		await runFor(43000)
		expect(sentAt()).toEqual([])
		expect(confirmedLogged()).toBe(false)
		expect(getShellSyncState().kind).not.toBe('synced')
		expect(screen.queryByText('SETTINGS-PAGE') !== null).toBe(entered)
	})

	it('a terminal refusal with its passcode is sent once, never resent, and the log carries the code only', async () => {
		for (const error of ['bad_request', 'verify_failed', 'unlock_failed', 'key_over_bridge_refused']) {
			resetShellSyncStatus()
			setSyncPendingHandler(null)
			bridge().sends.length = 0
			;(globalThis as { __logs?: string[] }).__logs = []
			bridge().script = [{ ok: false, error }]
			bridge().fallback = { ok: false, error }
			const { unmount } = renderGate()
			handOffSyncPending(SEALED, PASS)
			await runFor(120000)
			expect(sentAt()).toHaveLength(1)
			expect(logs().some((l) => l.includes(`cipher sync refused (code=${error})`))).toBe(true)
			expect(logs().join('\n')).not.toContain(SEALED.ct)
			unmount()
		}
	})

	it('two hand-offs of the same cipher with its passcode while the first is in flight send once', async () => {
		bridge().script = [OK_CONFIRMED]
		renderGate()
		handOffSyncPending(SEALED, PASS)
		handOffSyncPending(SEALED, PASS)
		await runFor(1000)
		expect(sentAt()).toEqual([0])
	})
})
