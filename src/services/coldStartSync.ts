/**
 * C20 (decision 12): the cold-start route and the first /home sync.
 *
 * - A passcode account that is not unlocked in this session does not enter /home (decideValidCipherRoute).
 * - After a cold start, the first entry to /home syncs the page mnemonic to the shell once per process (decideFirstHomeSync):
 *   a plaintext page sends plaintext; a passcode account sends cipher plus passcode; Path A keeps its own handoff when it owns one.
 * - A pending cipher sync is resent with its passcode. The page keeps the passcode in memory only, only until that cipher sync is
 *   confirmed (ok). Nothing here is stored, written to a record or logged.
 *
 * The decisions are pure. The state is per JS process and per account (EOA, lower case).
 */

export type ValidCipherRoute = 'lock' | 'home'

/** A passcode account routes to /home only when this session has unlocked it. */
export function decideValidCipherRoute(sessionUnlocked: boolean): ValidCipherRoute {
	return sessionUnlocked ? 'home' : 'lock'
}

export type PathAView = 'idle' | 'pending' | 'syncing' | 'failed' | 'awaiting_init' | 'ready'

/** The page's first-entry evidence carries no account (D142 B2, D-06): an account is derived from a mnemonic where one is needed, never read here. */
export type PageForFirstHome =
	| { kind: 'valid'; phrase: string }
	| { kind: 'valid_cipher'; cipher: Record<string, unknown> }
	| { kind: 'unknown' }
	| { kind: 'none' }

export type FirstHomeAction =
	| { kind: 'skip'; reason: 'not_shell' | 'path_a_owns' | 'confirmed' }
	| { kind: 'send_plain'; phrase: string }
	| { kind: 'send_cipher'; cipher: Record<string, unknown>; passcode: string }
	| { kind: 'retry'; reason: 'page_unknown' }
	| { kind: 'hold'; reason: 'passcode_not_in_memory' | 'passcode_account_plain' }
	| { kind: 'none'; reason: 'no_page_mnemonic' }

export function decideFirstHomeSync(input: {
	shell: boolean
	pathA: PathAView
	page: PageForFirstHome
	/** This process has already had this exact mnemonic or cipher confirmed by the shell. */
	alreadyConfirmed: boolean
	/** The passcode held in memory for this account (set when the cipher sync is not yet confirmed). */
	heldPasscode: string | undefined
	/** The account has a passcode (or its state cannot be read). Such an account never sends its plaintext (SPEC v4 W11). */
	passcodeAccount: boolean
}): FirstHomeAction {
	if (!input.shell) return { kind: 'skip', reason: 'not_shell' }
	if (input.pathA !== 'idle') return { kind: 'skip', reason: 'path_a_owns' }
	if (input.page.kind === 'unknown') return { kind: 'retry', reason: 'page_unknown' }
	if (input.page.kind === 'none') return { kind: 'none', reason: 'no_page_mnemonic' }
	if (input.alreadyConfirmed) return { kind: 'skip', reason: 'confirmed' }
	if (input.page.kind === 'valid') {
		if (input.passcodeAccount) return { kind: 'hold', reason: 'passcode_account_plain' }
		return { kind: 'send_plain', phrase: input.page.phrase }
	}
	if (!input.heldPasscode) return { kind: 'hold', reason: 'passcode_not_in_memory' }
	return { kind: 'send_cipher', cipher: input.page.cipher, passcode: input.heldPasscode }
}

/**
 * The envelope tuple `v|salt|iv|ct` (D142 B2, D-01): the key of a held passcode and of a confirmed cipher. It is held in memory only, never stored,
 * written to a record or logged. Two envelopes with the same ct but another salt are two keys.
 */
export function cipherKey(cipher: Record<string, unknown>): string {
	const c = cipher ?? {}
	return [c.v, c.salt, c.iv, c.ct].map((x) => String(x ?? '')).join('|')
}

/**
 * The passcode of a pending cipher sync, in memory only, keyed by the envelope it was held with (C21, decision 18). A hold is used only for that
 * same envelope: any other envelope has no hold.
 */
const heldPasscodes = new Map<string, string>()
/** The cipher syncs this process has seen confirmed by the shell, keyed by the envelope tuple. */
const confirmedCiphers = new Set<string>()

export function holdPasscodeForSync(cipher: Record<string, unknown>, passcode: string): void {
	if (!cipher || !passcode) return
	heldPasscodes.set(cipherKey(cipher), passcode)
}

/** The held passcode for this envelope, or undefined. */
export function heldPasscodeFor(cipher: Record<string, unknown>): string | undefined {
	return heldPasscodes.get(cipherKey(cipher))
}

export function releasePasscodeForSync(cipher: Record<string, unknown>): void {
	heldPasscodes.delete(cipherKey(cipher))
}

/** Every hold of this process is released (sign-out, a passcode change or disable). */
export function releaseAllPasscodeHolds(): void {
	heldPasscodes.clear()
}

/**
 * A resend is sent only when the page's current ciphertext is the one it was held with (C21). `wait` when the page record cannot be read
 * right now (null): the hold is kept and the next attempt asks again. Any other ciphertext discards the hold.
 */
export function decideHeldCipherSend(input: { sendCipher: Record<string, unknown>; currentCipher: Record<string, unknown> | null }): 'send' | 'discard' | 'wait' {
	if (input.currentCipher === null) return 'wait'
	return cipherKey(input.currentCipher) === cipherKey(input.sendCipher) ? 'send' : 'discard'
}

/**
 * A pending hand-over holds the passcode with its ciphertext and hands it to the registered mechanism. When nothing takes it (no
 * mechanism registered), the passcode is released at once (C21).
 */
export function handOffWithPasscodeHold(input: { cipher: Record<string, unknown>; passcode: string; handOff: () => boolean }): boolean {
	holdPasscodeForSync(input.cipher, input.passcode)
	const taken = input.handOff()
	if (!taken) releasePasscodeForSync(input.cipher)
	return taken
}

/**
 * The confirmed ledger follows the gate's mount (as the gate's own sets always did): a new mount forgets it, so a remount or a test starts clean.
 */
export function forgetConfirmedCiphers(): void {
	confirmedCiphers.clear()
}

export function markCipherConfirmed(cipher: Record<string, unknown>): void {
	confirmedCiphers.add(cipherKey(cipher))
}

export function isCipherConfirmed(cipher: Record<string, unknown>): boolean {
	return confirmedCiphers.has(cipherKey(cipher))
}

/**
 * After one cipher sync attempt (C21, decision 18): a confirmed ok records the cipher and releases the passcode; a terminal refusal (a
 * closed code, not retryable) releases it; any other unconfirmed attempt (retryable failure, unavailable bridge, superseded) keeps the
 * passcode held with its ciphertext for the resend. A store-only attempt (no passcode) holds nothing.
 */
export function afterCipherSync(
	cipher: Record<string, unknown>,
	passcode: string | undefined,
	outcome: { kind: string; retryable?: boolean },
): void {
	if (outcome.kind === 'synced') {
		markCipherConfirmed(cipher)
		releasePasscodeForSync(cipher)
		return
	}
	if (outcome.kind === 'failed' && outcome.retryable !== true) {
		releasePasscodeForSync(cipher)
		return
	}
	if (passcode) holdPasscodeForSync(cipher, passcode)
}

/**
 * An unlock cipher sync that the shell has not confirmed is handed to the pending-sync mechanism (resent with its passcode) only when a later
 * attempt can change the answer: a retryable failure or an unavailable bridge. A confirmed sync, a closed refusal (terminal) and a superseded
 * answer are not handed over.
 */
export function shouldHandOverCipher(outcome: { kind: string; retryable?: boolean }): boolean {
	if (outcome.kind === 'unavailable') return true
	return outcome.kind === 'failed' && outcome.retryable === true
}

export type FirstHomeAnswer = 'done' | 'retry' | 'skip'

let firstHomeHandler: (() => Promise<FirstHomeAnswer>) | null = null
let firstHomeDone = false

/** Registered by the app gate (the page read and the sends are its own). null removes it. */
export function setFirstHomeSyncHandler(handler: (() => Promise<FirstHomeAnswer>) | null): void {
	firstHomeHandler = handler
}

/**
 * The first /home entry of this JS process. Runs the registered handler once; a `retry` answer keeps the entry open so the next
 * call asks again. Returns `none` when no handler is registered (nothing is marked done).
 */
export async function runFirstHomeSyncOnce(): Promise<'done' | 'retry' | 'skip' | 'none'> {
	if (firstHomeDone) return 'skip'
	const handler = firstHomeHandler
	if (!handler) return 'none'
	let answer: FirstHomeAnswer
	try {
		answer = await handler()
	} catch {
		return 'retry'
	}
	if (answer === 'retry') return 'retry'
	firstHomeDone = true
	return answer === 'skip' ? 'skip' : 'done'
}

/**
 * Whether a first-entry answer must be asked again. `retry` (the page read is unknown) and `none` (the gate has not registered its handler yet:
 * the Home effect runs before the gate's effect) are not final. `done` and `skip` are.
 */
export function firstHomeNeedsRetry(answer: 'done' | 'retry' | 'skip' | 'none'): boolean {
	return answer === 'retry' || answer === 'none'
}

export type FirstHomeLoopDeps = {
	/** Path A's own decision, awaited before the first-entry run (a failure does not stop the run). */
	awaitPathA: () => Promise<unknown>
	run: () => Promise<'done' | 'retry' | 'skip' | 'none'>
	delayFor: (attempt: number) => number
	schedule: (fn: () => void, ms: number) => unknown
	clear: (handle: unknown) => void
}

/**
 * The first-entry loop of one /home visit (C21, review point 2). It runs after Path A, asks again while the answer is not final, and
 * returns the cancel for the effect cleanup: after a cancel nothing starts, nothing is scheduled, and a timer already scheduled is cleared.
 * A run that is already in flight is not stopped (its send is not interrupted), but its answer schedules nothing.
 */
export function startFirstHomeLoop(deps: FirstHomeLoopDeps): () => void {
	let cancelled = false
	let attempt = 0
	let handle: unknown
	const retryLater = (): void => {
		attempt += 1
		handle = deps.schedule(step, deps.delayFor(attempt))
	}
	const step = (): void => {
		if (cancelled) return
		void deps.run().then(
			(answer) => {
				if (cancelled || !firstHomeNeedsRetry(answer)) return
				retryLater()
			},
			() => {
				if (!cancelled) retryLater()
			},
		)
	}
	const start = (): void => {
		if (!cancelled) step()
	}
	void deps.awaitPathA().then(start, start)
	return () => {
		cancelled = true
		if (handle !== undefined) deps.clear(handle)
		handle = undefined
	}
}

/** Test seam: clears every piece of state in this module. */
export function resetColdStartSyncForTests(): void {
	heldPasscodes.clear()
	confirmedCiphers.clear()
	firstHomeHandler = null
	firstHomeDone = false
}
