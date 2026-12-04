/**
 * iOS cold-start onboarding (base 9e98beff; item 7, 2026-12-04).
 *
 * Read this first. Item 7 (Peter's rule, 2026-12-04: 「冷启动 本地钱包暂时读不到时,请进入onboarding」) narrows the older rule
 * Y.163 / 1428 / R62 item 2 ("an unreadable native answer is the startup wait, never a direct onboarding") for one case only:
 *   - before the Home is entered (a cold start): a pre-read unknown (read_error) with the native walletStatus `not_ready` and
 *     `notReadyReason: 'unreadable'` goes to the onboarding (route `onboard`, reason `not_ready_unreadable`). The route only calls
 *     goOnboarding: nothing is written, cleared, deleted or overwritten, and no explicit-empty signal is sent on this route.
 *   - after the Home is entered: the same input keeps the startup wait (route `retry`, the 2026-11-16 ruling), never onboarding.
 *     `startRouteAfterHome` converts it in the gate, and the confirmation branch does the same for the page-unknown and no_key paths.
 *   - every other unknown answer (no reply, timeout, not_reported, a pending passcode, key_only, unavailable) keeps the startup wait.
 *   - a valid page mnemonic still goes to the Home (PWA-first; the `pre valid` route comes first).
 *
 * `homeShownRef` (AppEntryGate.tsx) is set by enterApp and cleared at every setGateDecided(false) (lock, passcode lock, native unlock,
 * sign-out). So after an unlock or a lock the ref is false, and the start that follows runs as before: the legitimate re-run is kept.
 * The native ready event still re-runs the start unchanged (R2271 upgrade and two-wallet paths).
 *
 * Behavioural checks call the pure start route (nativeStartRoute) and the pure after-Home helper (startRouteAfterHome). Source checks
 * pin the gate wiring, which needs the whole provider tree.
 */
import { readFileSync } from 'fs'
import { join } from 'path'
import { nativeStartRoute, startRouteAfterHome } from '../services/accountJudgement'

const gate = readFileSync(join(__dirname, 'AppEntryGate.tsx'), 'utf8')
const accountJudgement = readFileSync(join(__dirname, '..', 'services', 'accountJudgement.ts'), 'utf8')

const unreadableCold = { pre: { kind: 'unknown', reason: 'read_error' }, walletState: 'unknown' as const, hasKey: 'unknown' as const, walletStatus: 'not_ready', notReadyReason: 'unreadable' }

describe('item 7: a cold start with an explicit native not_ready unreadable answer goes to onboarding', () => {
	it('pre-read unknown (read_error) and walletStatus not_ready unreadable: onboard, reason not_ready_unreadable', () => {
		expect(nativeStartRoute(unreadableCold)).toEqual({ route: 'onboard', reason: 'not_ready_unreadable' })
	})
	it('the same answer with a known key marker (hasKey true) still onboards, with the same unreadable reason', () => {
		const out = nativeStartRoute({ ...unreadableCold, hasKey: true })
		expect(out).toEqual({ route: 'onboard', reason: 'not_ready_unreadable' })
	})
	it('pre-read unknown with walletStatus not_ready and notReadyReason passcode_not_provided: retry, never onboard', () => {
		expect(nativeStartRoute({ ...unreadableCold, notReadyReason: 'passcode_not_provided' }).route).toBe('retry')
	})
	it('pre-read unknown with walletStatus not_ready and a pending passcode answer (passcodePending): retry, never onboard', () => {
		expect(nativeStartRoute({ ...unreadableCold, passcodePending: true }).route).toBe('retry')
	})
	it('pre-read unknown with walletStatus not_ready and notReadyReason key_only: retry (not the unreadable class)', () => {
		expect(nativeStartRoute({ ...unreadableCold, notReadyReason: 'key_only' }).route).toBe('retry')
	})
	it('a valid page mnemonic goes to the Home whatever the native status says (PWA-first)', () => {
		expect(nativeStartRoute({ ...unreadableCold, pre: { kind: 'valid' } })).toEqual({ route: 'restore', reason: 'pre_valid' })
	})
	it('a native lock is the passcode page, not onboarding', () => {
		expect(nativeStartRoute({ ...unreadableCold, pre: { kind: 'locked' } }).route).toBe('native_locked')
	})
	it('a ciphertext record is the unlock page, not onboarding', () => {
		expect(nativeStartRoute({ ...unreadableCold, pre: { kind: 'cipher' } }).route).toBe('native_locked')
	})
	it('an old shell without the pre-read command keeps the legacy judgement (item 7 does not touch it)', () => {
		expect(nativeStartRoute({ ...unreadableCold, pre: { kind: 'unknown', reason: 'unsupported' } })).toEqual({ route: 'legacy', reason: 'pre_read_unsupported' })
	})
	it('a confirmed absent pre-read with walletStatus not_ready keeps its existing onboarding reason (no change)', () => {
		expect(nativeStartRoute({ pre: { kind: 'absent' }, walletState: 'absent', hasKey: false, walletStatus: 'not_ready', notReadyReason: 'unreadable' })).toEqual({ route: 'onboard', reason: 'confirmed_absent' })
	})
})

describe('an unknown native answer keeps the startup wait (2026-11-16 ruling, unchanged by item 7)', () => {
	it('unknown pre-read and unknown wallet state: retry (the startup wait), never onboard', () => {
		expect(nativeStartRoute({ pre: { kind: 'unknown', reason: 'x' }, walletState: 'unknown', hasKey: 'unknown', walletStatus: 'unknown' }).route).toBe('retry')
	})
	it('unknown pre-read with a key marker (hasKey true) and an unknown walletStatus: retry with reason key_marker', () => {
		expect(nativeStartRoute({ pre: { kind: 'unknown', reason: 'read_error' }, walletState: 'unknown', hasKey: true, walletStatus: 'unknown' })).toEqual({ route: 'retry', reason: 'key_marker' })
	})
	it('unknown pre-read with a no_key status and an unknown wallet state: still retry, never onboard', () => {
		expect(nativeStartRoute({ pre: { kind: 'absent' }, walletState: 'unknown', hasKey: false, walletStatus: 'no_key' }).route).toBe('retry')
	})
	it('unknown pre-read with a timeout walletStatus: retry, never onboard', () => {
		expect(nativeStartRoute({ pre: { kind: 'unknown', reason: 'read_timeout' }, walletState: 'unknown', hasKey: 'unknown', walletStatus: 'timeout', notReadyReason: null }).route).toBe('retry')
	})
	it('positive control: a confirmed absent record with no_key onboards', () => {
		expect(nativeStartRoute({ pre: { kind: 'absent' }, walletState: 'absent', hasKey: false, walletStatus: 'no_key' }).route).toBe('onboard')
	})
})

describe('item 7: after the Home is entered the same input keeps the startup wait (startRouteAfterHome)', () => {
	const onboard = nativeStartRoute(unreadableCold)
	it('before the Home: the unreadable onboard is unchanged', () => {
		expect(startRouteAfterHome(onboard, false)).toEqual({ route: 'onboard', reason: 'not_ready_unreadable' })
	})
	it('after the Home: the same input is retry, never onboard', () => {
		expect(startRouteAfterHome(onboard, true).route).toBe('retry')
		expect(startRouteAfterHome(onboard, true).reason).toBe('not_ready_unreadable')
	})
	it('after the Home: the other onboard (confirmed absent) is unchanged, as in 9e98beff', () => {
		const absent = nativeStartRoute({ pre: { kind: 'absent' }, walletState: 'absent', hasKey: false, walletStatus: 'no_key' })
		expect(startRouteAfterHome(absent, true)).toEqual({ route: 'onboard', reason: 'confirmed_absent' })
	})
	it('after the Home: a valid mnemonic is still the restore, and an unknown is still the retry', () => {
		expect(startRouteAfterHome(nativeStartRoute({ ...unreadableCold, pre: { kind: 'valid' } }), true).route).toBe('restore')
		expect(startRouteAfterHome(nativeStartRoute({ pre: { kind: 'unknown', reason: 'x' }, walletState: 'unknown', hasKey: 'unknown', walletStatus: 'unknown' }), true).route).toBe('retry')
	})
})

describe('item 7: the wiring in AppEntryGate and accountJudgement (static)', () => {
	it('the new route line never writes, clears or deletes a record (it only returns a route)', () => {
		const at = accountJudgement.indexOf("reason: 'not_ready_unreadable' }")
		expect(at).toBeGreaterThan(0)
		const line = accountJudgement.slice(accountJudgement.lastIndexOf('\n', at) + 1, accountJudgement.indexOf('\n', at))
		expect(line).not.toMatch(/write|clear|delete|remove|persist|overwrite/i)
	})
	it('the start route passes its outcome through startRouteAfterHome with homeShownRef', () => {
		expect(gate).toContain('const outcome = startRouteAfterHome(nativeStartRoute({')
		expect(gate).toContain('}), homeShownRef.current)')
	})
	it('the retry branch still starts the startup wait and never calls the onboarding directly', () => {
		const at = gate.indexOf("if (outcome.route === 'retry') {")
		expect(at).toBeGreaterThan(0)
		const branch = gate.slice(at, at + 400)
		expect(branch).toContain('startupWait(')
		expect(branch).not.toContain('goOnboarding(')
	})
	it('the start route skips only the confirming read for not_ready_unreadable and sends no explicit-empty signal on it', () => {
		expect(gate).toContain("outcome.reason !== 'not_ready_unreadable' && (await confirmNoMnemonicOnNative(reqId)) === 'handled'")
		expect(gate).toContain("skipExplicitEmptySignal: outcome.reason === 'not_ready_unreadable',")
		const skip = gate.indexOf('if (opts?.skipExplicitEmptySignal === true) return')
		expect(skip).toBeGreaterThan(0)
		expect(skip).toBeLessThan(gate.indexOf('sendPwaEmptySignalIfExplicitEmpty({'))
	})
	it('the confirming read, for an unknown read_error, proceeds only on walletStatus not_ready + unreadable and after the owner check', () => {
		const at = gate.indexOf('const unreadableWs = await queryNativeWalletStatus()')
		expect(at).toBeGreaterThan(0)
		const block = gate.slice(at, at + 900)
		const owner = block.indexOf('if (!isOwner(read.ticket))')
		const proceed = block.indexOf("return 'proceed'")
		expect(owner).toBeGreaterThan(-1)
		expect(proceed).toBeGreaterThan(owner)
		expect(block).toContain("unreadableWs.status === 'not_ready' && unreadableWs.notReadyReason === 'unreadable'")
	})
	it('after the Home the confirming unreadable branch starts the startup wait and returns handled before its proceed', () => {
		const at = gate.indexOf('if (homeShownRef.current) {\n\t\t\t\t\t\t// Item 7: after Home the same input keeps the startup wait')
		expect(at).toBeGreaterThan(0)
		const block = gate.slice(at, at + 500)
		expect(block).toContain("startupWait('onboarding confirmation: unreadable after Home: retry, no onboarding', 'record_unreadable')")
		expect(block.indexOf("return 'handled'")).toBeLessThan(block.indexOf('}\n'))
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
		const at = gate.indexOf('const onNativeWalletReady = () => { void initRef.current?.() }')
		expect(at).toBeGreaterThan(0)
	})
	it('a wait keeps its splash and retry offer (no Home guard inside startupWait; the after-Home rule is the retry conversion)', () => {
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
