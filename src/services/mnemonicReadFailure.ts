/**
 * Where the start goes when the recovery phrase could not be read. The product rule (2026-11-28): it goes to the onboarding, and every stored
 * record, key and chat is kept (nothing is deleted or overwritten). A read error is a wait until the 12 s deadline, then it goes there (据已裁推定（协议第 7 条原话＋J58 12 秒计时器）: the gate passes definite=false for read_error, which keeps it a wait without the cold-start predicate); an answer that may still come
 * (not ready, a timeout) is waited for up to the same deadline. A passcode lock is not a read failure: the unlock page keeps it.
 * The deadline is 12 s (PM J39, 2026-12-05: a browser read timeout of 12 s goes to the onboarding as an invalid phrase). The splash deadline
 * (AppEntryGate SPLASH_FORCE_DISMISS_MS) uses this same constant. The 20 s of af0ae0c4 is superseded by a forward fix.
 */
export const MNEMONIC_READ_DEADLINE_MS = 12_000

export type ReadFailureStep = 'onboarding' | 'wait'

/**
 * `definite` is true only for a definite read error that goes to the onboarding at once. No caller passes true now (据已裁推定, item 7 r3: every read
 * error is a wait until the deadline); the parameter stays for that future category and is not a live branch of the gate.
 */
export function readFailureStep(input: { definite: boolean; firstFailureAt: number; now: number }): ReadFailureStep {
	if (input.definite) return 'onboarding'
	return input.now - input.firstFailureAt >= MNEMONIC_READ_DEADLINE_MS ? 'onboarding' : 'wait'
}
