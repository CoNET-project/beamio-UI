import { MNEMONIC_READ_DEADLINE_MS, readFailureStep } from './mnemonicReadFailure'

describe('where a failed read of the recovery phrase goes (2026-11-28: onboarding, data kept; deadline 12 s, PM J39)', () => {
	it('the deadline is 12 s (the same constant as the splash deadline)', () => {
		expect(MNEMONIC_READ_DEADLINE_MS).toBe(12_000)
	})
	it('a definite read error goes to the onboarding at once', () => {
		expect(readFailureStep({ definite: true, firstFailureAt: 1000, now: 1000 })).toBe('onboarding')
	})
	it('a read that may still answer waits up to 11,999 ms', () => {
		expect(readFailureStep({ definite: false, firstFailureAt: 1000, now: 1000 })).toBe('wait')
		expect(readFailureStep({ definite: false, firstFailureAt: 1000, now: 1000 + 11_999 })).toBe('wait')
	})
	it('a read still unanswered at 12,000 ms goes to the onboarding (boundary)', () => {
		expect(readFailureStep({ definite: false, firstFailureAt: 1000, now: 1000 + 12_000 })).toBe('onboarding')
	})
	it('a read unanswered beyond the deadline stays on the onboarding', () => {
		expect(readFailureStep({ definite: false, firstFailureAt: 1000, now: 1000 + 17_000 })).toBe('onboarding')
	})
})
