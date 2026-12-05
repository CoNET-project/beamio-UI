/**
 * Commit A follow-up (PM J47, 2026-12-05; J48 final rule): the read deadline (12 s) ends in the onboarding, and no read-failure wait skips it.
 * - J58 1 (supersedes J47 1): the deadline path opens the onboarding directly (goOnboarding; no confirming read; no explicit-empty signal).
 * - J58 beta (supersedes J47 2): the pre-read unknown path asks readFailureDue(pre.reason === 'read_error'): a definite read error goes to the
 *   onboarding at once; any other unknown waits for the 12 s deadline.
 * - J47 3: every native start retry except the pending passcode is bounded; native_locked stays a wait and is not judged by the deadline.
 * - J48: no qualifying phrase (a private key alone included) goes to the onboarding; no compatibility path for it.
 * - S25 D1 (decided): acceptInvalid is passed only by the start route. The deadline path passes none, so a confirmed invalid phrase there still
 *   waits (escalated to PM, not decided here).
 * Source-level checks only; no key material.
 */
import { readFileSync } from 'fs'
import { join } from 'path'

const SRC = readFileSync(join(__dirname, 'AppEntryGate.tsx'), 'utf8')
const JUDGEMENT = readFileSync(join(__dirname, '..', 'services', 'accountJudgement.ts'), 'utf8')

function indexOrFail(needle: string): number {
	const at = SRC.indexOf(needle)
	expect(at).toBeGreaterThan(-1)
	return at
}

describe('J58 1: the read deadline ends in the onboarding, not in a wait (direct, no confirming read)', () => {
	it('openOnboardingAfterReadFailure closes the write permit and calls goOnboarding directly (no startupWait, no acceptInvalid)', () => {
		const at = indexOrFail('const openOnboardingAfterReadFailure = (')
		const body = SRC.slice(at, at + 1200)
		expect(body).toContain('setWritePermit(null')
		expect(body).toContain('goOnboarding(false)')
		expect(body).not.toContain('openOnboardingConfirmed(')
		expect(body).not.toContain('startupWait(')
		// S25 D1: only the start route passes acceptInvalid; the deadline path keeps the wait for a confirmed invalid phrase
		expect(body).not.toContain('acceptInvalid')
	})

	it('openOnboardingConfirmed keeps the original confirmation call: it forwards no acceptInvalid (S25 D1)', () => {
		const at = indexOrFail('const openOnboardingConfirmed = async (')
		const head = SRC.slice(at, at + 260)
		expect(head).not.toContain('acceptInvalid')
		expect(SRC).toContain("const verdict = opts?.alreadyConfirmed === true ? 'proceed' : await confirmNoMnemonicOnNative(reqId)")
	})

	it('the pre-read unknown path asks readFailureDue(pre.reason === \'read_error\') before it opens the onboarding or waits (J58 beta)', () => {
		const anchor = indexOrFail('a definite read error (read_error) goes to the onboarding at once')
		const due = SRC.indexOf("if (readFailureDue(pre.reason === 'read_error')) {", anchor)
		expect(due).toBeGreaterThan(anchor)
		const open = SRC.indexOf('openOnboardingAfterReadFailure(reqId, `pre-read ${pre.reason ?? \'unknown\'}`)', due)
		const wait = SRC.indexOf("`native pre-read unknown (${pre.reason ?? 'unknown'}): retry, no verdict`", due)
		expect(open).toBeGreaterThan(due)
		expect(wait).toBeGreaterThan(open)
		// J58 beta: the definite form is the pre-read rule again
		expect(SRC).toContain("if (readFailureDue(pre.reason === 'read_error')) {")
	})
})

describe('J47 3: no read-failure wait skips the read deadline', () => {
	it('native_locked returns before the retry branch and is not judged by the deadline', () => {
		const locked = indexOrFail("if (outcome.route === 'native_locked') {")
		const readRetry = indexOrFail("const readRetry = outcome.route === 'retry' && outcome.reason !== 'passcode_not_provided'")
		expect(locked).toBeLessThan(readRetry)
		expect(SRC.slice(locked, readRetry)).toContain('waitNativeLocked(\'pre-read locked\')')
	})

	it('every native start retry except passcode_not_provided is bounded by readFailureDue before its generic wait', () => {
		const readRetry = indexOrFail("const readRetry = outcome.route === 'retry' && outcome.reason !== 'passcode_not_provided'")
		const due = indexOrFail('if (readRetry && readFailureDue(false)) {')
		const open = indexOrFail('openOnboardingAfterReadFailure(reqId, `native start ${outcome.reason}`)')
		const generic = indexOrFail('startupWait(`native start: ${outcome.reason}`')
		expect(readRetry).toBeLessThan(due)
		expect(due).toBeLessThan(open)
		expect(open).toBeLessThan(generic)
		expect(SRC.slice(readRetry, due)).toContain('readFailedAtRef.current = readRetry ? readFailedAtRef.current : null')
	})

	it('the shell sealed-copy wait with no native key is bounded by readFailureDue before its wait', () => {
		const due = indexOrFail('openOnboardingAfterReadFailure(reqId, \'shell no_key: sealed-copy check unknown\')')
		const wait = indexOrFail('startupWait(\'shell no_key: sealed-copy check unknown\', \'sealed_copy_unknown\')')
		expect(due).toBeLessThan(wait)
		expect(SRC.slice(due - 120, due)).toContain('if (readFailureDue(false)) {')
	})
})

describe('J48: no qualifying phrase, a private key alone included, goes to the onboarding; no compatibility route', () => {
	it('a not_ready walletStatus with key_only routes straight to the onboarding (no hold, no deadline)', () => {
		expect(JUDGEMENT).toContain("if (input.walletStatus === 'not_ready') return { route: 'onboard', reason: input.notReadyReason === 'key_only' ? 'key_only' : 'confirmed_absent' }")
	})

	it('the gate has no key-only hold route for the start (the compatibility route is closed)', () => {
		expect(SRC).not.toMatch(/route: 'hold_key_only'|key_only_compat|legacyKeyOnly/)
	})
})

describe('J58 (2026-12-05): legitimate waits never start or fire the 12 s read deadline', () => {
	it('readFailureDue returns before any clock starts for a session with a valid phrase, a passcode sync pending or a native lock', () => {
		const at = indexOrFail('const readFailureDue = (definite: boolean): boolean => {')
		const body = SRC.slice(at, at + 700)
		const exclusion = body.indexOf('nativeLockedWaitRef.current')
		expect(exclusion).toBeGreaterThan(-1)
		expect(body).toContain('passcodePendingSyncRef.current')
		expect(exclusion).toBeLessThan(body.indexOf('readFailedAtRef.current = now'))
	})

	it('the deadline callback never decides during a native lock or a passcode sync pending', () => {
		const at = indexOrFail('readDeadlineFireRef.current = () => {')
		const body = SRC.slice(at, at + 600)
		expect(body).toContain('passcodePendingSyncRef.current || nativeLockedWaitRef.current')
		expect(body).toContain("openOnboardingAfterReadFailure(reqId, 'read deadline timer (12 s)')")
	})

	it('every pre-read answer sets the lock flag from its own kind; a native lock wait sets it', () => {
		expect(SRC).toContain("nativeLockedWaitRef.current = pre.kind === 'locked'")
		expect(SRC).toContain('const waitNativeLocked = (reason: string) => {\n\t\tnativeLockedWaitRef.current = true')
	})

	it('a decision clears the read deadline timer and the lock flag (markDecided)', () => {
		const at = indexOrFail('const markDecided = () => {')
		const body = SRC.slice(at, at + 900)
		expect(body).toContain('window.clearTimeout(readDeadlineTimerRef.current)')
		expect(body).toContain('nativeLockedWaitRef.current = false')
	})
})
