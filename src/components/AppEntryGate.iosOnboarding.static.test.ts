/**
 * iOS cold-start onboarding (base 9e98beff; item 7, 2026-12-04, second version r2).
 *
 * Item 7 (Peter's rule, 2026-12-04: 「冷启动 本地钱包暂时读不到时,请进入onboarding」) narrows the older rule
 * Y.163 / 1428 / R62 item 2 ("an unreadable native answer is the startup wait, never a direct onboarding") for one case only. The one
 * predicate isColdStartReadFailure (accountJudgement.ts) decides it, and the start route and the onboarding confirmation both call it:
 *   1. the pre-read is unknown with reason `read_error` (the stored mnemonic cannot be read);
 *   2. walletStatus is `not_ready` with `notReadyReason: 'unreadable'` AND a non-empty `reason` (the G1 class). An unreadable answer
 *      without a reason (G0 residue) keeps the startup wait (PM r2, 2026-12-04);
 *   3. no passcode answer is pending;
 *   4. no Home in this page session (homeShownRef, or the non-clearing homeSeenInSessionRef: an unlock is not a cold start);
 *   5. the page holds no usable mnemonic and no mismatch to hold (pageHoldsColdStart: a valid page mnemonic, a session that read one,
 *      a valid cipher record, a mismatch, recovery, terminal or a locked page).
 * The onboarding it opens is a route only (goOnboarding): nothing is written, cleared, deleted or overwritten, and no explicit-empty
 * signal is sent (skipExplicitEmptySignal, and the 'proceed_unreadable' verdict of the confirmation).
 *
 * Behaviour is checked through the pure rules (isColdStartReadFailure and nativeStartRoute). AppEntryGate needs the whole provider tree, so the
 * gateway flow is pinned by source checks; the mutation run (r2 receipt) shows each guard is load-bearing.
 */
import { readFileSync } from 'fs'
import { join } from 'path'
import { isColdStartReadFailure, nativeStartRoute } from '../services/accountJudgement'

const gate = readFileSync(join(__dirname, 'AppEntryGate.tsx'), 'utf8')
const accountJudgement = readFileSync(join(__dirname, '..', 'services', 'accountJudgement.ts'), 'utf8')

const cold = {
	pre: { kind: 'unknown', reason: 'read_error' },
	walletStatus: 'not_ready',
	unreadableExplicit: true,
	reasonCategory: 'record_unreadable',
	passcodePending: false,
	homeSeen: false,
	pageHold: false,
}

describe('item 7 r3: the one predicate (isColdStartReadFailure) answers true only for the explicit G1 unreadable class before Home', () => {
	it('read_error + explicit unreadable with a checked category, no Home, no page hold: onboard (true)', () => {
		expect(isColdStartReadFailure(cold)).toBe(true)
	})
	it('any checked category except mnemonic_unverified counts (no whitelist in the page)', () => {
		for (const reasonCategory of ['record_unreadable', 'snapshot_unreadable', 'unclassified', 'mnemonic_unreadable', 'mnemonic_invalid']) {
			expect(isColdStartReadFailure({ ...cold, reasonCategory })).toBe(true)
		}
	})
	it('reason mnemonic_unverified is wait (r3: it appears only under a passcode lock and hides the real cause)', () => {
		expect(isColdStartReadFailure({ ...cold, reasonCategory: 'mnemonic_unverified' })).toBe(false)
	})
	it('an unreadable answer with no checked category (null or empty): wait (G0 residue keeps the baseline startup wait)', () => {
		expect(isColdStartReadFailure({ ...cold, reasonCategory: null })).toBe(false)
		expect(isColdStartReadFailure({ ...cold, reasonCategory: '' })).toBe(false)
	})
	it('a normalised or missing notReadyReason is not an explicit unreadable: wait, even with a category (R-29 must not reach onboarding)', () => {
		expect(isColdStartReadFailure({ ...cold, unreadableExplicit: false })).toBe(false)
	})
	it('a confirmed_missing (absent) pre-read is never this path: wait', () => {
		expect(isColdStartReadFailure({ ...cold, pre: { kind: 'absent' } })).toBe(false)
	})
	it('the other pre-read kinds are not this path: valid, locked, cipher, absent, unknown with not_ready, read_timeout, unsupported', () => {
		for (const pre of [{ kind: 'valid' }, { kind: 'locked' }, { kind: 'cipher' }, { kind: 'absent' }, { kind: 'unknown', reason: 'not_ready' }, { kind: 'unknown', reason: 'read_timeout' }, { kind: 'unknown', reason: 'unsupported' }]) {
			expect(isColdStartReadFailure({ ...cold, pre })).toBe(false)
		}
	})
	it('walletStatus unknown, timeout, no_key, unlocked: wait', () => {
		for (const walletStatus of ['unknown', 'timeout', 'no_key', 'unlocked']) {
			expect(isColdStartReadFailure({ ...cold, walletStatus, unreadableExplicit: false, reasonCategory: null })).toBe(false)
		}
	})
	it('a not_ready answer that is not explicit unreadable (key_only, g1_uninitialized, passcode_not_provided): wait', () => {
		for (const notReadyReason of ['key_only', 'g1_uninitialized', 'passcode_not_provided']) {
			expect(isColdStartReadFailure({ ...cold, unreadableExplicit: false, reasonCategory: null, notReadyReason })).toBe(false)
		}
	})
	it('a pending passcode answer holds it: wait, even with the unreadable reason', () => {
		expect(isColdStartReadFailure({ ...cold, passcodePending: true })).toBe(false)
	})
	it('after Home (homeSeen, the same input): wait (the 2026-11-16 ruling)', () => {
		expect(isColdStartReadFailure({ ...cold, homeSeen: true })).toBe(false)
	})
	it('a page session that read a valid mnemonic (pageHold, also after a lock or unlock): wait', () => {
		expect(isColdStartReadFailure({ ...cold, pageHold: true })).toBe(false)
	})
	it('the rule is free of writes: no write, clear, delete, persist or overwrite in its body', () => {
		const at = accountJudgement.indexOf('export const isColdStartReadFailure')
		expect(at).toBeGreaterThan(0)
		const fn = accountJudgement.slice(at, accountJudgement.indexOf('\n}\n', at))
		expect(fn).not.toMatch(/write|clear|delete|remove|persist|overwrite/i)
	})
	it('the old per-gate rule is gone: unreadablePreStartRoute is not exported any more', () => {
		expect(accountJudgement).not.toContain('unreadablePreStartRoute')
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

describe('item 7 r2: the wiring in AppEntryGate and accountJudgement (static, gateway flow)', () => {
	const preUnknownAt = gate.indexOf("if (pre.kind === 'unknown' && pre.reason !== 'unsupported') {")
	const callAt = gate.indexOf('const coldStart = await coldStartReadFailure(reqId, read.ticket, { kind: pre.kind, reason: pre.reason }, pageEvidence)')
	const waitAt = gate.indexOf('retry, no verdict`,')
	const block = gate.slice(preUnknownAt, waitAt)
	const helperAt = gate.indexOf('const coldStartReadFailure = async')
	const helper = gate.slice(helperAt, gate.indexOf('const confirmNoMnemonicOnNative = async'))

	it('the pre-unknown branch exists, and the one shared call sits in it, after the quick re-request and before its startup wait', () => {
		expect(preUnknownAt).toBeGreaterThan(0)
		expect(callAt).toBeGreaterThan(preUnknownAt)
		expect(waitAt).toBeGreaterThan(callAt)
		expect(gate.indexOf('quickPrereadRetryRef.current = true')).toBeLessThan(callAt)
		expect(gate.indexOf("if (readFailureDue(false)) {")).toBeGreaterThan(callAt)
	})
	it('the gate imports the one predicate and no longer the old per-gate rule', () => {
		expect(gate).toContain('isColdStartReadFailure } from')
		expect(gate).not.toContain('unreadablePreStartRoute')
	})
	it('the helper reads walletStatus only for read_error with no Home and no page hold, and owner-checks the read before it decides', () => {
		const guard = helper.indexOf("if (pre.kind !== 'unknown' || pre.reason !== 'read_error' || homeSeen || pageHold) return 'wait'")
		const read = helper.indexOf("const ws = await capStatusRead(reqId, queryNativeWalletStatus, { status: 'unknown' })")
		const owner = helper.indexOf('if (!isOwner(ticket)) {')
		const decide = helper.indexOf('const verdict = isColdStartReadFailure({')
		expect(guard).toBeGreaterThan(-1)
		expect(read).toBeGreaterThan(guard)
		expect(owner).toBeGreaterThan(read)
		expect(decide).toBeGreaterThan(owner)
		expect(helper).toContain('const homeSeen = homeShownRef.current || homeSeenInSessionRef.current')
		expect(helper).toContain('homeSeen,')
		expect(helper).toContain('pageHold,')
		expect(helper).toContain('unreadableExplicit: explicit,')
		expect(helper).toContain('reasonCategory: category,')
		expect(helper).toContain('const explicit = ws.status === \'not_ready\' && ws.unreadableExplicit === true')
		expect(helper).toContain("passcodePending: ws.status === 'not_ready' && ws.notReadyReason === 'passcode_not_provided',")
	})
	// D142 B3 (T3-1, J489 W2): the keyID-mismatch hold is retired; a valid page mnemonic holds through its valid kind, so no mismatch hold remains
	it('the page hold covers the session that read a valid mnemonic, a valid cipher, recovery, terminal and a locked page; no keyID-mismatch hold (T3-1)', () => {
		const at = gate.indexOf('const pageHoldsColdStart = ')
		const fn = gate.slice(at, gate.indexOf('const coldStartReasonCategory', at))
		expect(fn).toContain('if (sessionSawValidRef.current) return true')
		expect(fn).toContain("ev.kind === 'valid' || ev.kind === 'valid_cipher' || ev.kind === 'recovery' || ev.kind === 'terminal'")
		expect(fn).toContain("if (ev.kind === 'unknown') return ev.locked === true")
		expect(fn).not.toContain('keyIdMismatch')
	})
	it('the log records only the reason category (never the value), sanitised to a short snake_case word', () => {
		const at = gate.indexOf('const coldStartReasonCategory = ')
		const line = gate.slice(at, gate.indexOf('\n', at))
		expect(line).toContain('/^[a-z0-9_]{1,64}$/')
		expect(line).toContain("'unlisted'")
	})
	it('the onboarding on the start route is goOnboarding only: confirmed (no second read), no explicit-empty signal, and it returns before startupWait', () => {
		expect(block).toContain("if (coldStart === 'onboard') {")
		const open = block.indexOf("await openOnboardingConfirmed('pre-read unknown, walletStatus unreadable', {")
		expect(open).toBeGreaterThan(-1)
		const onboardBranch = block.slice(open, block.indexOf('return', open))
		expect(onboardBranch).toContain('reqId,')
		expect(onboardBranch).toContain('alreadyConfirmed: true,')
		expect(onboardBranch).toContain('skipExplicitEmptySignal: true,')
		expect(block.indexOf('return', open)).toBeGreaterThan(open)
	})
	it('F2 (r3): the start route keeps the confirmation verdict and forwards an unreadable proceed as skipExplicitEmptySignal', () => {
		const at = gate.indexOf("const startConfirm = await confirmNoMnemonicOnNative(reqId, { acceptInvalid: true })")
		expect(at).toBeGreaterThan(0)
		const route = gate.slice(at, gate.indexOf("\n\t\t\t\treturn\n", at))
		expect(route).toContain("if (startConfirm === 'handled') return")
		expect(route).toContain("alreadyConfirmed: true,")
		expect(route).toContain("skipExplicitEmptySignal: startConfirm === 'proceed_unreadable',")
		expect(gate.slice(at, at + 60)).not.toContain("await confirmNoMnemonicOnNative(reqId)) === 'handled'")
	})
	it('F2 (r3): openOnboardingConfirmed skips the explicit-empty signal for the forwarded flag and for an unreadable verdict, before the send', () => {
		const skip = gate.indexOf("if (opts?.skipExplicitEmptySignal === true || verdict === 'proceed_unreadable') return")
		expect(skip).toBeGreaterThan(0)
		expect(skip).toBeLessThan(gate.indexOf('sendPwaEmptySignalIfExplicitEmpty({'))
	})
	it('the pre-unknown call passes the page evidence (the page-hold input) and the stale return is kept', () => {
		expect(block).toContain("if (coldStart === 'stale') return")
		expect(gate.slice(callAt, callAt + 200)).toContain('pageEvidence)')
	})
	it('the confirmation uses the same predicate on the same read_error class: proceed_unreadable only on onboard, the page is not read after Home', () => {
		const at = gate.indexOf("if (real.kind === 'unknown' && real.reason === 'read_error') {")
		expect(at).toBeGreaterThan(0)
		const confirm = gate.slice(at, gate.indexOf('if (readFailureDue(false)) return', at))
		expect(confirm).toContain('const pageEv = homeShownRef.current || homeSeenInSessionRef.current ? null : await takePageMnemonicRead()')
		expect(confirm).toContain('const cold = await coldStartReadFailure(reqId, read.ticket, { kind: real.kind, reason: real.reason }, pageEv)')
		expect(confirm).toContain("if (cold === 'stale') return 'handled'")
		expect(confirm).toContain("return 'proceed_unreadable'")
		expect(confirm).not.toContain("return 'proceed'")
		expect(confirm).not.toContain('queryNativeWalletStatus()')
	})
	it('homeSeenInSessionRef is declared, set by enterApp and by the onboarding success that enters the home, and never cleared', () => {
		expect(gate).toContain('const homeSeenInSessionRef = useRef(false)')
		const enter = gate.indexOf('const enterApp')
		expect(gate.slice(enter, enter + 900)).toContain('homeSeenInSessionRef.current = true')
		expect(gate).toContain("homeSeenInSessionRef.current = true\n\t\t\t\t\t\tsetGateDecided(true)")
		expect(gate).not.toContain('homeSeenInSessionRef.current = false')
	})
	it('no after-Home special branch remains in the confirmation: the predicate owns the Home guard', () => {
		expect(gate).not.toContain('after Home the same input keeps the startup wait')
	})
	it('openOnboardingConfirmed skips the explicit-empty signal for the unreadable proceed and for skipExplicitEmptySignal, before sendPwaEmptySignalIfExplicitEmpty', () => {
		expect(gate).toContain("const verdict = opts?.alreadyConfirmed === true ? 'proceed' : await confirmNoMnemonicOnNative(reqId)")
		const skip = gate.indexOf("if (opts?.skipExplicitEmptySignal === true || verdict === 'proceed_unreadable') return")
		expect(skip).toBeGreaterThan(0)
		expect(skip).toBeLessThan(gate.indexOf('sendPwaEmptySignalIfExplicitEmpty({'))
	})
	it('the start route is the base route again: no homeShown wrap, no unreadable skip, no route-line special case', () => {
		expect(gate).not.toContain('startRouteAfterHome')
		expect(gate).not.toContain('not_ready_unreadable')
		expect(gate).not.toContain('skipExplicitEmptySignal: outcome')
		expect(gate).toContain("if ((await confirmNoMnemonicOnNative(reqId)) === 'handled') return")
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
		expect(gate).toContain('const onNativeWalletReady = () => {\n\t\t\t// A passcode account entered in memory has no page record; the gate does not re-run over it (no passcode page again)\n\t\t\tif (prereadInMemoryPasscodeRef.current) return\n\t\t\tvoid initRef.current?.()\n\t\t}')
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

describe('D142 C5 (O1): the page-read round limit names its reason (a log change only; the route is the same unknown)', () => {
	it('the timeout branch of takePageMnemonicRead returns unknown with reason read_timeout, not the reasonless unknown', () => {
		const at = gate.indexOf('if (got === PREREAD_TIMED_OUT) {')
		expect(at).toBeGreaterThan(-1)
		const branch = gate.slice(at, gate.indexOf('// the in-flight mark is released', at))
		expect(branch).toContain("return { kind: 'unknown', reason: 'read_timeout' }")
		expect(branch).not.toContain('return UNKNOWN_PAGE_MNEMONIC')
	})
})
