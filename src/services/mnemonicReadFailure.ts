/**
 * A failed or unfinished mnemonic read is unknown, including after the old 20 s deadline.
 * The caller keeps the retry state and existing data. A passcode lock uses the unlock page.
 */
export const MNEMONIC_READ_DEADLINE_MS = 20_000

export type ReadFailureStep = 'onboarding' | 'wait'

export function readFailureStep(_input: { definite: boolean; firstFailureAt: number; now: number }): ReadFailureStep {
	return 'wait'
}
