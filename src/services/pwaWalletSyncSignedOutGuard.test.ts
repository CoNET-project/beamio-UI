/**
 * @jest-environment node
 *
 * H27: while the signed-out marker is set, both pwaWalletSync senders answer `locked` and send nothing. The guard runs before any check
 * or send, so the same call without the marker gives the transport answer (no window here: no_answer).
 */
import { sendPwaWalletSync, sendPwaWalletSyncCipher } from './pwaWalletSyncTransport'
import { clearShellSignedOut, markShellSignedOut } from './shellSignedOutMarker'

const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'

describe('signed-out marker guards the pwaWalletSync senders', () => {
	afterEach(() => clearShellSignedOut())

	it('plaintext sender: locked while the marker is set, the transport answer without it', async () => {
		markShellSignedOut()
		expect(await sendPwaWalletSync('pwaWalletSync', 1, PHRASE)).toEqual({ code: 'locked' })
		clearShellSignedOut()
		expect((await sendPwaWalletSync('pwaWalletSync', 1, PHRASE)).code).not.toBe('locked')
	})

	it('cipher sender: locked while the marker is set, even with a wrong passcode or cipher (nothing is checked or sent)', async () => {
		markShellSignedOut()
		expect(await sendPwaWalletSyncCipher('pwaWalletSync', 1, {}, '000000')).toEqual({ code: 'locked' })
	})
})
