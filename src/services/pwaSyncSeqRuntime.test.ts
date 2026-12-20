/**
 * @jest-environment node
 *
 * S2 (H27 c3) runtime: the transport sends through the channel, so an older seq never reaches the native side. The native command is
 * replaced by a mock (synthetic phrase, a public BIP-39 test vector; nothing real). If the transport stops calling the channel, the mock is
 * called for the regressed seq and the first assertion below turns red.
 */
// CRA resets mock implementations before each test (resetMocks), so the answer is set in beforeEach.
const mockSend = jest.fn()
jest.mock('./shellRecordTransport', () => ({
	sendShellWalletSyncCommand: (...args: unknown[]) => (mockSend as unknown as (...a: unknown[]) => unknown)(...args),
	shellRecordTransportKind: () => 'native',
}))

// S2 (c4): the transport and the channel are loaded fresh before each case (jest.resetModules): each case starts a new page session.
let T: typeof import('./pwaWalletSyncTransport')

const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'

describe('S2 runtime: seq regression never reaches the native side', () => {
	beforeEach(() => {
		jest.resetModules()
		T = require('./pwaWalletSyncTransport')
		mockSend.mockReset()
		mockSend.mockImplementation(async () => ({ kind: 'payload', payload: { ok: false, error: 'stale_seq' } }))
	})

	it('a newer seq is sent; an older seq is answered stale_seq and the native command is not called for it', async () => {
		await T.sendPwaWalletSync('pwaWalletSync', 700, PHRASE)
		expect(mockSend).toHaveBeenCalledTimes(1)
		const r = await T.sendPwaWalletSync('pwaWalletSync', 699, PHRASE)
		expect(r).toEqual({ code: 'stale_seq' })
		expect(mockSend).toHaveBeenCalledTimes(1)
	})

	it('an equal seq (a retry) is sent again', async () => {
		await T.sendPwaWalletSync('pwaWalletSync', 800, PHRASE)
		await T.sendPwaWalletSync('pwaWalletSync', 800, PHRASE)
		expect(mockSend).toHaveBeenCalledTimes(2)
	})
})
