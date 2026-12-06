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

export type PageForFirstHome =
	| { kind: 'valid'; eoa: string; phrase: string }
	| { kind: 'valid_cipher'; eoa: string; cipher: Record<string, unknown> }
	| { kind: 'unknown' }
	| { kind: 'none' }

export type FirstHomeAction =
	| { kind: 'skip'; reason: 'not_shell' | 'path_a_owns' | 'confirmed' }
	| { kind: 'send_plain'; eoa: string; phrase: string }
	| { kind: 'send_cipher'; eoa: string; cipher: Record<string, unknown>; passcode: string }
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
		return { kind: 'send_plain', eoa: input.page.eoa, phrase: input.page.phrase }
	}
	if (!input.heldPasscode) return { kind: 'hold', reason: 'passcode_not_in_memory' }
	return { kind: 'send_cipher', eoa: input.page.eoa, cipher: input.page.cipher, passcode: input.heldPasscode }
}

const accountKey = (eoa: string): string => String(eoa || '').trim().toLowerCase()

/**
 * The passcode of a pending cipher sync, in memory only, per account, bound to the ciphertext it was held with (C21, decision 18).
 * A hold is used only for that same ciphertext; any other ciphertext discards it.
 */
const heldPasscodes = new Map<string, { ct: string; passcode: string }>()
/** The cipher syncs this process has seen confirmed by the shell, keyed by account and ciphertext. */
const confirmedCiphers = new Set<string>()

export function holdPasscodeForSync(eoa: string, passcode: string, ct: string): void {
	if (!eoa || !passcode) return
	heldPasscodes.set(accountKey(eoa), { ct: String(ct), passcode })
}

/** The held passcode for this ciphertext, or undefined. A hold for another ciphertext is dropped here. */
export function heldPasscodeFor(eoa: string, ct: string): string | undefined {
	const key = accountKey(eoa)
	const held = heldPasscodes.get(key)
	if (!held) return undefined
	if (held.ct !== String(ct)) {
		heldPasscodes.delete(key)
		return undefined
	}
	return held.passcode
}

export function releasePasscodeForSync(eoa: string): void {
	heldPasscodes.delete(accountKey(eoa))
}

/** Every hold of this process is released (sign-out, a passcode change or disable). */
export function releaseAllPasscodeHolds(): void {
	heldPasscodes.clear()
}

/**
 * A resend is sent only when the page's current ciphertext is the one it was held with (C21). `wait` when the page record cannot be read
 * right now (null): the hold is kept and the next attempt asks again. Any other ciphertext discards the hold.
 */
export function decideHeldCipherSend(input: { sendCt: string; currentCt: string | null }): 'send' | 'discard' | 'wait' {
	if (input.currentCt === null) return 'wait'
	return input.currentCt === String(input.sendCt) ? 'send' : 'discard'
}

/**
 * A pending hand-over holds the passcode with its ciphertext and hands it to the registered mechanism. When nothing takes it (no
 * mechanism registered), the passcode is released at once (C21).
 */
export function handOffWithPasscodeHold(input: { eoa: string; ct: string; passcode: string; handOff: () => boolean }): boolean {
	holdPasscodeForSync(input.eoa, input.passcode, input.ct)
	const taken = input.handOff()
	if (!taken) releasePasscodeForSync(input.eoa)
	return taken
}

/**
 * The confirmed ledger follows the gate's mount (as the gate's own sets always did): a new mount forgets it, so a remount or a test starts clean.
 */
export function forgetConfirmedCiphers(): void {
	confirmedCiphers.clear()
}

export function markCipherConfirmed(eoa: string, ct: string): void {
	confirmedCiphers.add(`${accountKey(eoa)}|${String(ct)}`)
}

export function isCipherConfirmed(eoa: string, ct: string): boolean {
	return confirmedCiphers.has(`${accountKey(eoa)}|${String(ct)}`)
}

/**
 * After one cipher sync attempt (C21, decision 18): a confirmed ok records the cipher and releases the passcode; a terminal refusal (a
 * closed code, not retryable) releases it; any other unconfirmed attempt (retryable failure, unavailable bridge, superseded) keeps the
 * passcode held with its ciphertext for the resend. A store-only attempt (no passcode) holds nothing.
 */
export function afterCipherSync(
	eoa: string,
	ct: string,
	passcode: string | undefined,
	outcome: { kind: string; retryable?: boolean },
): void {
	if (outcome.kind === 'synced') {
		markCipherConfirmed(eoa, ct)
		releasePasscodeForSync(eoa)
		return
	}
	if (outcome.kind === 'failed' && outcome.retryable !== true) {
		releasePasscodeForSync(eoa)
		return
	}
	if (passcode) holdPasscodeForSync(eoa, passcode, ct)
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
