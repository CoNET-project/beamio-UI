/**
 * The one silent resend of the page's copy when the native side answers no_key (H27, approved).
 *
 * The resend is sent only when every fact below holds, and then once per process and account. Anything else holds: nothing is sent and the
 * recovery entry is shown as before. A failed resend is not repeated automatically (the page offers a manual retry only).
 *
 * Facts (all must hold for `send`):
 *   - walletEoaAddress answers no_key explicitly, and rereadNativeAccountState() is absent (a second query, both explicit);
 *   - identityPublic answers no_key explicitly;
 *   - kPresent is not true (true means the native layer holds the key: recovery entry only, as before);
 *   - the page copy is usable: a valid phrase, or a cipher whose passcode is held for this session;
 *   - the copy's account is the current account;
 *   - not signed out, not locked;
 *   - the account is unchanged after the reads, and no send for it is in flight on this channel.
 */

export type ResendFacts = {
	walletEoaNoKey: boolean
	rereadAbsent: boolean
	identityNoKey: boolean
	kPresent: boolean | undefined
	secretReady: boolean
	accountMatches: boolean
	signedOut: boolean
	locked: boolean
	unchangedAfterReads: boolean
	inFlight: boolean
}

export type ResendDecision = 'send' | 'hold'

export function decideNoKeyResend(f: ResendFacts): ResendDecision {
	if (!f.walletEoaNoKey || !f.rereadAbsent || !f.identityNoKey) return 'hold'
	if (f.kPresent === true) return 'hold'
	if (!f.secretReady || !f.accountMatches) return 'hold'
	if (f.signedOut || f.locked) return 'hold'
	if (!f.unchangedAfterReads || f.inFlight) return 'hold'
	return 'send'
}

/** Once per process and account: the first `take` for an account wins; the rest of the process get false. */
export class NoKeyResendOnce {
	private readonly taken = new Set<string>()
	take(account: string): boolean {
		const key = account.toLowerCase()
		if (this.taken.has(key)) return false
		this.taken.add(key)
		return true
	}
}

/** The gate of the app: one instance for the page. */
export const noKeyResendOnce = new NoKeyResendOnce()
