/**
 * Call ownership and browsed thread, kept as two separate states.
 *
 * - `owner` is the address of the thread whose mounted Chat instance hosts the live
 *   call. It is set once and released only by that same thread's own end report.
 * - `browsed` is the thread the user is looking at. Tapping another chat changes only
 *   this value; it never moves, remounts or re-targets the call.
 *
 * Pure helpers only: no React, no shell bridge, no voice controller.
 */

export function normalizeChatAddress(address: string | null | undefined): string {
	return String(address ?? '').trim().toLowerCase()
}

/**
 * Owner of the live call after a thread reports its call state.
 * A first "active" report claims ownership; a second thread cannot take it over.
 * Only the owner's own "inactive" report releases it; other threads' reports are ignored.
 */
export function nextCallOwner(owner: string | null, address: string, active: boolean): string | null {
	const a = normalizeChatAddress(address)
	if (active) return owner ?? (a || null)
	return owner !== null && owner === a ? null : owner
}

/**
 * Chat instances that must stay mounted: the call host while a call is live (never
 * unmounted by browsing), plus the browsed thread when it is a different peer.
 */
export function mountedThreadAddresses(owner: string | null, browsed: string | null): string[] {
	const out: string[] = []
	if (owner) out.push(owner)
	const b = normalizeChatAddress(browsed)
	if (b && b !== owner) out.push(b)
	return out
}

/** The thread on screen, or null while the list is shown. */
export function visibleThread(owner: string | null, browsed: string | null, threadHidden: boolean): string | null {
	void owner
	if (threadHidden) return null
	const b = normalizeChatAddress(browsed)
	return b || null
}

/** Only the on-screen thread's Chat instance is shown; every other mounted instance stays hidden. */
export function isThreadShown(address: string, browsed: string | null, threadHidden: boolean, backgroundReject: boolean): boolean {
	if (threadHidden || backgroundReject) return false
	const b = normalizeChatAddress(browsed)
	return !!b && normalizeChatAddress(address) === b
}

/** One-shot auto actions (accept, reject, handoff error) go only to the browsed thread. */
export function receivesAutoActions(address: string, browsed: string | null): boolean {
	const b = normalizeChatAddress(browsed)
	return !!b && normalizeChatAddress(address) === b
}

/** A Chat instance that does not host the live call must not drive it (native listeners, dial state). */
export function callOwnedElsewhere(address: string, owner: string | null): boolean {
	return owner !== null && normalizeChatAddress(address) !== owner
}

/** Opening the call host again from the list or restore button shows the host, never another thread. */
export function threadAfterReveal(owner: string | null, browsed: string | null): string | null {
	return owner ?? (normalizeChatAddress(browsed) || null)
}

/**
 * Clears unread for the opened thread only. Returns null when that thread is not in the list,
 * so callers leave state untouched. Other threads keep their counts.
 */
export function markThreadRead<T extends { address?: string; unreadCount?: number; lastReadTs?: number }>(
	chats: T[],
	address: string,
	now: number,
): T[] | null {
	const addr = normalizeChatAddress(address)
	const idx = chats.findIndex(c => normalizeChatAddress(c?.address) === addr)
	if (idx < 0) return null
	const next = [...chats]
	next[idx] = { ...next[idx], unreadCount: 0, lastReadTs: now }
	return next
}
