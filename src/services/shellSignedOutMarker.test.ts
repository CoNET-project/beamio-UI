import { clearShellSignedOut, isShellSignedOut, markShellSignedOut } from './shellSignedOutMarker'

describe('signed-out marker (in memory)', () => {
	afterEach(() => clearShellSignedOut())

	it('is off by default, on after mark, off after clear', () => {
		expect(isShellSignedOut()).toBe(false)
		markShellSignedOut()
		expect(isShellSignedOut()).toBe(true)
		clearShellSignedOut()
		expect(isShellSignedOut()).toBe(false)
	})
})
