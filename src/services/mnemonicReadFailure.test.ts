import { MNEMONIC_READ_DEADLINE_MS, readFailureStep } from './mnemonicReadFailure'

describe('where a failed read of the recovery phrase goes', () => {
	it('a definite read error goes to the onboarding at once', () => {
		expect(readFailureStep({ definite: true, firstFailureAt: 1000, now: 1000 })).toBe('onboarding')
	})
	it('an answer that may still come is waited for up to the deadline, then the onboarding', () => {
		expect(readFailureStep({ definite: false, firstFailureAt: 1000, now: 1000 + MNEMONIC_READ_DEADLINE_MS - 1 })).toBe('wait')
		expect(readFailureStep({ definite: false, firstFailureAt: 1000, now: 1000 + MNEMONIC_READ_DEADLINE_MS })).toBe('onboarding')
	})
})
