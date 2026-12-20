/**
 * Switch / Restore Wallet (H27): cancel does nothing; confirm marks the sign-out first, signs out, then opens the restore flow; if the
 * restore flow cannot be opened (or the sign-out throws) the page stays signed out with the marker set.
 */
import { switchWalletAfterBackupConfirm } from './shellSwitchWallet'
import { clearShellSignedOut, isShellSignedOut } from './shellSignedOutMarker'

describe('Switch / Restore Wallet flow', () => {
	beforeEach(() => clearShellSignedOut())

	it('cancel: no sign-out, no restore entry, no marker', async () => {
		const signOut = jest.fn(async () => undefined)
		const openRestore = jest.fn(() => true)
		const outcome = await switchWalletAfterBackupConfirm(false, { signOut, openRestore })
		expect(outcome).toBe('cancelled')
		expect(signOut).not.toHaveBeenCalled()
		expect(openRestore).not.toHaveBeenCalled()
		expect(isShellSignedOut()).toBe(false)
	})

	it('confirm: the marker is set before the sign-out, then the restore flow opens', async () => {
		const order: string[] = []
		const signOut = jest.fn(async () => {
			order.push(`signOut:marker=${isShellSignedOut()}`)
		})
		const openRestore = jest.fn(() => {
			order.push('restore')
			return true
		})
		const outcome = await switchWalletAfterBackupConfirm(true, { signOut, openRestore })
		expect(outcome).toBe('restore_opened')
		expect(order).toEqual(['signOut:marker=true', 'restore'])
		expect(isShellSignedOut()).toBe(true)
	})

	it('the restore flow cannot be opened (returns false): unavailable, the page stays signed out', async () => {
		const outcome = await switchWalletAfterBackupConfirm(true, { signOut: async () => undefined, openRestore: () => false })
		expect(outcome).toBe('restore_unavailable')
		expect(isShellSignedOut()).toBe(true)
	})

	it('the sign-out throws: unavailable, and the marker stays set (no sync is safe to send)', async () => {
		const outcome = await switchWalletAfterBackupConfirm(true, {
			signOut: async () => {
				throw new Error('sign-out failed')
			},
			openRestore: () => true,
		})
		expect(outcome).toBe('restore_unavailable')
		expect(isShellSignedOut()).toBe(true)
	})
})
