/**
 * Shell passcodeStatus removed. queryNativePasscodeStatus always returns
 * not_reported and never sends a bridge command (page status = walletVault.passcodeEnabled).
 */
import { nativeStartRoute, parsePasscodeStatus } from './accountJudgement'
import { passcodeUnknownReason, queryNativePasscodeStatus } from './nativeRecovery'
import { probeNativeCapabilities, requestNativeAck } from './nativeChatRouteRegister'

jest.mock('./nativeChatRouteRegister', () => ({
	...jest.requireActual('./nativeChatRouteRegister'),
	probeNativeCapabilities: jest.fn(),
	requestNativeAck: jest.fn(),
}))
jest.mock('@/utils/cashTreesNativePwaLog', () => ({ publishNativePwaLog: jest.fn() }))

const probe = probeNativeCapabilities as jest.Mock
const ack = requestNativeAck as jest.Mock

beforeEach(() => {
	probe.mockReset()
	ack.mockReset()
})

describe('queryNativePasscodeStatus after passcode retirement', () => {
	it('always not_reported and never sends, even when hello lists wallet.passcode.v1', async () => {
		probe.mockResolvedValue({ answered: true, capabilities: ['identity.native-keys.v1', 'wallet.passcode.v1'] })
		await expect(queryNativePasscodeStatus()).resolves.toEqual({ walletState: 'not_reported', hasKey: 'not_reported' })
		expect(ack).not.toHaveBeenCalled()
		expect(probe).not.toHaveBeenCalled()
	})
	it('hello unanswered: still not_reported (no shell status command)', async () => {
		probe.mockResolvedValue({ answered: false, capabilities: [] })
		await expect(queryNativePasscodeStatus()).resolves.toEqual({ walletState: 'not_reported', hasKey: 'not_reported' })
		expect(ack).not.toHaveBeenCalled()
	})
})

describe('the nativeLocked field in the status parsers (historical helpers retained)', () => {
	it('parsePasscodeStatus: a boolean nativeLocked is accepted; any other value is unknown', () => {
		expect(parsePasscodeStatus({ set: false, locked: false, hasKey: false, walletState: 'absent', nativeLocked: false })).toBe('absent')
		expect(parsePasscodeStatus({ walletState: 'present', nativeLocked: true })).toBe('present')
		expect(parsePasscodeStatus({ walletState: 'absent', nativeLocked: 'false' })).toBe('unknown')
		expect(parsePasscodeStatus({ nativeLocked: 1 })).toBe('unknown')
		expect(parsePasscodeStatus({ set: true, nativeLocked: false })).toBe('not_reported')
		expect(parsePasscodeStatus({ walletState: 'absent', somethingElse: true })).toBe('unknown')
	})
	it('passcodeUnknownReason: a non-boolean nativeLocked is named, a boolean is not a reason', () => {
		expect(passcodeUnknownReason({ type: 'ack', ok: true, result: { walletState: 'absent', nativeLocked: false } }, true)).toBeNull()
		expect(passcodeUnknownReason({ type: 'ack', ok: true, result: { walletState: 'absent', nativeLocked: 'no' } }, true)).toBe('native_locked_not_boolean')
		expect(passcodeUnknownReason({ type: 'ack', ok: true, result: { walletState: 'absent', nativeLocked: false, extra: 1 } }, true)).toBe('extra_field:extra')
	})
})

describe('the start route over not_reported shell status (after passcode retirement)', () => {
	const NOT_DECLARED = { walletState: 'not_reported' as const, hasKey: 'not_reported' as const, walletStatus: 'no_key' }
	it('not_reported, pre-read absent, walletStatus no_key: onboarding (data kept)', () => {
		expect(nativeStartRoute({ ...NOT_DECLARED, pre: { kind: 'absent' } })).toEqual({ route: 'onboard', reason: 'confirmed_absent' })
	})
	it('not_reported, pre-read valid: restore', () => {
		expect(nativeStartRoute({ ...NOT_DECLARED, pre: { kind: 'valid' } })).toEqual({ route: 'restore', reason: 'pre_valid' })
	})
	it('not_reported, pre-read cipher or locked: the unlock page', () => {
		expect(nativeStartRoute({ ...NOT_DECLARED, pre: { kind: 'cipher' } }).route).toBe('native_locked')
		expect(nativeStartRoute({ ...NOT_DECLARED, pre: { kind: 'locked' } }).route).toBe('native_locked')
	})
	it('declared but the envelope is an error (unknown, unknown), pre-read absent: retry, never onboarding', () => {
		expect(nativeStartRoute({ pre: { kind: 'absent' }, walletState: 'unknown', hasKey: 'unknown', walletStatus: 'no_key' })).toEqual({ route: 'retry', reason: 'read_failed' })
	})
})
