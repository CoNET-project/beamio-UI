/**
 * Hand-off of a pending set (decision follow-up, 2026-11-22, item 1). A set whose first pwaWalletSync was not confirmed
 * (sync_pending) is given to the app's existing background sync mechanism (V2 tests; the schedule; completion only on the shell's
 * read-back). This module adds no retry of its own: it only calls the handler the app registers. Without a handler the call reports false
 * and nothing is retried here. The cipher carries no passcode.
 */
/** C20 (decision 12): a pending cipher is resent with its passcode when the page holds one (the passcode is never stored). */
export type SyncPendingHandler = (cipher: Record<string, unknown>, eoa: string, passcode?: string) => void

let handler: SyncPendingHandler | null = null

/** Registered by the app's sync mechanism (the page gate). null removes it. */
export function setSyncPendingHandler(h: SyncPendingHandler | null): void {
	handler = h
}

/**
 * Gives one pending cipher to the registered mechanism. Returns false when none is registered (nothing was sent).
 * With a passcode the mechanism receives it as the third argument; without one it is called with the cipher and the account only.
 */
export function handOffSyncPending(cipher: Record<string, unknown>, eoa: string, passcode?: string): boolean {
	if (!handler) return false
	if (passcode === undefined) handler(cipher, eoa)
	else handler(cipher, eoa, passcode)
	return true
}
