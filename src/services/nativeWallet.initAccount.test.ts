/**
 * @jest-environment node
 *
 * The G1 identity-only init takes its address from the caller (the local home's own account) when one is given, and sends nothing for
 * an empty one. The persisted public address only decides whether an init is sent when the caller gives no account (S16 R1).
 * Synthetic values only.
 */
jest.mock('./nativeRecovery', () => ({ queryNativeWalletStatus: jest.fn() }))
jest.mock('./chatWorkerBridge', () => ({ initShellIdentityOnly: jest.fn(), forgetInitRefusal: jest.fn() }))
jest.mock('./nativeChatRouteRegister', () => ({ probeNativeCapabilities: jest.fn() }))
jest.mock('./coNETNodeRead', () => ({ readNodeListForInit: jest.fn(async () => []) }))
jest.mock('./shellIdentitySource', () => ({
	persistShellEoa: jest.fn(),
	readPersistedShellEoa: jest.fn(() => ''),
	forgetPersistedShellEoa: jest.fn(),
}))
jest.mock('@/utils/cashTreesNativePwaLog', () => ({ publishNativePwaLog: jest.fn() }))

import { queryNativeWalletStatus } from './nativeRecovery'
import { initShellIdentityOnly } from './chatWorkerBridge'
import { probeNativeCapabilities } from './nativeChatRouteRegister'
import { forgetNativeEoa, reachNativeWallet, takeInitRefusal } from './nativeWallet'

const ADDR_KEPT = '0x' + '11'.repeat(20) // the persisted public address (an earlier account)
const ADDR_PAGE = '0x' + '22'.repeat(20) // the local home's mnemonic account
const notReady = { status: 'not_ready', notReadyReason: 'g1_uninitialized' }

/** A native layer that accepts only the account it holds (ADDR_PAGE), and otherwise answers address_mismatch. */
function nativeHoldsPageAccount(eoa: string): Promise<{ ok: boolean; reason?: string }> {
	return Promise.resolve(eoa === ADDR_PAGE ? { ok: true } : { ok: false, reason: 'address_mismatch' })
}

beforeEach(() => {
	;(queryNativeWalletStatus as jest.Mock).mockReset().mockResolvedValue(notReady)
	;(initShellIdentityOnly as jest.Mock).mockReset().mockResolvedValue({ ok: true })
	;(probeNativeCapabilities as jest.Mock).mockReset().mockResolvedValue({ answered: true, capabilities: ['identity.native-keys.v1'] })
	const { readPersistedShellEoa } = jest.requireMock('./shellIdentitySource') as { readPersistedShellEoa: jest.Mock }
	readPersistedShellEoa.mockReset().mockReturnValue(ADDR_KEPT)
	const { readNodeListForInit } = jest.requireMock('./coNETNodeRead') as { readNodeListForInit: jest.Mock }
	readNodeListForInit.mockReset().mockResolvedValue([])
	takeInitRefusal()
})

describe('the G1 init address is the local home account, the persisted address only decides whether to send', () => {
	it('U1 gateSyncDoesNotLeaveStaleHint: a stale persisted address does not become the init address', async () => {
		await reachNativeWallet(ADDR_PAGE)
		expect(initShellIdentityOnly).toHaveBeenCalledTimes(1)
		expect((initShellIdentityOnly as jest.Mock).mock.calls[0][0]).toBe(ADDR_PAGE)
	})

	it('U2 pwaWalletSyncReplyLostNoMismatch: the native layer holds the page account, so no refusal is recorded', async () => {
		;(initShellIdentityOnly as jest.Mock).mockImplementation(nativeHoldsPageAccount)
		await reachNativeWallet(ADDR_PAGE)
		expect(takeInitRefusal()).toBeNull()
	})

	it('U3 coldStartPageValidNoKeyInitSent: no persisted address and a page account sends one init for the page account', async () => {
		const { readPersistedShellEoa } = jest.requireMock('./shellIdentitySource') as { readPersistedShellEoa: jest.Mock }
		readPersistedShellEoa.mockReturnValue('')
		await reachNativeWallet(ADDR_PAGE)
		expect(initShellIdentityOnly).toHaveBeenCalledTimes(1)
		expect((initShellIdentityOnly as jest.Mock).mock.calls[0][0]).toBe(ADDR_PAGE)
	})

	it('U4 signOutThenPageAccountInit: after sign-out an empty account sends no init, and the page account sends one', async () => {
		forgetNativeEoa()
		const { readPersistedShellEoa } = jest.requireMock('./shellIdentitySource') as { readPersistedShellEoa: jest.Mock }
		readPersistedShellEoa.mockReturnValue('')
		await reachNativeWallet('')
		expect(initShellIdentityOnly).not.toHaveBeenCalled()
		await reachNativeWallet(ADDR_PAGE)
		expect(initShellIdentityOnly).toHaveBeenCalledTimes(1)
		expect((initShellIdentityOnly as jest.Mock).mock.calls[0][0]).toBe(ADDR_PAGE)
	})

	it('U7 noAccountNoKeyNoInit: a call with no account and no persisted address sends no init', async () => {
		const { readPersistedShellEoa } = jest.requireMock('./shellIdentitySource') as { readPersistedShellEoa: jest.Mock }
		readPersistedShellEoa.mockReturnValue('')
		await reachNativeWallet()
		expect(initShellIdentityOnly).not.toHaveBeenCalled()
	})

	it('U5 emptyAccountNoInit: an empty page account sends no init even when an address is persisted', async () => {
		await reachNativeWallet('')
		expect(initShellIdentityOnly).not.toHaveBeenCalled()
	})

	it('U6 lockedColdStartNoInit: a passcode-locked wallet sends no init even when an address is persisted', async () => {
		;(queryNativeWalletStatus as jest.Mock).mockResolvedValue({ status: 'not_ready', notReadyReason: 'passcode_not_provided' })
		await reachNativeWallet(ADDR_PAGE)
		expect(initShellIdentityOnly).not.toHaveBeenCalled()
	})
})
