import { MNEMONIC_READ_DEADLINE_MS, readFailureStep } from './mnemonicReadFailure'

describe('where a failed read of the recovery phrase goes', () => {
	it('a definite read error remains unknown', () => {
		expect(readFailureStep({ definite: true, firstFailureAt: 1000, now: 1000 })).toBe('wait')
	})
	it('a timeout remains unknown even after the old deadline', () => {
		expect(readFailureStep({ definite: false, firstFailureAt: 1000, now: 1000 + MNEMONIC_READ_DEADLINE_MS - 1 })).toBe('wait')
		expect(readFailureStep({ definite: false, firstFailureAt: 1000, now: 1000 + MNEMONIC_READ_DEADLINE_MS })).toBe('wait')
	})
})
