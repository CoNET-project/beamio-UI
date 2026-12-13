/**
 * Local sign-out ("Lock" in the UI). Shared by every entry point so the behaviour is the same wherever the user taps it.
 *
 * Order: lock the chat library (clears the rendered conversation), then the wallet passcode layer (drops the in-memory
 * secrets and asks for the passcode again). The gate shows the passcode screen only when a passcode is on.
 */
import { lockChatLocalOnLogout } from './chatLocalMigration'
import { lockWalletVaultOnLogout } from './beamio'
import { sendGlobalDestroyOnLogout } from './nativeKeyState'
import { VAULT_LOCKED_EVENT } from './walletVaultEvents'
import { SHELL_ENTRY_RESET_EVENT } from './shellEntryReset'
import { releaseShellSessionSignerHold } from './shellSessionSigner'
import { releaseAllPasscodeHolds } from './coldStartSync'
import { forgetNativeEoa } from './nativeWallet'
import { endBrowserVoiceForAccessLoss, markBrowserVoiceLogoutLockEvent } from './browserVoiceCallLifecycle'

const INFRA_NODE_SESSION_INVALIDATE_SYMBOL = Symbol.for('beamio:infraNodeSessionInvalidate')

export async function signOutLocalWallet(): Promise<void> {
	endBrowserVoiceForAccessLoss('logout')
	;(globalThis as Record<symbol, (() => void) | undefined>)[INFRA_NODE_SESSION_INVALIDATE_SYMBOL]?.()
	// the page-session key leaves memory first: a sign-out holds no account key.
	// hold-only release: the profile in memory is not blanked (the sign-out deletes no wallet; see the review)
	releaseShellSessionSignerHold()
	// C21 (decision 18): a sign-out leaves no held passcode in memory
	releaseAllPasscodeHolds()
	// D142 c8 (J496 M5 gap ①, reset point 登出): the kept public address is forgotten (memory and storage), so no later start inits the signed-out account
	forgetNativeEoa()
	// the App forgets the entered account, so a later wake-up for it runs the init again.
	if (typeof window !== 'undefined') window.dispatchEvent(new Event(SHELL_ENTRY_RESET_EVENT))
	await lockChatLocalOnLogout()
	// The logout and lock path tears the native chat session down with a valid reqId.
	sendGlobalDestroyOnLogout()
	const passcodeOn = await lockWalletVaultOnLogout()
	if (passcodeOn && typeof window !== 'undefined') {
		const event = new Event(VAULT_LOCKED_EVENT)
		markBrowserVoiceLogoutLockEvent(event)
		window.dispatchEvent(event)
	}
}
