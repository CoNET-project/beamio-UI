/**
 * @jest-environment node
 *
 * S16 evidence 1 (D318, test only). No persisted address, a valid page mnemonic: does the chat get its phrase over pwaWalletSync?
 * The first-home decision (coldStartSync.decideFirstHomeSync) takes no persisted-address input, and the phrase sync
 * (createShellMnemonicSync) takes no account. This path never calls the G1 identity init (initShellIdentityOnly); the init stays unsent
 * with no hint (nativeWallet.initAccount.test.ts U3). SYNTHETIC values only: the public BIP-39 test vector.
 */
jest.mock('./chatWorkerBridge', () => ({ initShellIdentityOnly: jest.fn(), forgetInitRefusal: jest.fn() }))
jest.mock('./nativeRecovery', () => ({ queryNativeWalletStatus: jest.fn() }))
jest.mock('./nativeChatRouteRegister', () => ({ probeNativeCapabilities: jest.fn() }))
jest.mock('./coNETNodeRead', () => ({ readNodeListForInit: jest.fn(async () => []) }))
jest.mock('./shellIdentitySource', () => ({
	persistShellEoa: jest.fn(),
	readPersistedShellEoa: jest.fn(() => ''),
	forgetPersistedShellEoa: jest.fn(),
}))
jest.mock('@/utils/cashTreesNativePwaLog', () => ({ publishNativePwaLog: jest.fn() }))

import { queryNativeWalletStatus } from './nativeRecovery'
import { probeNativeCapabilities } from './nativeChatRouteRegister'
import { initShellIdentityOnly } from './chatWorkerBridge'
import { decideFirstHomeSync } from './coldStartSync'
import { reachNativeWallet } from './nativeWallet'
import { createShellMnemonicSync } from './shellMnemonicSync'

const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
const PAGE_EOA = '0x9858effd232b4033e47d90003d41ec34ecaeda94'

describe('S16 evidence 1: no persisted address, the page phrase still reaches the shell over pwaWalletSync', () => {
	beforeEach(() => {
		;(initShellIdentityOnly as jest.Mock).mockReset().mockResolvedValue({ ok: true })
		;(queryNativeWalletStatus as jest.Mock).mockReset().mockResolvedValue({ status: 'not_ready', notReadyReason: 'g1_uninitialized' })
		;(probeNativeCapabilities as jest.Mock).mockReset().mockResolvedValue({ answered: true, capabilities: ['identity.native-keys.v1'] })
	})

	it('S16-1c the G1 init is not sent with no persisted address (the real reachNativeWallet): the phrase route above is the handoff', async () => {
		await reachNativeWallet(PAGE_EOA)
		expect(initShellIdentityOnly).not.toHaveBeenCalled()
	})

	it('S16-1a the first-home decision for a valid page phrase is send_plain; its input has no persisted-address field', () => {
		expect(
			decideFirstHomeSync({ shell: true, pathA: 'idle', alreadyConfirmed: false, heldPasscode: undefined, passcodeAccount: false, page: { kind: 'valid', phrase: PHRASE } }),
		).toEqual({ kind: 'send_plain', phrase: PHRASE })
	})

	it('S16-1b the phrase is sent once as pwaWalletSync, an ok reply is synced, and no G1 init is sent on this path', async () => {
		const send = jest.fn(async () => 'ok' as const)
		const sync = createShellMnemonicSync({
			send,
			retryDelaysMs: [],
			wait: async () => undefined,
			log: () => undefined,
			bridgeAvailable: () => true,
			nextSeq: () => 1,
		})
		await expect(sync.sync(PHRASE)).resolves.toEqual({ kind: 'synced', tx: 1 })
		expect(send).toHaveBeenCalledTimes(1)
		expect(send).toHaveBeenCalledWith('pwaWalletSync', 1, PHRASE)
		expect(initShellIdentityOnly).not.toHaveBeenCalled()
	})
})
