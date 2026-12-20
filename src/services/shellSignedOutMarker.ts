/**
 * The signed-out marker of the Switch / Restore Wallet flow (H27, approved).
 *
 * After the sign-out the page still holds a copy of the old account's phrase (signOutLocal.ts: the sign-out deletes no wallet), so the
 * background sync must not send anything until the user is in a new account or has come back to the old one with its passcode.
 * While the marker is set the pwaWalletSync senders return `locked` without sending (pwaWalletSyncTransport.ts): nothing is sent and
 * nothing is shown as a failure; the sync waits as it does for a locked native side.
 *
 * The marker is in memory only. It is set by the switch flow and cleared by: the passcode unlock of the old account, the close of the
 * restore page for an account without a passcode, a restore that completes, and a new account created. A page reload clears it; the
 * storage key that would keep it across a reload is not added (it would be a new stored key, which needs Peter's approval).
 */
import { bumpSyncGeneration } from './pwaSyncRestoreGate'

let signedOut = false

/** Set by the switch flow before the sign-out, so no sync can run between the sign-out and the restore. */
export function markShellSignedOut(): void {
	signedOut = true
	bumpSyncGeneration()
}

/** Cleared only at the points listed above. */
export function clearShellSignedOut(): void {
	signedOut = false
	bumpSyncGeneration()
}

export function isShellSignedOut(): boolean {
	return signedOut
}
