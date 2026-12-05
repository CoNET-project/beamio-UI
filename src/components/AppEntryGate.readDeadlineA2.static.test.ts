/**
 * Commit A follow-up (PM J47, 2026-12-05; J48 final rule): the read deadline (12 s) ends in the onboarding, and no read-failure wait skips it.
 * - J47 1: the deadline path opens the onboarding through openOnboardingConfirmed (one confirming read first, no explicit-empty signal).
 * - J47 2: the pre-read unknown path is bounded by readFailureDue(false) before any wait (a definite read error no longer skips the deadline there).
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

describe('J47 1: the read deadline ends in the onboarding, not in a wait', () => {
	it('openOnboardingAfterReadFailure opens the onboarding through openOnboardingConfirmed (no startupWait, no acceptInvalid)', () => {
		const at = indexOrFail('const openOnboardingAfterReadFailure = (')
		const body = SRC.slice(at, at + 1200)
		expect(body).toContain('void openOnboardingConfirmed(')
		expect(body).toContain('skipExplicitEmptySignal: true')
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

	it('the pre-read unknown path asks readFailureDue(false) before it opens the onboarding or waits (J47 2)', () => {
		const anchor = indexOrFail('the 12 s read deadline; item 7 r3 keeps an unreadable')
		const due = SRC.indexOf('if (readFailureDue(false)) {', anchor)
		expect(due).toBeGreaterThan(anchor)
		const open = SRC.indexOf('openOnboardingAfterReadFailure(reqId, `pre-read ${pre.reason ?? \'unknown\'}`)', due)
		const wait = SRC.indexOf("`native pre-read unknown (${pre.reason ?? 'unknown'}): retry, no verdict`", due)
		expect(open).toBeGreaterThan(due)
		expect(wait).toBeGreaterThan(open)
		// the definite form is gone from the pre-read branch (HEAD dd1cbb67 had readFailureDue(pre.reason === 'read_error') there)
		expect(SRC).not.toContain("if (readFailureDue(pre.reason === 'read_error')) {")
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
