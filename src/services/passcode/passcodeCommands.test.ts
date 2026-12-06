/**
 * After passcode retirement: six passcode commands and wallet.passcode.v1 are gone.
 * Only nativeIdentityCheck remains on the shared builder.
 */
import { buildPasscodeCommand, CREDENTIAL_FIELDS, nextPasscodeReqId, PASSCODE_COMMAND_FIELDS, passcodeCapabilityDeclared } from './passcodeCommands'

const EOA = '0x1111111111111111111111111111111111111111'
const BASE = { reqId: 1, eoa: EOA }

describe('PASSCODE_COMMAND_FIELDS after passcode retirement', () => {
	it('only lists nativeIdentityCheck', () => {
		expect(Object.keys(PASSCODE_COMMAND_FIELDS).sort()).toEqual(['nativeIdentityCheck'])
		expect(PASSCODE_COMMAND_FIELDS.nativeIdentityCheck).toEqual(['type', 'reqId', 'eoa'])
	})
	it('credential field names remain documented but unused by allowlist', () => {
		expect(CREDENTIAL_FIELDS).toEqual(['phrase', 'passcode', 'oldPasscode', 'newPasscode'])
	})
})

describe('buildPasscodeCommand after passcode retirement', () => {
	it('refuses the deleted six passcode commands', () => {
		for (const type of ['passcodeProvision', 'passcodeUnlock', 'passcodeChange', 'passcodeDisable', 'nativeRepairProvide', 'passcodeStatus']) {
			expect(buildPasscodeCommand(type, { ...BASE, passcode: '123456' })).toEqual({ ok: false, reason: 'unknown_command' })
		}
	})
	it('builds nativeIdentityCheck', () => {
		expect(buildPasscodeCommand('nativeIdentityCheck', BASE)).toEqual({
			ok: true,
			command: { type: 'nativeIdentityCheck', reqId: 1, eoa: EOA },
		})
	})
	it('refuses extras on nativeIdentityCheck', () => {
		expect(buildPasscodeCommand('nativeIdentityCheck', { ...BASE, passcode: '123456' })).toEqual({ ok: false, reason: 'extra_field' })
	})
})

describe('passcodeCapabilityDeclared after passcode retirement', () => {
	it('always false (wallet.passcode.v1 removed)', () => {
		expect(passcodeCapabilityDeclared([])).toBe(false)
		expect(passcodeCapabilityDeclared(['wallet.passcode.v1'])).toBe(false)
		expect(passcodeCapabilityDeclared(['identity.native-keys.v1', 'wallet.passcode.v1'])).toBe(false)
	})
})

describe('nextPasscodeReqId', () => {
	it('maps through shellPasscodeReqIdFor', () => {
		expect(typeof nextPasscodeReqId(1)).toBe('number')
	})
})
