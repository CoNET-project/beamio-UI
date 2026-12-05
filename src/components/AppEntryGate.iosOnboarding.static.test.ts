/**
 * iOS cold-start onboarding (base 9e98beff; item 7, 2026-12-04, second version).
 *
 * Item 7 (Peter's rule, 2026-12-04: 「冷启动 本地钱包暂时读不到时,请进入onboarding」) narrows the older rule
 * Y.163 / 1428 / R62 item 2 ("an unreadable native answer is the startup wait, never a direct onboarding") for one case only:
 *   - before the Home is entered (a cold start): the pre-read is unknown and the native walletStatus is `not_ready` with
 *     `notReadyReason: 'unreadable'`. The gate answers it in its unknown pre-read branch, before the startup wait, through the pure rule
 *     unreadablePreStartRoute ('onboard'). The onboarding is a route only (goOnboarding): nothing is written, cleared, deleted or overwritten,
 *     and no explicit-empty signal is sent (skipExplicitEmptySignal).
 *   - after the Home is entered (homeShownRef): the same input keeps the startup wait (the 2026-11-16 ruling).
 *   - a pending passcode answer, any other walletStatus or notReadyReason, an unsupported pre-read, and every other pre-read keep their routes.
 *   - a valid page mnemonic still goes to the Home (PWA-first). A session that read a valid mnemonic, or a page mnemonic for another EOA, is held.
 *   - the confirmation read for an unknown read_error returns 'proceed_unreadable' on the same rule; openOnboardingConfirmed then opens the
 *     onboarding without the explicit-empty signal.
 *
 * `homeShownRef` (AppEntryGate.tsx) is set by enterApp and cleared at every setGateDecided(false) (lock, passcode lock, native unlock,
 * sign-out). So after an unlock or a lock the ref is false, and the start that follows runs as before: the legitimate re-run is kept.
 * The native ready event still re-runs the start unchanged (R2271 upgrade and two-wallet paths).
 *
 * Behaviour is checked through the pure rules (nativeStartRoute and unreadablePreStartRoute). AppEntryGate needs the whole provider tree, so the
 * gateway flow is pinned by source checks: the gate's call sits in the unknown pre-read branch, before its startup wait, and the call's result
 * drives the onboarding; the confirmation's skip is wired in openOnboardingConfirmed.
 */
import { readFileSync } from 'fs'
import { join } from 'path'
import { nativeStartRoute, unreadablePreStartRoute } from '../services/accountJudgement'

const gate = readFileSync(join(__dirname, 'AppEntryGate.tsx'), 'utf8')
const accountJudgement = readFileSync(join(__dirname, '..', 'services', 'accountJudgement.ts'), 'utf8')

const unknownUnreadable = {
	pre: { kind: 'unknown', reason: 'read_error' },
	walletStatus: 'not_ready',
	notReadyReason: 'unreadable',
	passcodePending: false,
	homeShown: false,
}

describe('item 7: the pure rule (unreadablePreStartRoute) answers onboard only before the Home, for the unreadable class', () => {
	it('pre-read unknown (read_error) and walletStatus not_ready unreadable, Home not shown: onboard', () => {
		expect(unreadablePreStartRoute(unknownUnreadable)).toBe('onboard')
	})
	it('pre-read unknown (not_ready) and walletStatus not_ready unreadable, Home not shown: onboard', () => {
		expect(unreadablePreStartRoute({ ...unknownUnreadable, pre: { kind: 'unknown', reason: 'not_ready' } })).toBe('onboard')
	})
	it('the same input with the Home shown: wait (the 2026-11-16 ruling), for both pre-read reasons', () => {
		expect(unreadablePreStartRoute({ ...unknownUnreadable, homeShown: true })).toBe('wait')
		expect(unreadablePreStartRoute({ ...unknownUnreadable, pre: { kind: 'unknown', reason: 'not_ready' }, homeShown: true })).toBe('wait')
	})
	it('walletStatus unknown or timeout: wait', () => {
		expect(unreadablePreStartRoute({ ...unknownUnreadable, walletStatus: 'unknown', notReadyReason: null })).toBe('wait')
		expect(unreadablePreStartRoute({ ...unknownUnreadable, walletStatus: 'timeout', notReadyReason: null })).toBe('wait')
	})
	it('walletStatus not_ready with notReadyReason passcode_not_provided, or key_only: wait (not the unreadable class)', () => {
		expect(unreadablePreStartRoute({ ...unknownUnreadable, notReadyReason: 'passcode_not_provided' })).toBe('wait')
		expect(unreadablePreStartRoute({ ...unknownUnreadable, notReadyReason: 'key_only' })).toBe('wait')
	})
	it('a pending passcode answer (passcodePending) holds it: wait, even with the unreadable reason', () => {
		expect(unreadablePreStartRoute({ ...unknownUnreadable, passcodePending: true })).toBe('wait')
	})
	it('an unsupported pre-read keeps the legacy route: wait, whatever walletStatus says', () => {
		expect(unreadablePreStartRoute({ ...unknownUnreadable, pre: { kind: 'unknown', reason: 'unsupported' } })).toBe('wait')
	})
	it('a valid, locked, cipher or absent pre-read is not decided here: wait', () => {
		for (const kind of ['valid', 'locked', 'cipher', 'absent']) {
			expect(unreadablePreStartRoute({ ...unknownUnreadable, pre: { kind } })).toBe('wait')
		}
	})
	it('no notReadyReason (null): wait', () => {
		expect(unreadablePreStartRoute({ ...unknownUnreadable, notReadyReason: null })).toBe('wait')
	})
})

describe('item 7: the start route (nativeStartRoute) no longer takes the unreadable answer; the gate answers it before its wait', () => {
	it('pre-read unknown with walletStatus not_ready unreadable: retry (pre_unknown), never onboard from the route', () => {
		expect(nativeStartRoute({ pre: { kind: 'unknown', reason: 'read_error' }, walletState: 'unknown', hasKey: 'unknown', walletStatus: 'not_ready', notReadyReason: 'unreadable' })).toEqual({ route: 'retry', reason: 'pre_unknown' })
	})
	it('the same with a key marker (hasKey true): retry with reason key_marker', () => {
		expect(nativeStartRoute({ pre: { kind: 'unknown', reason: 'read_error' }, walletState: 'unknown', hasKey: true, walletStatus: 'not_ready', notReadyReason: 'unreadable' })).toEqual({ route: 'retry', reason: 'key_marker' })
	})
	it('a valid page mnemonic goes to the Home whatever the native status says (PWA-first)', () => {
		expect(nativeStartRoute({ pre: { kind: 'valid' }, walletState: 'unknown', hasKey: 'unknown', walletStatus: 'not_ready', notReadyReason: 'unreadable' })).toEqual({ route: 'restore', reason: 'pre_valid' })
	})
	it('a native lock or a ciphertext record is the unlock page, not onboarding', () => {
		expect(nativeStartRoute({ pre: { kind: 'locked' }, walletState: 'unknown', hasKey: 'unknown', walletStatus: 'not_ready', notReadyReason: 'unreadable' }).route).toBe('native_locked')
		expect(nativeStartRoute({ pre: { kind: 'cipher' }, walletState: 'unknown', hasKey: 'unknown', walletStatus: 'not_ready', notReadyReason: 'unreadable' }).route).toBe('native_locked')
	})
	it('an old shell without the pre-read command keeps the legacy judgement', () => {
		expect(nativeStartRoute({ pre: { kind: 'unknown', reason: 'unsupported' }, walletState: 'unknown', hasKey: 'unknown', walletStatus: 'not_ready', notReadyReason: 'unreadable' })).toEqual({ route: 'legacy', reason: 'pre_read_unsupported' })
	})
	it('a confirmed absent pre-read with walletStatus not_ready keeps its existing onboarding reason (no change)', () => {
		expect(nativeStartRoute({ pre: { kind: 'absent' }, walletState: 'absent', hasKey: false, walletStatus: 'not_ready', notReadyReason: 'unreadable' })).toEqual({ route: 'onboard', reason: 'confirmed_absent' })
	})
})

describe('an unknown native answer keeps the startup wait (2026-11-16 ruling, unchanged by item 7)', () => {
	it('unknown pre-read and unknown wallet state: retry (the startup wait), never onboard', () => {
		expect(nativeStartRoute({ pre: { kind: 'unknown', reason: 'x' }, walletState: 'unknown', hasKey: 'unknown', walletStatus: 'unknown' }).route).toBe('retry')
	})
	it('unknown pre-read with a no_key status and an unknown wallet state: still retry, never onboard', () => {
		expect(nativeStartRoute({ pre: { kind: 'absent' }, walletState: 'unknown', hasKey: false, walletStatus: 'no_key' }).route).toBe('retry')
	})
	it('positive control: a confirmed absent record with no_key onboards', () => {
		expect(nativeStartRoute({ pre: { kind: 'absent' }, walletState: 'absent', hasKey: false, walletStatus: 'no_key' }).route).toBe('onboard')
	})
})

describe('item 7: the wiring in AppEntryGate and accountJudgement (static, gateway flow)', () => {
	const preUnknownAt = gate.indexOf("if (pre.kind === 'unknown' && pre.reason !== 'unsupported') {")
	const callAt = gate.indexOf('const unreadableRoute = unreadablePreStartRoute({')
	const waitAt = gate.indexOf('retry, no verdict`,')
	const block = gate.slice(preUnknownAt, waitAt)

	it('the pre-unknown branch exists, and the gate call sits in it, before its startup wait and after the quick re-request', () => {
		expect(preUnknownAt).toBeGreaterThan(0)
		expect(callAt).toBeGreaterThan(preUnknownAt)
		expect(waitAt).toBeGreaterThan(callAt)
		expect(gate.indexOf('quickPrereadRetryRef.current = true')).toBeLessThan(callAt)
		expect(gate.indexOf("if (readFailureDue(pre.reason === 'read_error')) {")).toBeGreaterThan(callAt)
	})
	it('the gate reads walletStatus once per unknown round, owner-checks it, then decides; the call gets homeShownRef and passcodePending', () => {
		const read = block.indexOf('const unreadableWs = await capStatusRead(reqId, queryNativeWalletStatus, { status: \'unknown\' })')
		const owner = block.indexOf('if (!isOwner(read.ticket)) {')
		expect(read).toBeGreaterThan(-1)
		expect(owner).toBeGreaterThan(read)
		expect(block.indexOf('unreadablePreStartRoute({')).toBeGreaterThan(owner)
		expect(block).toContain('homeShown: homeShownRef.current,')
		expect(block).toContain("passcodePending: unreadableWs.status === 'not_ready' && unreadableWs.notReadyReason === 'passcode_not_provided',")
	})
	it('the onboarding on the gate call is goOnboarding only: confirmed (no second read), no explicit-empty signal, and it returns before startupWait', () => {
		expect(block).toContain("if (unreadableRoute === 'onboard' && !unreadableHeld) {")
		const open = block.indexOf("await openOnboardingConfirmed('pre-read unknown, walletStatus unreadable', {")
		expect(open).toBeGreaterThan(-1)
		const onboardBranch = block.slice(open, block.indexOf('return', open))
		expect(onboardBranch).toContain('reqId,')
		expect(onboardBranch).toContain('alreadyConfirmed: true,')
		expect(onboardBranch).toContain('skipExplicitEmptySignal: true,')
		expect(block.indexOf('return', open)).toBeGreaterThan(open)
	})
	it('a session that read a valid mnemonic or a page mnemonic for another EOA is held: the route is not taken', () => {
		expect(block).toContain('const unreadableHeld = sessionSawValidRef.current || (pageEvidence?.kind')
		expect(block).toContain('keyIdMismatch)')
	})
	it('the confirmation read proceeds as proceed_unreadable only on walletStatus not_ready + unreadable, after the owner check; no plain proceed there', () => {
		const at = gate.indexOf('const unreadableWs = await queryNativeWalletStatus()')
		expect(at).toBeGreaterThan(0)
		const confirm = gate.slice(at, gate.indexOf('if (readFailureDue(real.kind', at))
		expect(confirm.indexOf('if (!isOwner(read.ticket))')).toBeGreaterThan(-1)
		expect(confirm.indexOf('if (!isOwner(read.ticket))')).toBeLessThan(confirm.indexOf("unreadableWs.status === 'not_ready' && unreadableWs.notReadyReason === 'unreadable'"))
		expect(confirm).toContain("return 'proceed_unreadable'")
		expect(confirm).not.toContain("return 'proceed'")
	})
	it('openOnboardingConfirmed skips the explicit-empty signal for the unreadable proceed and for skipExplicitEmptySignal, before sendPwaEmptySignalIfExplicitEmpty', () => {
		expect(gate).toContain("const verdict = opts?.alreadyConfirmed === true ? 'proceed' : await confirmNoMnemonicOnNative(reqId)")
		const skip = gate.indexOf("if (opts?.skipExplicitEmptySignal === true || verdict === 'proceed_unreadable') return")
		expect(skip).toBeGreaterThan(0)
		expect(skip).toBeLessThan(gate.indexOf('sendPwaEmptySignalIfExplicitEmpty({'))
	})
	it('the after-Home confirmation branch keeps the startup wait and returns handled before its proceed', () => {
		const at = gate.indexOf('// Item 7: after Home the same input keeps the startup wait (2026-11-16 ruling), never onboarding.')
		expect(at).toBeGreaterThan(0)
		const branch = gate.slice(at, at + 500)
		expect(branch).toContain("startupWait('onboarding confirmation: unreadable after Home: retry, no onboarding', 'record_unreadable')")
		expect(branch.indexOf("return 'handled'")).toBeLessThan(branch.indexOf('}\n'))
	})
	it('the start route is the base route again: no homeShown wrap, no unreadable skip, no route-line special case', () => {
		expect(gate).not.toContain('startRouteAfterHome')
		expect(gate).not.toContain('not_ready_unreadable')
		expect(gate).not.toContain('skipExplicitEmptySignal: outcome')
		expect(gate).toContain("if ((await confirmNoMnemonicOnNative(reqId)) === 'handled') return")
	})
	it('accountJudgement has no start-route special case for the unreadable answer, and the pure rule is free of writes', () => {
		expect(accountJudgement).not.toContain('startRouteAfterHome')
		expect(accountJudgement).not.toContain("'not_ready_unreadable'")
		const fnAt = accountJudgement.indexOf('export const unreadablePreStartRoute')
		expect(fnAt).toBeGreaterThan(0)
		const fn = accountJudgement.slice(fnAt, accountJudgement.indexOf('\n}\n', fnAt))
		expect(fn).not.toMatch(/write|clear|delete|remove|persist|overwrite/i)
	})
	it('the retry branch still starts the startup wait and never calls the onboarding directly', () => {
		const at = gate.indexOf("if (outcome.route === 'retry') {")
		expect(at).toBeGreaterThan(0)
		const branch = gate.slice(at, at + 400)
		expect(branch).toContain('startupWait(')
		expect(branch).not.toContain('goOnboarding(')
	})
	it('homeShownRef is declared, set by enterApp, and cleared at every setGateDecided(false) (the unlock re-run stays legitimate)', () => {
		expect(gate).toContain('const homeShownRef = useRef(false)')
		const enter = gate.indexOf('const enterApp')
		expect(enter).toBeGreaterThan(-1)
		expect(gate.slice(enter, enter + 900)).toContain('homeShownRef.current = true')
		let at = gate.indexOf('setGateDecided(false)')
		expect(at).toBeGreaterThan(0)
		while (at >= 0) {
			expect(gate.slice(Math.max(0, at - 80), at)).toContain('homeShownRef.current = false')
			at = gate.indexOf('setGateDecided(false)', at + 1)
		}
	})
	it('the native ready event still re-runs the start (R2271 upgrade and two-wallet paths)', () => {
		expect(gate.indexOf('const onNativeWalletReady = () => { void initRef.current?.() }')).toBeGreaterThan(0)
	})
	it('a wait keeps its splash and retry offer (no Home guard inside startupWait; the after-Home rule is the gate and retry conversion)', () => {
		const at = gate.indexOf('const startupWait = (reason: string')
		expect(at).toBeGreaterThan(0)
		expect(gate.slice(at, at + 1400)).toContain('setSplashVisible(true)')
		expect(gate.slice(at, at + 1400)).not.toContain('homeShownRef')
	})
	it('no-key onboarding does not treat a device hint as an account (identity must be declared)', () => {
		const guard = gate.slice(gate.indexOf('const enterOnboardingIfNoKeyConfirmed'), gate.indexOf('const enterOnboardingIfNoKeyConfirmed') + 700)
		expect(guard).not.toContain('readPersistedShellEoa() || identityState')
		expect(guard).toContain("if (identityState !== 'declared') return false")
	})
})
