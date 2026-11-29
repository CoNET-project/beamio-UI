/**
 * @jest-environment node
 */
const PHRASE =
	'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
const EOA = '0xa8E070649A1D98651D281FdD428BD3EeC0d279e0'

const mockIsCashTreesNativeWebView = jest.fn(() => false)
const mockPwaWalletSyncTransportAvailable = jest.fn(() => true)
const mockSendPwaWalletSync = jest.fn(async () => ({ code: 'ok' as const }))
const mockSendPwaWalletSyncCipher = jest.fn(async () => ({ code: 'ok' as const }))
const mockSendNativeWalletRecovery = jest.fn(async () => 'accepted' as const)
const mockSealMnemonicV3 = jest.fn(async () => ({ v: 3, mode: 'passcode', alg: 'AES-256-GCM', kdf: 'argon2id/m=32768/t=3/p=1/dkLen=32', salt: 'AA==', iv: 'AA==', ct: 'AA==', eoa: EOA }))
const mockNextShellTxSeq = jest.fn(() => 42)

jest.mock('@/utils/cashTreesNativeNfc', () => ({
	isCashTreesNativeWebView: (...args: unknown[]) => mockIsCashTreesNativeWebView(...args),
}))

jest.mock('./pwaWalletSyncTransport', () => ({
	pwaWalletSyncTransportAvailable: (...args: unknown[]) => mockPwaWalletSyncTransportAvailable(...args),
	sendPwaWalletSync: (...args: unknown[]) => mockSendPwaWalletSync(...args),
	sendPwaWalletSyncCipher: (...args: unknown[]) => mockSendPwaWalletSyncCipher(...args),
}))

jest.mock('./nativeWalletRecovery', () => ({
	sendNativeWalletRecovery: (...args: unknown[]) => mockSendNativeWalletRecovery(...args),
}))

jest.mock('./passcode/mnemonicCipherV3', () => ({
	sealMnemonicV3: (...args: unknown[]) => mockSealMnemonicV3(...args),
}))

const mockNotifyNativeWalletReady = jest.fn()
const mockRememberNativeEoa = jest.fn()
jest.mock('./nativeWallet', () => ({
	rememberNativeEoa: (...args: unknown[]) => mockRememberNativeEoa(...args),
	notifyNativeWalletReady: (...args: unknown[]) => mockNotifyNativeWalletReady(...args),
}))

const mockPublishNativePwaLog = jest.fn()
jest.mock('@/utils/cashTreesNativePwaLog', () => ({
	publishNativePwaLog: (...args: unknown[]) => mockPublishNativePwaLog(...args),
}))

jest.mock('./shellTxSeq', () => ({
	nextShellTxSeq: (...args: unknown[]) => mockNextShellTxSeq(...args),
}))

import {
	clearPendingHomeMnemonicHandoff,
	captureHomeHandoffInitContext,
	clearReadyHandoffForActiveAccount,
	beginHomeHandoffOperation,
	consumeAppEntryGateHandoffClaim,
	getHomeHandoffView,
	homeHandoffFailureCameFromImport,
	isHomeHandoffDone,
	peekPendingHomeMnemonicHandoff,
	reportHomeHandoffInitResult,
	resetHomeBridgeHandoffForTests,
	retryHomeBridgeHandoff,
	runColdStartHomeHandoffOnce,
	setPendingHomeMnemonicHandoff,
} from './homeBridgeHandoff'
import { homeHandoffAllowsEgress } from './homeHandoffEgressGuard'

describe('homeBridgeHandoff', () => {
	beforeEach(() => {
		resetHomeBridgeHandoffForTests()
		jest.clearAllMocks()
		mockIsCashTreesNativeWebView.mockReturnValue(false)
		mockPwaWalletSyncTransportAvailable.mockReturnValue(true)
		mockSendPwaWalletSync.mockResolvedValue({ code: 'ok' })
		mockSendPwaWalletSyncCipher.mockResolvedValue({ code: 'ok' })
		mockSendNativeWalletRecovery.mockResolvedValue('accepted')
		mockSealMnemonicV3.mockResolvedValue({ v: 3, mode: 'passcode', alg: 'AES-256-GCM', kdf: 'argon2id/m=32768/t=3/p=1/dkLen=32', salt: 'AA==', iv: 'AA==', ct: 'AA==', eoa: EOA })
		mockNextShellTxSeq.mockReturnValue(42)
	})

	it('keeps the native address when the shell takes the account, before the ready event', async () => {
		mockIsCashTreesNativeWebView.mockReturnValue(true)
		setPendingHomeMnemonicHandoff({ eoa: EOA, phrase: PHRASE, tag: 'x' })
		await expect(runColdStartHomeHandoffOnce()).resolves.toBe('ok')
		expect(mockRememberNativeEoa).toHaveBeenCalledWith(EOA)
		expect(mockRememberNativeEoa.mock.invocationCallOrder[0]).toBeLessThan(mockNotifyNativeWalletReady.mock.invocationCallOrder[0])
	})

	it('explicit native restore uses the typed owner handoff and not legacy sync before native chat ready', async () => {
		mockIsCashTreesNativeWebView.mockReturnValue(true)
		mockPwaWalletSyncTransportAvailable.mockReturnValue(false)
		setPendingHomeMnemonicHandoff({ eoa: EOA, phrase: PHRASE, tag: 'x', origin: 'import' })
		await expect(runColdStartHomeHandoffOnce()).resolves.toBe('ok')
		expect(mockSendNativeWalletRecovery).toHaveBeenCalledTimes(1)
		expect(mockSendNativeWalletRecovery).toHaveBeenCalledWith(expect.objectContaining({ seq: 42, eoa: EOA, phrase: PHRASE, isCurrent: expect.any(Function) }))
		expect(mockSendPwaWalletSync).not.toHaveBeenCalled()
		expect(mockSendPwaWalletSyncCipher).not.toHaveBeenCalled()
		expect(mockPwaWalletSyncTransportAvailable).not.toHaveBeenCalled()
		expect(mockRememberNativeEoa).toHaveBeenCalledWith(EOA)
	})

	it('keeps explicit native restore pending and does not announce ready without the typed owner ack', async () => {
		mockIsCashTreesNativeWebView.mockReturnValue(true)
		mockSendNativeWalletRecovery.mockResolvedValue('no_answer')
		setPendingHomeMnemonicHandoff({ eoa: EOA, phrase: PHRASE, tag: 'x', origin: 'import' })
		await expect(runColdStartHomeHandoffOnce()).resolves.toBe('retry')
		expect(getHomeHandoffView()).toMatchObject({ kind: 'failed', eoa: EOA, seq: 42 })
		expect(peekPendingHomeMnemonicHandoff()).toMatchObject({ eoa: EOA, seq: 42, origin: 'import' })
		expect(mockRememberNativeEoa).not.toHaveBeenCalled()
		expect(mockNotifyNativeWalletReady).not.toHaveBeenCalled()
		expect(mockSendPwaWalletSync).not.toHaveBeenCalled()
	})

	it('explicit native restore with a passcode sends only the sealed cipher handoff', async () => {
		mockIsCashTreesNativeWebView.mockReturnValue(true)
		setPendingHomeMnemonicHandoff({ eoa: EOA, phrase: PHRASE, tag: 'x', origin: 'import', passcode: '123456' })
		expect(peekPendingHomeMnemonicHandoff()).toMatchObject({ origin: 'import', passcode: '123456' })
		const result = await runColdStartHomeHandoffOnce()
		expect(mockSealMnemonicV3).toHaveBeenCalled()
		expect(await mockSealMnemonicV3.mock.results[0].value).toMatchObject({ v: 3, eoa: EOA })
		expect(mockIsCashTreesNativeWebView).toHaveReturnedWith(true)
		expect(mockSendNativeWalletRecovery).toHaveBeenCalled()
		expect(result).toBe('ok')
		expect(mockSealMnemonicV3).toHaveBeenCalledWith(PHRASE, EOA, '123456')
		expect(mockSendNativeWalletRecovery).toHaveBeenCalledWith(expect.objectContaining({ seq: 42, eoa: EOA, phrase: PHRASE, cipher: expect.objectContaining({ v: 3, eoa: EOA }), passcode: '123456' }))
		expect(mockSendPwaWalletSyncCipher).not.toHaveBeenCalled()
	})

	it('keeps no address when the shell does not take the account', async () => {
		mockIsCashTreesNativeWebView.mockReturnValue(true)
		mockSendPwaWalletSync.mockResolvedValue({ code: 'busy' } as never)
		setPendingHomeMnemonicHandoff({ eoa: EOA, phrase: PHRASE, tag: 'x' })
		await expect(runColdStartHomeHandoffOnce()).resolves.toBe('retry')
		expect(mockRememberNativeEoa).not.toHaveBeenCalled()
	})

	it('rejects invalid pending payloads', () => {
		setPendingHomeMnemonicHandoff({ eoa: 'not-an-address', phrase: PHRASE, tag: 't' })
		expect(peekPendingHomeMnemonicHandoff()).toBeNull()
		setPendingHomeMnemonicHandoff({ eoa: EOA, phrase: 'too short', tag: 't' })
		expect(peekPendingHomeMnemonicHandoff()).toBeNull()
	})

	it('stores pending when valid; clears on clear', () => {
		setPendingHomeMnemonicHandoff({ eoa: EOA, phrase: PHRASE, tag: '@Demo' })
		expect(peekPendingHomeMnemonicHandoff()).toEqual({
			eoa: EOA,
			phrase: PHRASE,
			tag: 'Demo',
			origin: 'create',
			passcode: undefined,
			seq: undefined,
		})
		clearPendingHomeMnemonicHandoff()
		expect(peekPendingHomeMnemonicHandoff()).toBeNull()
	})

	it('Path A failure keeps B pending and retries the same EOA and seq; ready is only announced after an ok ack', async () => {
		mockIsCashTreesNativeWebView.mockReturnValue(true)
		mockSendPwaWalletSync.mockResolvedValueOnce({ code: 'no_answer' } as never).mockResolvedValueOnce({ code: 'ok' })
		setPendingHomeMnemonicHandoff({ eoa: EOA, phrase: PHRASE, tag: 'x' })
		await expect(runColdStartHomeHandoffOnce()).resolves.toBe('retry')
		expect(getHomeHandoffView()).toMatchObject({ kind: 'failed', eoa: EOA, seq: 42 })
		expect(peekPendingHomeMnemonicHandoff()).toMatchObject({ eoa: EOA, seq: 42 })
		expect(mockNotifyNativeWalletReady).not.toHaveBeenCalled()
		await expect(retryHomeBridgeHandoff()).resolves.toBe('ok')
		expect(mockSendPwaWalletSync).toHaveBeenNthCalledWith(2, 'pwaWalletSync', 42, PHRASE, EOA)
		expect(mockNotifyNativeWalletReady).toHaveBeenCalledWith('x', EOA)
		expect(getHomeHandoffView()).toMatchObject({ kind: 'awaiting_init', eoa: EOA, seq: 42 })
		const context = captureHomeHandoffInitContext(EOA)
		expect(context).not.toBeNull()
		expect(reportHomeHandoffInitResult(context!, 'ready')).toBe(true)
		expect(getHomeHandoffView()).toMatchObject({ kind: 'ready', eoa: EOA, seq: 42 })
	})

	it('a late A ack cannot clear or ready a newer B handoff; B is sent after A settles with its own higher seq', async () => {
		mockIsCashTreesNativeWebView.mockReturnValue(true)
		mockNextShellTxSeq.mockReturnValueOnce(42).mockReturnValueOnce(43)
		let resolveA!: (value: { code: 'ok' }) => void
		mockSendPwaWalletSync
			.mockImplementationOnce(() => new Promise((resolve) => { resolveA = resolve }))
			.mockResolvedValueOnce({ code: 'ok' })
		const accountA = '0x' + 'aa'.repeat(20)
		const accountB = '0x' + 'bb'.repeat(20)
		setPendingHomeMnemonicHandoff({ eoa: accountA, phrase: PHRASE, tag: 'A' })
		const aAttempt = runColdStartHomeHandoffOnce()
		setPendingHomeMnemonicHandoff({ eoa: accountB, phrase: PHRASE, tag: 'B' })
		const bAttempt = retryHomeBridgeHandoff()
		resolveA({ code: 'ok' })
		await expect(aAttempt).resolves.toBe('skipped')
		await expect(bAttempt).resolves.toBe('ok')
		expect(mockSendPwaWalletSync).toHaveBeenNthCalledWith(1, 'pwaWalletSync', 42, PHRASE, accountA)
		expect(mockSendPwaWalletSync).toHaveBeenNthCalledWith(2, 'pwaWalletSync', 43, PHRASE, accountB)
		expect(mockNotifyNativeWalletReady).toHaveBeenCalledTimes(1)
		expect(mockNotifyNativeWalletReady).toHaveBeenCalledWith('B', accountB)
		expect(peekPendingHomeMnemonicHandoff()).toBeNull()
		expect(getHomeHandoffView()).toMatchObject({ kind: 'awaiting_init', eoa: accountB, seq: 43 })
	})

	it('AppEntryGate consumes the staged Path A claim so it cannot start a competing Path B send', () => {
		setPendingHomeMnemonicHandoff({ eoa: EOA, phrase: PHRASE, tag: 'x' })
		expect(consumeAppEntryGateHandoffClaim(EOA)).toBe(true)
		expect(consumeAppEntryGateHandoffClaim(EOA)).toBe(false)
	})

	it('import source classification is bound to the accepted EOA/seq/generation and does not carry to a new account', async () => {
		mockIsCashTreesNativeWebView.mockReturnValue(true)
		setPendingHomeMnemonicHandoff({ eoa: EOA, phrase: PHRASE, tag: 'x', origin: 'import' })
		await expect(runColdStartHomeHandoffOnce()).resolves.toBe('ok')
		const context = captureHomeHandoffInitContext(EOA)
		expect(context?.origin).toBe('import')
		expect(homeHandoffFailureCameFromImport(context, EOA)).toBe(true)
		expect(reportHomeHandoffInitResult(context!, 'failed', 'clear_failed')).toBe(true)
		setPendingHomeMnemonicHandoff({ eoa: '0x' + 'cc'.repeat(20), phrase: PHRASE, tag: 'new' }, beginHomeHandoffOperation())
		expect(homeHandoffFailureCameFromImport(context, EOA)).toBe(false)
		expect(reportHomeHandoffInitResult(context!, 'ready')).toBe(false)
	})

	it('a late init result for the same EOA cannot release a newer staged generation', async () => {
		mockIsCashTreesNativeWebView.mockReturnValue(true)
		setPendingHomeMnemonicHandoff({ eoa: EOA, phrase: PHRASE, tag: 'first' })
		await expect(runColdStartHomeHandoffOnce()).resolves.toBe('ok')
		const oldInit = captureHomeHandoffInitContext(EOA)!
		setPendingHomeMnemonicHandoff({ eoa: EOA, phrase: `${PHRASE} abandon`, tag: 'second' }, beginHomeHandoffOperation())
		await expect(runColdStartHomeHandoffOnce()).resolves.toBe('ok')
		const currentInit = captureHomeHandoffInitContext(EOA)!
		expect(currentInit.generation).not.toBe(oldInit.generation)
		expect(reportHomeHandoffInitResult(oldInit, 'ready')).toBe(false)
		expect(getHomeHandoffView()).toMatchObject({ kind: 'awaiting_init', generation: currentInit.generation, eoa: EOA, seq: 42 })
		expect(reportHomeHandoffInitResult(currentInit, 'failed', 'closed')).toBe(true)
		expect(getHomeHandoffView()).toMatchObject({ kind: 'failed', generation: currentInit.generation, code: 'init:closed' })
	})

	it('a completed B handoff releases its egress marker only after a different account is actually active', async () => {
		mockIsCashTreesNativeWebView.mockReturnValue(true)
		const accountB = EOA
		const accountA = '0x1111111111111111111111111111111111111111'
		setPendingHomeMnemonicHandoff({ eoa: accountB, phrase: PHRASE, tag: 'B' })
		await expect(runColdStartHomeHandoffOnce()).resolves.toBe('ok')
		const init = captureHomeHandoffInitContext(accountB)!
		expect(reportHomeHandoffInitResult(init, 'ready')).toBe(true)
		expect(homeHandoffAllowsEgress(accountB, accountB)).toBe(true)
		expect(homeHandoffAllowsEgress(accountA, accountA)).toBe(false)
		clearReadyHandoffForActiveAccount(accountA)
		expect(getHomeHandoffView()).toMatchObject({ kind: 'idle' })
		expect(homeHandoffAllowsEgress(accountA, accountA)).toBe(true)
	})

	it('keeps six-digit passcode only', () => {
		setPendingHomeMnemonicHandoff({ eoa: EOA, phrase: PHRASE, tag: 'x', passcode: '123456' })
		expect(peekPendingHomeMnemonicHandoff()?.passcode).toBe('123456')
		resetHomeBridgeHandoffForTests()
		setPendingHomeMnemonicHandoff({ eoa: EOA, phrase: PHRASE, tag: 'x', passcode: 'longpassword' })
		expect(peekPendingHomeMnemonicHandoff()?.passcode).toBeUndefined()
	})

	it('browser: marks done and clears pending without sync', async () => {
		mockIsCashTreesNativeWebView.mockReturnValue(false)
		setPendingHomeMnemonicHandoff({ eoa: EOA, phrase: PHRASE, tag: 'x' })
		await expect(runColdStartHomeHandoffOnce()).resolves.toBe('browser')
		expect(isHomeHandoffDone()).toBe(true)
		expect(peekPendingHomeMnemonicHandoff()).toBeNull()
		expect(mockSendPwaWalletSync).not.toHaveBeenCalled()
		await expect(runColdStartHomeHandoffOnce()).resolves.toBe('skipped')
	})

	it('shell with pending plaintext: sync ok then done', async () => {
		mockIsCashTreesNativeWebView.mockReturnValue(true)
		setPendingHomeMnemonicHandoff({ eoa: EOA, phrase: PHRASE, tag: 'x' })
		await expect(runColdStartHomeHandoffOnce()).resolves.toBe('ok')
		expect(mockSendPwaWalletSync).toHaveBeenCalled()
		expect(isHomeHandoffDone()).toBe(true)
		expect(peekPendingHomeMnemonicHandoff()).toBeNull()
	})

	it('shell with six-digit passcode: allows seal failure as unavailable/retry without marking done', async () => {
		mockIsCashTreesNativeWebView.mockReturnValue(true)
		setPendingHomeMnemonicHandoff({ eoa: EOA, phrase: PHRASE, tag: 'x', passcode: '654321' })
		const r = await runColdStartHomeHandoffOnce()
		expect(['ok', 'unavailable', 'retry']).toContain(r)
		if (r !== 'ok') expect(isHomeHandoffDone()).toBe(false)
	})

	it('shell revisit without pending skips', async () => {
		mockIsCashTreesNativeWebView.mockReturnValue(true)
		await expect(runColdStartHomeHandoffOnce()).resolves.toBe('skipped')
		expect(isHomeHandoffDone()).toBe(true)
	})

	// fix 2: after the shell accepts the handoff, the existing wallet-ready event starts the native chat in the same session.
	it('shell ok: notifies native wallet ready once (same-session chat start), with the tag and EOA', async () => {
		mockIsCashTreesNativeWebView.mockReturnValue(true)
		setPendingHomeMnemonicHandoff({ eoa: EOA, phrase: PHRASE, tag: '@Demo' })
		await expect(runColdStartHomeHandoffOnce()).resolves.toBe('ok')
		expect(mockNotifyNativeWalletReady).toHaveBeenCalledTimes(1)
		expect(mockNotifyNativeWalletReady).toHaveBeenCalledWith('Demo', EOA)
		await expect(runColdStartHomeHandoffOnce()).resolves.toBe('skipped')
		expect(mockNotifyNativeWalletReady).toHaveBeenCalledTimes(1)
	})

	it('no wallet-ready event for browser, revisit, retry, unavailable', async () => {
		mockIsCashTreesNativeWebView.mockReturnValue(false)
		setPendingHomeMnemonicHandoff({ eoa: EOA, phrase: PHRASE, tag: 'x' })
		await runColdStartHomeHandoffOnce()
		resetHomeBridgeHandoffForTests()
		mockIsCashTreesNativeWebView.mockReturnValue(true)
		await runColdStartHomeHandoffOnce() // revisit: no pending
		resetHomeBridgeHandoffForTests()
		setPendingHomeMnemonicHandoff({ eoa: EOA, phrase: PHRASE, tag: 'x' })
		mockSendPwaWalletSync.mockResolvedValue({ code: 'write_failed' } as never)
		await expect(runColdStartHomeHandoffOnce()).resolves.toBe('retry')
		mockPwaWalletSyncTransportAvailable.mockReturnValue(false)
		await expect(runColdStartHomeHandoffOnce()).resolves.toBe('unavailable')
		expect(mockNotifyNativeWalletReady).not.toHaveBeenCalled()
	})

	it('a throwing wallet-ready notification does not turn a successful handoff into a failure', async () => {
		mockIsCashTreesNativeWebView.mockReturnValue(true)
		mockNotifyNativeWalletReady.mockImplementationOnce(() => {
			throw new Error('listener failed')
		})
		setPendingHomeMnemonicHandoff({ eoa: EOA, phrase: PHRASE, tag: 'x' })
		await expect(runColdStartHomeHandoffOnce()).resolves.toBe('ok')
		expect(isHomeHandoffDone()).toBe(true)
	})

	it('concurrent calls join one attempt: one send, one result line', async () => {
		mockIsCashTreesNativeWebView.mockReturnValue(true)
		setPendingHomeMnemonicHandoff({ eoa: EOA, phrase: PHRASE, tag: 'x' })
		const [a, b] = await Promise.all([runColdStartHomeHandoffOnce(), runColdStartHomeHandoffOnce()])
		expect([a, b]).toEqual(['ok', 'ok'])
		expect(mockSendPwaWalletSync).toHaveBeenCalledTimes(1)
		expect(mockNotifyNativeWalletReady).toHaveBeenCalledTimes(1)
	})

	// fix 3: one entry line and one result line per attempt; only call number, stage, result, code, mode, seq.
	it('logs one enter and one result line per attempt, with no phrase, EOA or tag', async () => {
		mockIsCashTreesNativeWebView.mockReturnValue(true)
		setPendingHomeMnemonicHandoff({ eoa: EOA, phrase: PHRASE, tag: 'SecretTagName' })
		await runColdStartHomeHandoffOnce()
		const lines = mockPublishNativePwaLog.mock.calls.map((c) => String(c[1]))
		expect(lines).toEqual([
			'[homeHandoff] enter n=1',
			'[homeHandoff] result n=1 result=ok stage=reply code=ok mode=plain seq=42',
		])
		const all = lines.join('\n')
		expect(all).not.toContain('abandon')
		expect(all.toLowerCase()).not.toContain(EOA.toLowerCase().slice(2, 10))
		expect(all).not.toContain('SecretTagName')
	})

	it('logs the failing stage and reply code for retry and unavailable', async () => {
		mockIsCashTreesNativeWebView.mockReturnValue(true)
		setPendingHomeMnemonicHandoff({ eoa: EOA, phrase: PHRASE, tag: 'x' })
		mockSendPwaWalletSync.mockResolvedValueOnce({ code: 'write_failed' } as never)
		await runColdStartHomeHandoffOnce()
		mockSendPwaWalletSync.mockResolvedValueOnce({ code: 'untrusted_source' } as never)
		await runColdStartHomeHandoffOnce()
		const lines = mockPublishNativePwaLog.mock.calls.map((c) => String(c[1]))
		expect(lines).toContain('[homeHandoff] result n=1 result=retry stage=reply code=write_failed mode=plain seq=42')
		expect(lines).toContain('[homeHandoff] result n=2 result=unavailable stage=reply code=untrusted_source mode=plain seq=42')
	})
})
