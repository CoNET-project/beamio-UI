/**
 * The Switch / Restore Wallet flow of the shell (H27, approved). The page asks for the backup confirmation first; only then does it
 * sign out (signOutLocalWallet) and open the existing restore flow (requestShellImportRestoreEntry). The signed-out marker is set before the
 * sign-out, so no sync can run between the two. If the restore flow cannot be opened the page stays signed out, with the marker set.
 */
import { markShellSignedOut } from './shellSignedOutMarker'

export type SwitchWalletOutcome = 'cancelled' | 'restore_opened' | 'restore_unavailable'

export interface SwitchWalletDeps {
	signOut: () => Promise<void>
	openRestore: () => boolean
}

/** `confirmed` is the user's answer to the backup confirmation. Cancel does nothing. */
export async function switchWalletAfterBackupConfirm(confirmed: boolean, deps: SwitchWalletDeps): Promise<SwitchWalletOutcome> {
	if (!confirmed) return 'cancelled'
	markShellSignedOut()
	try {
		await deps.signOut()
	} catch {
		return 'restore_unavailable'
	}
	return deps.openRestore() ? 'restore_opened' : 'restore_unavailable'
}
