/**
 * @jest-environment node
 *
 * An account change without a sign-out forgets the kept public address of the old account, so that no later G1 init sends it for the
 * new account. The page knows the change where a held record of another account is cleared before the page sync. Static check on the gate source.
 */
import { readFileSync } from 'fs'
import { join } from 'path'

const gate = readFileSync(join(__dirname, 'AppEntryGate.tsx'), 'utf8')

describe('an account change without a sign-out forgets the kept public address', () => {
	it('the gate imports forgetNativeEoa from the native wallet service', () => {
		expect(gate).toMatch(/import \{[^}]*\bforgetNativeEoa\b[^}]*\} from '@\/services\/nativeWallet'/)
	})

	it('the held-record clear for another account also forgets the kept address in the same branch', () => {
		const at = gate.indexOf('if (held && !recordMatchesAccount(held, mnemonicEoa(payload.phrase)))')
		expect(at).toBeGreaterThan(0)
		const branch = gate.slice(at, at + 400)
		expect(branch).toContain('clearFailureRecord(failureStore())')
		expect(branch).toContain('forgetNativeEoa()')
		expect(branch.indexOf('forgetNativeEoa()')).toBeGreaterThan(branch.indexOf('clearFailureRecord(failureStore())'))
	})
})
