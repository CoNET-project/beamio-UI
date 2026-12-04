/**
 * S25 D1 (synthetic values only): a native pre-read that is a confirmed invalid phrase (`invalid`) routes the no-key judgement to onboarding,
 * as an absent answer does. The start route keeps its walletStatus and page guards (they are tested at the gate); this file pins the route
 * functions only.
 */
import { nativeNoKeyRoute, nativeStartRoute } from './accountJudgement'

describe('S25 D1: nativeNoKeyRoute (the shell no_key sealed-copy check)', () => {
	it('invalid → onboard (the same as absent)', () => {
		expect(nativeNoKeyRoute({ kind: 'invalid' })).toBe('onboard')
		expect(nativeNoKeyRoute({ kind: 'absent' })).toBe('onboard')
	})

	it('unknown (read_error, not_ready, no reason) → retry, never onboarding', () => {
		expect(nativeNoKeyRoute({ kind: 'unknown', reason: 'read_error' })).toBe('retry')
		expect(nativeNoKeyRoute({ kind: 'unknown', reason: 'not_ready' })).toBe('retry')
		expect(nativeNoKeyRoute({ kind: 'unknown' })).toBe('retry')
	})

	it('valid → restore; locked → native_locked (unchanged)', () => {
		expect(nativeNoKeyRoute({ kind: 'valid' })).toBe('restore')
		expect(nativeNoKeyRoute({ kind: 'locked' })).toBe('native_locked')
	})
})

describe('S25 D1: nativeStartRoute with a native invalid phrase (the gate confirms the onboarding with its walletStatus three-way)', () => {
	const base = { walletState: 'not_reported' as const, hasKey: 'not_reported' as const, passcodePending: false }

	it('invalid with walletStatus no_key → onboard (confirmed_absent)', () => {
		expect(nativeStartRoute({ ...base, pre: { kind: 'invalid' }, walletStatus: 'no_key' })).toEqual({ route: 'onboard', reason: 'confirmed_absent' })
	})

	it('invalid with walletStatus not_ready → onboard (key_only only when the notReadyReason says so)', () => {
		expect(nativeStartRoute({ ...base, pre: { kind: 'invalid' }, walletStatus: 'not_ready', notReadyReason: 'key_only' })).toEqual({ route: 'onboard', reason: 'key_only' })
	})

	it('invalid with walletStatus unknown → retry (read_failed), never onboarding', () => {
		expect(nativeStartRoute({ ...base, pre: { kind: 'invalid' }, walletStatus: 'unknown' })).toEqual({ route: 'retry', reason: 'read_failed' })
	})

	it('invalid with a pending passcode → retry (passcode_not_provided), never onboarding', () => {
		expect(nativeStartRoute({ ...base, pre: { kind: 'invalid' }, walletStatus: 'not_ready', notReadyReason: 'passcode_not_provided', passcodePending: true })).toEqual({
			route: 'retry',
			reason: 'passcode_not_provided',
		})
	})

	it('invalid with the native walletState locked → native_locked', () => {
		expect(nativeStartRoute({ ...base, walletState: 'locked', pre: { kind: 'invalid' }, walletStatus: 'no_key' })).toEqual({ route: 'native_locked', reason: 'native_locked' })
	})
})
