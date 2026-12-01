/**
 * Owner decision 2026-11-29: when shell persistence of restored account B is not confirmed,
 * keep B pending, keep the home usable without announcing native-ready, and offer a visible retry.
 * Synthetic data only. This is an integration red test for the handoff path and its home notice.
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import HomeBridgeHandoffNotice from './HomeBridgeHandoffNotice'

const mockIsCashTreesNativeWebView = jest.fn(() => true)
const mockPwaWalletSyncTransportAvailable = jest.fn(() => true)
const mockSendPwaWalletSync = jest.fn(async () => ({ code: 'no_answer' as const }))
const mockSendPwaWalletSyncCipher = jest.fn(async () => ({ code: 'no_answer' as const }))
const mockNextShellTxSeq = jest.fn(() => 42)
const mockNotifyNativeWalletReady = jest.fn()
const mockRememberNativeEoa = jest.fn()

jest.mock('@/utils/cashTreesNativeNfc', () => ({
	isCashTreesNativeWebView: (...args: unknown[]) => mockIsCashTreesNativeWebView(...args),
}))
jest.mock('@/components/PgpRestoreFailedNotice', () => () => null)
jest.mock('@/utils/cashTreesNativePwaLog', () => ({ publishNativePwaLog: jest.fn() }))
jest.mock('@/services/pwaWalletSyncTransport', () => ({
	pwaWalletSyncTransportAvailable: (...args: unknown[]) => mockPwaWalletSyncTransportAvailable(...args),
	sendPwaWalletSync: (...args: unknown[]) => mockSendPwaWalletSync(...args),
	sendPwaWalletSyncCipher: (...args: unknown[]) => mockSendPwaWalletSyncCipher(...args),
}))
jest.mock('@/services/shellTxSeq', () => ({ nextShellTxSeq: (...args: unknown[]) => mockNextShellTxSeq(...args) }))
// Fixture (798f02e routed a native-shell 'import' origin over the typed recovery transport; this file was not updated with it).
// The adapter forwards that route to the same pwaWalletSync recorder, so the assertions below stay as written.
// 'ok' maps to 'accepted'; any other reply maps to 'no_answer'. The typed ack binding is covered by nativeWalletRecovery.test.ts.
jest.mock('@/services/nativeWalletRecovery', () => ({
	sendNativeWalletRecovery: async (input: { seq: number; eoa: string; phrase: string }) => {
		const send = mockSendPwaWalletSync as unknown as (...a: unknown[]) => Promise<{ code: string }>
		const reply = await send('pwaWalletSync', input.seq, input.phrase, input.eoa)
		return reply.code === 'ok' ? 'accepted' : 'no_answer'
	},
}))
jest.mock('@/services/nativeWallet', () => ({
	notifyNativeWalletReady: (...args: unknown[]) => mockNotifyNativeWalletReady(...args),
	rememberNativeEoa: (...args: unknown[]) => mockRememberNativeEoa(...args),
}))

import {
	captureHomeHandoffInitContext,
	peekPendingHomeMnemonicHandoff,
	reportHomeHandoffInitResult,
	resetHomeBridgeHandoffForTests,
	runColdStartHomeHandoffOnce,
	setPendingHomeMnemonicHandoff,
} from '@/services/homeBridgeHandoff'
import { registerShellImportRestoreEntry } from '@/services/restoreRetryEntry'
import { ShellChatGate } from '@/components/ShellChatUnavailableNotice'
import { resetShellSyncStatus } from '@/services/shellSyncStatus'
import { resetPersistNotice } from '@/services/persistNoticeStatus'

const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
const ACCOUNT_B = '0xa8E070649A1D98651D281FdD428BD3EeC0d279e0'

beforeEach(() => {
	resetHomeBridgeHandoffForTests()
	resetShellSyncStatus()
	resetPersistNotice()
	jest.clearAllMocks()
	mockIsCashTreesNativeWebView.mockReturnValue(true)
	mockPwaWalletSyncTransportAvailable.mockReturnValue(true)
	mockSendPwaWalletSync.mockResolvedValue({ code: 'no_answer' })
	mockNextShellTxSeq.mockReturnValue(42)
})

it('keeps restored B pending and visibly retryable when the shell does not confirm persistence', async () => {
	setPendingHomeMnemonicHandoff({ eoa: ACCOUNT_B, phrase: PHRASE, tag: 'synthetic-B' })
	mockSendPwaWalletSync.mockResolvedValueOnce({ code: 'no_answer' }).mockResolvedValueOnce({ code: 'ok' })
	render(<HomeBridgeHandoffNotice />)

	await act(async () => {
		await expect(runColdStartHomeHandoffOnce()).resolves.toBe('retry')
	})

	// The failed transaction must retain B and the same idempotency sequence, and must not announce ready.
	expect(peekPendingHomeMnemonicHandoff()).toMatchObject({ eoa: ACCOUNT_B, seq: 42 })
	expect(mockNotifyNativeWalletReady).not.toHaveBeenCalled()
	expect(mockRememberNativeEoa).not.toHaveBeenCalled()
	expect(mockSendPwaWalletSync).toHaveBeenCalledWith('pwaWalletSync', 42, PHRASE, ACCOUNT_B)

	// Owner decision: until the shell confirms B is durable, show pending/failure and a user-visible retry.
	expect(screen.getByText('New wallet is waiting to sync')).toBeTruthy()
	expect(screen.getByText('This wallet has not been confirmed on this device yet. The current chat stays hidden until the write is confirmed.')).toBeTruthy()
	fireEvent.click(screen.getByRole('button', { name: 'Retry wallet sync' }))
	await waitFor(() => expect(mockSendPwaWalletSync).toHaveBeenCalledTimes(2))
	expect(mockSendPwaWalletSync).toHaveBeenNthCalledWith(2, 'pwaWalletSync', 42, PHRASE, ACCOUNT_B)
	await waitFor(() => expect(mockNotifyNativeWalletReady).toHaveBeenCalledWith('synthetic-B', ACCOUNT_B))
})

it('does not render an old A chat record while the current B handoff is pending', () => {
	setPendingHomeMnemonicHandoff({ eoa: ACCOUNT_B, phrase: PHRASE, tag: 'synthetic-B' })
	render(<ShellChatGate><div data-testid="synthetic-A-chat-record">old account A record</div></ShellChatGate>)
	expect(screen.queryByTestId('synthetic-A-chat-record')).toBeNull()
	expect(screen.getByText('New wallet is waiting to sync')).toBeTruthy()
})

it('keeps imported B gated after init refusal and routes Retry Import into the shared PWA restore flow', async () => {
	mockSendPwaWalletSync.mockResolvedValue({ code: 'ok' })
	setPendingHomeMnemonicHandoff({ eoa: ACCOUNT_B, phrase: PHRASE, tag: 'synthetic-B', origin: 'import' })
	await expect(runColdStartHomeHandoffOnce()).resolves.toBe('ok')
	const initContext = captureHomeHandoffInitContext(ACCOUNT_B)
	expect(initContext?.seq).toBe(42)
	expect(reportHomeHandoffInitResult(initContext!, 'failed', 'closed')).toBe(true)
	const openSharedRestore = jest.fn()
	registerShellImportRestoreEntry(openSharedRestore)
	render(<HomeBridgeHandoffNotice />)
	expect(screen.getByText('Wallet saved; chat is starting')).toBeTruthy()
	fireEvent.click(screen.getByRole('button', { name: 'Retry import' }))
	expect(openSharedRestore).toHaveBeenCalledTimes(1)
	expect(peekPendingHomeMnemonicHandoff()).toBeNull()
	expect(mockNotifyNativeWalletReady).toHaveBeenCalledTimes(1)
	registerShellImportRestoreEntry(null)
})
