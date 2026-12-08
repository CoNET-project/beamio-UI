/**
 * D334 (b2), the page side: the first-open registration signature is given only when the account is still the current one and the chain
 * still matches the page's judgement (T0). The worker asks for the signature after its own decision; the page checks here, at the moment of
 * the signature, before anything is posted. A mismatch refuses the signature (sign_refused in the worker): nothing is written and the refusal
 * is logged, never shown. No protocol field is added (J850). Pure: the reads, the current-account test and the signer are injected.
 */

/**
 * The page's snapshot of our own chain record, taken at the judgement (T0). `blobDigest` is the keccak256 of the raw backup string
 * (getEncryptedPrivateKey) and is 'unreadable' when the backup could not be read: an unreadable snapshot never matches (fail closed).
 */
export type OwnKeySnapshot = {
	status: 'ok' | 'empty' | 'error'
	userKeyID?: string
	routeKeyID?: string
	routeArmor?: string
	privateBlob?: string
	publicArmored?: string
	blobDigest: string
}

/** The same record, the same public armor and the same backup bytes. An error or an unreadable backup never matches (fail closed). */
export function sameOwnKeySnapshot(a: OwnKeySnapshot, b: OwnKeySnapshot): boolean {
	if (a.status === 'error' || b.status === 'error') return false
	if (a.blobDigest === 'unreadable' || b.blobDigest === 'unreadable') return false
	return a.status === b.status
		&& (a.userKeyID ?? '') === (b.userKeyID ?? '')
		&& (a.routeKeyID ?? '') === (b.routeKeyID ?? '')
		&& (a.routeArmor ?? '') === (b.routeArmor ?? '')
		&& (a.privateBlob ?? '') === (b.privateBlob ?? '')
		&& (a.publicArmored ?? '') === (b.publicArmored ?? '')
		&& a.blobDigest === b.blobDigest
}

export type FirstOpenSignGuardDeps<Req> = {
	/** The snapshot the page judged at T0. */
	snapshot: OwnKeySnapshot
	/** True while the account that asked for the registration is the current one. */
	isCurrentAccount: () => boolean
	/** Re-reads the chain now (the same record, public armor and backup digest). A throw is a failed read and refuses. */
	readNow: () => Promise<OwnKeySnapshot>
	/** The page's signer (the same signer as before the guard). */
	sign: (request: Req) => Promise<string>
	/** Logs one line per refusal. Nothing is shown to the user. */
	log: (line: string) => void
}

/**
 * Wraps the page signer for the worker's first-open registration. Order: the current account first (no chain read when it changed), then the
 * chain against the T0 snapshot, then the signature. Each refusal throws before `sign` runs, so the worker gets no signature and posts nothing.
 */
export function guardFirstOpenSigner<Req>(deps: FirstOpenSignGuardDeps<Req>): (request: Req) => Promise<string> {
	return async (request: Req) => {
		if (!deps.isCurrentAccount()) {
			deps.log('first open signature refused: the current account changed (nothing written)')
			throw new Error('first_open_account_changed')
		}
		let now: OwnKeySnapshot
		try {
			now = await deps.readNow()
		} catch {
			deps.log('first open signature refused: the chain could not be re-read (nothing written)')
			throw new Error('first_open_read_failed')
		}
		if (!sameOwnKeySnapshot(deps.snapshot, now)) {
			deps.log('first open signature refused: the chain changed since the judgement (nothing written)')
			throw new Error('first_open_chain_changed')
		}
		return deps.sign(request)
	}
}
