/**
 * S25 D1 (synthetic values only), r2 correction: a native pre-read that is a confirmed invalid phrase (`invalid`) is onboarding only on the
 * START route (nativeStartRoute, below, and the gate's acceptInvalid confirmation). The sealed-copy check (nativeNoKeyRoute, the only other
 * caller) keeps the wait it had before D1: an invalid answer there is retry, never onboarding. This file pins the route functions only.
 */
import { nativeNoKeyRoute, nativeStartRoute } from './accountJudgement'

describe('S25 D1 r2: nativeNoKeyRoute (the shell no_key sealed-copy check)', () => {
	it('invalid → retry (the sealed-copy check keeps the wait, as before D1); absent → onboard is unchanged', () => {
		expect(nativeNoKeyRoute({ kind: 'invalid' })).toBe('retry')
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

	it('invalid with walletStatus not_ready → onboard (confirmed_absent); a retired reason value from an old shell does not change the route', () => {
		expect(nativeStartRoute({ ...base, pre: { kind: 'invalid' }, walletStatus: 'not_ready', notReadyReason: 'unreadable' })).toEqual({ route: 'onboard', reason: 'confirmed_absent' })
		expect(nativeStartRoute({ ...base, pre: { kind: 'invalid' }, walletStatus: 'not_ready', notReadyReason: 'key_only' })).toEqual({ route: 'onboard', reason: 'confirmed_absent' })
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
