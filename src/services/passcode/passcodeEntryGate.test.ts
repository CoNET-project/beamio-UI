/** After J246, wallet.passcode.v1 is gone: shell passcode entry is never operable. */
import { passcodeEntryOperable } from './passcodeEntryGate'

describe('passcodeEntryOperable (fail closed after J246)', () => {
	it('null/undefined/empty: not operable', () => {
		expect(passcodeEntryOperable(null)).toBe(false)
		expect(passcodeEntryOperable(undefined)).toBe(false)
		expect(passcodeEntryOperable([])).toBe(false)
	})
	it('even a listed wallet.passcode.v1 string is not operable', () => {
		expect(passcodeEntryOperable('wallet.passcode.v1' as unknown as string[])).toBe(false)
		expect(passcodeEntryOperable(['identity.native-keys.v1'])).toBe(false)
		expect(passcodeEntryOperable(['identity.native-keys.v1', 'wallet.passcode.v1'])).toBe(false)
	})
})
