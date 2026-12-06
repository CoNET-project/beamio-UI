/**
 * @jest-environment node
 */
/**
 * C19: in a native shell, the explicit import (origin 'import') goes through the same pwaWalletSync path as create.
 * The shell declares no recovery capability here. The page must not depend on any typed recovery capability:
 * the plaintext and the six-digit passcode branches both send pwaWalletSync and complete the handoff.
 */
const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
const EOA = '0x9858effd232b4033e47d90003d41ec34ecaeda94'
const SEQ = 42
const REQ_ID = 900000000 + SEQ
const ENVELOPE = { v: 3, mode: 'passcode', alg: 'AES-256-GCM', kdf: 'argon2id/m=32768/t=3/p=1/dkLen=32', salt: 'AA==', iv: 'AA==', ct: 'AA==', eoa: EOA }

const mockIsCashTreesNativeWebView = jest.fn(() => true)
const mockGetCashTreesNativeNfcHost = jest.fn(() => 'ios' as const)
const mockShellRecordTransportKind = jest.fn(() => 'chat' as const)
const mockSendShellWalletSyncCommand = jest.fn()
const mockProbeNativeCapabilities = jest.fn()
const mockSealMnemonicV3 = jest.fn(async () => ENVELOPE)
const mockRememberNativeEoa = jest.fn()
const mockNotifyNativeWalletReady = jest.fn()
const mockPublishNativePwaLog = jest.fn()

jest.mock('@/utils/cashTreesNativeNfc', () => ({
	isCashTreesNativeWebView: (...args: unknown[]) => mockIsCashTreesNativeWebView(...args),
	getCashTreesNativeNfcHost: (...args: unknown[]) => mockGetCashTreesNativeNfcHost(...args),
}))

// The wire only: every page-to-shell command of the handoff ends in sendShellWalletSyncCommand.
// The two typed-route exports are kept only so that the baseline run (6ad0a052) fails at the capability gate and not on a missing export;
// after C19 nothing imports them.
jest.mock('./shellRecordTransport', () => ({
	shellRecordTransportKind: (...args: unknown[]) => mockShellRecordTransportKind(...args),
	sendShellWalletSyncCommand: (...args: unknown[]) => mockSendShellWalletSyncCommand(...args),
	sendNativeRecoveryChatCommand: jest.fn(),
	nativeChatCommandOriginAllowed: () => true,
	SHELL_RECORD_REPLY_TIMEOUT_MS: 45_000,
}))

jest.mock('./nativeChatRouteRegister', () => ({
	probeNativeCapabilities: (...args: unknown[]) => mockProbeNativeCapabilities(...args),
}))

jest.mock('./passcode/mnemonicCipherV3', () => ({
	sealMnemonicV3: (...args: unknown[]) => mockSealMnemonicV3(...args),
	// The send side opens the cipher before it sends (SPEC v4 §3). The fixture envelope is not a real seal, so it opens here to the public phrase.
	openMnemonicV3: async () => ({ code: 'ok', phrase: 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about' }),
}))

jest.mock('./nativeWallet', () => ({
	rememberNativeEoa: (...args: unknown[]) => mockRememberNativeEoa(...args),
	notifyNativeWalletReady: (...args: unknown[]) => mockNotifyNativeWalletReady(...args),
}))

jest.mock('@/utils/cashTreesNativePwaLog', () => ({
	publishNativePwaLog: (...args: unknown[]) => mockPublishNativePwaLog(...args),
}))

jest.mock('./shellTxSeq', () => ({
	nextShellTxSeq: () => SEQ,
}))

import {
	getHomeHandoffView,
	resetHomeBridgeHandoffForTests,
	runColdStartHomeHandoffOnce,
	setPendingHomeMnemonicHandoff,
} from './homeBridgeHandoff'

class FakeIosWindow {
	location = { origin: 'https://shell.example' }
	top: unknown = this
	self: unknown = this
	CashTreesIOS = { chatModuleCommand: jest.fn() }
}

const shellAck = (result: Record<string, unknown>) => ({ kind: 'payload', payload: { type: 'ack', reqId: REQ_ID, ok: true, result } })
/** The command types the page actually sent to the shell in this test. */
const sentTypes = (): unknown[] => mockSendShellWalletSyncCommand.mock.calls.map(([cmd]) => (cmd as { type?: unknown }).type)

beforeEach(() => {
	Object.defineProperty(globalThis, 'window', { configurable: true, value: new FakeIosWindow() })
	resetHomeBridgeHandoffForTests()
	jest.clearAllMocks()
	mockIsCashTreesNativeWebView.mockReturnValue(true)
	mockGetCashTreesNativeNfcHost.mockReturnValue('ios')
	mockShellRecordTransportKind.mockReturnValue('chat')
	// The shell's capability answer lists no capability at all.
	mockProbeNativeCapabilities.mockResolvedValue({ answered: true, capabilities: [] })
	mockSendShellWalletSyncCommand.mockResolvedValue(shellAck({ sync: 'updated' }))
	mockSealMnemonicV3.mockResolvedValue(ENVELOPE)
})

afterEach(() => {
	Reflect.deleteProperty(globalThis, 'window')
})

describe('C19 shell import uses pwaWalletSync with no recovery capability', () => {
	it('plaintext import is sent as pwaWalletSync and completes the handoff', async () => {
		setPendingHomeMnemonicHandoff({ eoa: EOA, phrase: PHRASE, tag: 'x', origin: 'import' })
		await expect(runColdStartHomeHandoffOnce()).resolves.toBe('ok')
		expect(mockSendShellWalletSyncCommand).toHaveBeenCalledTimes(1)
		expect(mockSendShellWalletSyncCommand).toHaveBeenCalledWith({ type: 'pwaWalletSync', reqId: REQ_ID, phrase: PHRASE })
		expect(sentTypes()).toEqual(['pwaWalletSync'])
		expect(getHomeHandoffView()).toMatchObject({ kind: 'awaiting_init', eoa: EOA, seq: SEQ, origin: 'import' })
		expect(mockRememberNativeEoa).toHaveBeenCalledWith(EOA)
		expect(mockNotifyNativeWalletReady).toHaveBeenCalledWith('x', EOA)
	})

	it('import with a six-digit passcode is sent as the pwaWalletSync cipher and completes the handoff', async () => {
		mockSendShellWalletSyncCommand.mockResolvedValue(shellAck({ code: 'ok', stored: true, readback: 'match', decrypted: true }))
		setPendingHomeMnemonicHandoff({ eoa: EOA, phrase: PHRASE, tag: 'x', origin: 'import', passcode: '123456' })
		await expect(runColdStartHomeHandoffOnce()).resolves.toBe('ok')
		expect(mockSealMnemonicV3).toHaveBeenCalledWith(PHRASE, EOA, '123456')
		expect(mockSendShellWalletSyncCommand).toHaveBeenCalledTimes(1)
		expect(mockSendShellWalletSyncCommand).toHaveBeenCalledWith({ type: 'pwaWalletSync', reqId: REQ_ID, cipher: ENVELOPE, passcode: '123456' })
		expect(sentTypes()).toEqual(['pwaWalletSync'])
		expect(getHomeHandoffView()).toMatchObject({ kind: 'awaiting_init', eoa: EOA, seq: SEQ, origin: 'import' })
		expect(mockNotifyNativeWalletReady).toHaveBeenCalledWith('x', EOA)
	})

	it('create and import send the same pwaWalletSync command', async () => {
		setPendingHomeMnemonicHandoff({ eoa: EOA, phrase: PHRASE, tag: 'x', origin: 'create' })
		await expect(runColdStartHomeHandoffOnce()).resolves.toBe('ok')
		const created = mockSendShellWalletSyncCommand.mock.calls[0]

		resetHomeBridgeHandoffForTests()
		mockSendShellWalletSyncCommand.mockClear()
		setPendingHomeMnemonicHandoff({ eoa: EOA, phrase: PHRASE, tag: 'x', origin: 'import' })
		await expect(runColdStartHomeHandoffOnce()).resolves.toBe('ok')
		expect(mockSendShellWalletSyncCommand).toHaveBeenCalledTimes(1)
		expect(mockSendShellWalletSyncCommand.mock.calls[0]).toEqual(created)
	})
})
