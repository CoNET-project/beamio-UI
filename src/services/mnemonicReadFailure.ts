/**
 * Where the start goes when the recovery phrase could not be read. The product rule (2026-11-28): it goes to the onboarding, and every stored
 * record, key and chat is kept (nothing is deleted or overwritten). A definite read error goes there at once; an answer that may still come
 * (not ready, a timeout) is waited for up to the deadline first. A passcode lock is not a read failure: the unlock page keeps it.
 * The 20 s deadline is the value of 5d33e5eb (the 0.53.65 implementation); the 12 s figure of the P4/P7 digest entry is not this deadline (pending PM check).
 */
export const MNEMONIC_READ_DEADLINE_MS = 20_000

export type ReadFailureStep = 'onboarding' | 'wait'

export function readFailureStep(input: { definite: boolean; firstFailureAt: number; now: number }): ReadFailureStep {
	if (input.definite) return 'onboarding'
	return input.now - input.firstFailureAt >= MNEMONIC_READ_DEADLINE_MS ? 'onboarding' : 'wait'
}
