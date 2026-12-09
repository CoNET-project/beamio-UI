/**
 * UI chat access guard (unit e, the recorded rule).
 *
 * The PWA is the single authority for chat access while the UI is locked. The native SDK keeps no lock of its own.
 * - `lockChatAccess()` runs on every UI lock. It drops the in-memory passcode session key (walletVault session.pc).
 * - `unlockChatAccess()` runs only after a successful UI unlock. No account label is kept (D142 B1, E-04).
 * - `clearChatAccessState(passcodeOn)` runs on sign-out / account switch: the unlock is dropped, and the lock is kept only when a passcode is on.
 * - Reload: the state is module memory only, so a fresh module starts without any unlock record.
 *
 * Entry points (chatWorkerBridge.ts, chat.ts) call `chatAccessRefused(kind)` first and send no bridge request when it returns true.
 * Nothing here reads or writes the stored wallet; the storage format is unchanged.
 */
import { lockWalletSession } from './walletVault'
import { clearDerivedSigningArmor } from '../derivedSigningArmor'

/** The chat operations the guard covers. */
export type ChatAccessKind = 'send' | 'history_read' | 'history_load' | 'local_read'

/** D142 B1 (E-04): no account label is kept; nothing read it. */
export type ChatAccessState = {
	/** true while the UI lock is shown. Chat is refused. */
	readonly locked: boolean
}

let state: ChatAccessState = { locked: false }
const listeners = new Set<() => void>()

const publish = (next: ChatAccessState): void => {
	state = next
	for (const cb of [...listeners]) cb()
}

/** Current guard state. The object is replaced on every change (safe for useSyncExternalStore). */
export const getChatAccessState = (): ChatAccessState => state

/** Subscribes to state changes. Returns the unsubscribe function. */
export const subscribeChatAccess = (cb: () => void): (() => void) => {
	listeners.add(cb)
	return () => {
		listeners.delete(cb)
	}
}

/** A UI lock is shown. Drops the passcode session key and any unlock record. */
export function lockChatAccess(): void {
	lockWalletSession()
	// A UI lock drops the mnemonic-derived signing armor too. While locked nothing derives it again (the single gate in
	// ensureProfilePrivateKeyArmorFromMnemonic returns the input unchanged); the first derivation after unlockChatAccess() works.
	// The initial state is unlocked at module load (cold start); this guard does not change that window.
	clearDerivedSigningArmor()
	publish({ locked: true })
}

/** The UI unlock succeeded. Chat access resumes. */
export function unlockChatAccess(): void {
	publish({ locked: false })
}

/**
 * Sign-out or account switch: the passcode session key is dropped.
 * `passcodeOn` says whether the UI lock must be shown again (a passcode is set). Without a passcode nothing is locked.
 */
export function clearChatAccessState(passcodeOn: boolean): void {
	lockWalletSession()
	publish({ locked: passcodeOn })
}

/** True when the chat operation must be refused. The caller sends no bridge request in that case. */
export function chatAccessRefused(kind: ChatAccessKind): boolean {
	if (!state.locked) return false
	console.warn(`[chatAccess] ${kind} refused: UI locked`)
	return true
}
