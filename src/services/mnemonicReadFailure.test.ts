import { MNEMONIC_READ_DEADLINE_MS, readFailureStep } from './mnemonicReadFailure'

describe('where a failed read of the recovery phrase goes (2026-11-28: onboarding, data kept)', () => {
	it('the deadline is the 0.53.65 value (20 s)', () => {
		expect(MNEMONIC_READ_DEADLINE_MS).toBe(20_000)
	})
	it('a definite read error goes to the onboarding at once', () => {
		expect(readFailureStep({ definite: true, firstFailureAt: 1000, now: 1000 })).toBe('onboarding')
	})
	it('a read that may still answer waits before the deadline', () => {
		expect(readFailureStep({ definite: false, firstFailureAt: 1000, now: 1000 })).toBe('wait')
		expect(readFailureStep({ definite: false, firstFailureAt: 1000, now: 1000 + MNEMONIC_READ_DEADLINE_MS - 1 })).toBe('wait')
	})
	it('a read that is still unanswered at the deadline goes to the onboarding', () => {
		expect(readFailureStep({ definite: false, firstFailureAt: 1000, now: 1000 + MNEMONIC_READ_DEADLINE_MS })).toBe('onboarding')
		expect(readFailureStep({ definite: false, firstFailureAt: 1000, now: 1000 + MNEMONIC_READ_DEADLINE_MS + 5_000 })).toBe('onboarding')
	})
})
