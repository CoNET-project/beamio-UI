/**
 * @jest-environment node
 *
 * Entry coverage: every entry that opens the onboarding because no account was found goes through the one real native read
 * (confirmOnboarding / openOnboardingConfirmed) before goOnboarding. The entries that are not "no account" (the create-tag page for a key without a
 * BeamioTag, the recovery entry of an existing account) keep their own call. Source-order checks; the behaviour is in
 * AppEntryGate.startupTwoState.test.tsx (the start path and the platform rule).
 */
import { readFileSync } from 'fs'
import { join } from 'path'

const SRC = readFileSync(join(__dirname, 'AppEntryGate.tsx'), 'utf8')

describe('the entries that open the onboarding for "no account" are confirmed by one real native read', () => {
	it('the confirmation reads the pre-read again, never reuses an earlier answer, and branches walletStatus on every shell (not the user agent)', () => {
		const at = SRC.indexOf('const confirmNoMnemonicOnNative = async')
		expect(at).toBeGreaterThan(0)
		// window widened 4500 -> 5500 for item 7 (2026-12-04): the unreadable branch added ~800 chars inside this same function; the assertions are unchanged
		const body = SRC.slice(at, at + 5500)
		// the confirming read goes through the same cap as the first read (R15): a fresh task, never a stored earlier answer
expect(body).toContain('readPrereadCapped(reqId)')
		expect(SRC).toContain('return queryNativeMnemonicPreread()')
		expect(SRC).toContain('if (lateReadRef.current.startReqId !== reqId || !gateMountedRef.current) return PREREAD_NOT_SENT')
expect(SRC).toContain('const r = await capNativeRead(task)')
		expect(body).toContain('validNativeApp(')
		expect(body).toContain('queryNativeWalletStatus()')
		// iOS no longer bare-proceeds after key_only-only check; same three-way as Android
		expect(body).not.toContain("if (platform === 'ios' && !prereadUnsupported)")
		expect(body).not.toContain("if (platform !== 'ios' || prereadUnsupported)")
		expect(body).toContain("ws.status !== 'no_key'")
		expect(SRC).not.toMatch(/navigator\.userAgent/)
	})

	it('the confirmation sends no native command from a page without a bridge, and an unsupported pre-read is confirmed by walletStatus (never an endless wait, never a bare proceed)', () => {
		const at = SRC.indexOf('const confirmNoMnemonicOnNative = async')
		const body = SRC.slice(at, at + 6000)
		const guard = body.indexOf("if (!isShellContext()) return 'proceed'")
		expect(guard).toBeGreaterThan(0)
		// the browser guard comes before the native pre-read
		expect(guard).toBeLessThan(body.indexOf('readPrereadCapped(reqId)'))
		expect(body).toContain("const prereadUnsupported = real.kind === 'unknown' && real.reason === 'unsupported'")
		// S25 D1: a confirmed invalid phrase skips the wait only when the start route passed acceptInvalid; the unsupported guard is unchanged
		expect(body).toContain("const invalidAccepted = real.kind === 'invalid' && opts?.acceptInvalid === true")
		expect(body).toContain("if (real.kind !== 'absent' && !invalidAccepted && !prereadUnsupported) {")
		// S25 D1, per call site (not a substring): exactly three calls in AppEntryGate.tsx, in order: openOnboardingConfirmed, the page-unknown
		// route, and the start route. Only the start route passes acceptInvalid, and it sits inside `if (outcome.route === 'onboard')`. A flag on any
		// other call makes this red.
		const calls = [...SRC.matchAll(/confirmNoMnemonicOnNative\(([^)]*)\)/g)].map((m) => m[1].replace(/\s+/g, ' ').trim())
		expect(calls).toEqual(['reqId', 'reqId', 'reqId, { acceptInvalid: true }'])
		const flagged = SRC.indexOf('confirmNoMnemonicOnNative(reqId, { acceptInvalid: true })')
		const startRoute = SRC.lastIndexOf("if (outcome.route === 'onboard') {", flagged)
		expect(startRoute).toBeGreaterThan(0)
		expect(flagged - startRoute).toBeLessThan(400)
		// every shell (including iOS with a working pre-read) reads walletStatus after absent/unsupported
		expect(body).toContain('const ws = await queryNativeWalletStatus()')
		// Key-only and read-failure rules: not_ready (key_only included) proceeds; a pending passcode does not
		expect(body).toContain("if (ws.status === 'not_ready' && ws.notReadyReason !== 'passcode_not_provided') return 'proceed'")
		// the other unknowns (not_ready, read_timeout, read_error) keep the wait
		expect(body).toContain("real.reason === 'read_timeout' ? 'native_read_timeout' : real.reason === 'not_ready' ? 'pre_read_not_ready' : 'record_unreadable'")
	})

	it('the four entries use openOnboardingConfirmed: chat capability resolved, walletEoaAddress no_key, storage read empty with native no_key, native no_key event', () => {
		for (const where of ["'chat capability resolved'", "'walletEoaAddress no_key'", "'storage read empty with native no_key'", "'native no_key event'"]) {
			expect(SRC).toContain(`openOnboardingConfirmed(${where})`)
		}
	})

	it('the start path confirms with the same function', () => {
		// S25 D1: the start route's call carries acceptInvalid (the only flagged call; per call site in the test above). Anchored on that text,
		// not on the page-unknown route's plain call, which this check used to match after D1.
		// Merge (S25 D1 + item 7 verdict, 2026-12-05): the same call, its verdict kept in startConfirm for skipExplicitEmptySignal.
		expect(SRC).toContain("const startConfirm = await confirmNoMnemonicOnNative(reqId, { acceptInvalid: true })")
		expect(SRC).toContain("if (startConfirm === 'handled') return")
	})

	it('page purge helpers are abolished; no key-only local home in the shell or the browser (the onboarding, data kept)', () => {
		expect(SRC).not.toContain('holdUnlessKeyOnlyPurged')
		expect(SRC).not.toContain('purgeKeyOnlyPageRecord')
		expect(SRC).not.toContain('enterKeyOnlyLocalMode')
		expect(SRC).toContain('no readable recovery phrase: onboarding, stored data kept')
		expect(SRC).toContain("await openOnboardingConfirmed('start route onboard', {")
		expect(SRC).not.toContain("notifyShellEntry('browser_key_only_established')")
		expect(SRC).not.toContain("setWritePermit('browser_key_only_established'")
		expect(SRC).toContain('sendPwaEmptySignalIfExplicitEmpty')
	})

	it('openOnboardingConfirmed emits pwaEmptySignal after confirmed empty (no purge hold); catch never fakes empty', () => {
		const o = SRC.slice(SRC.indexOf('const openOnboardingConfirmed = async'), SRC.indexOf('const openOnboardingConfirmed = async') + 2200)
		expect(o).toContain('sendPwaEmptySignalIfExplicitEmpty')
		expect(o).not.toContain('holdUnlessKeyOnlyPurged')
		expect(o).not.toContain('purgeKeyOnlyPageRecord')
		expect(o).not.toContain("sendPwaEmptySignalIfExplicitEmpty({ storageStatus: 'empty' })")
		expect(o).toContain('Untrusted failure: do not emit empty')
	})

	it('every direct goOnboarding(false) call sits in a listed gate function (the forgot helper, the read-failure and unavailable entries, the confirmed entry, init)', () => {
		// Each call is attributed to its enclosing component-level function (one tab of indent). A new direct call elsewhere fails this list on purpose.
		const lines = SRC.split('\n')
		const owners: string[] = []
		lines.forEach((line, idx) => {
			if (!line.includes('goOnboarding(false)')) return
			let k = idx
			while (k >= 0 && !/^\t(?:const|function) [A-Za-z_]+/.test(lines[k])) k -= 1
			owners.push(lines[k]?.match(/^\t(?:const|function) ([A-Za-z_]+)/)?.[1] ?? '?')
		})
		expect(owners.sort()).toEqual([
			'forgotPasscodeToOnboarding',
			'handleStorageUnavailable',
			'init',
			'init',
			'init',
			'openOnboardingAfterReadFailure',
			'openOnboardingConfirmed',
		])
		expect(SRC).toMatch(/const openOnboardingAfterReadFailure = [\s\S]{0,800}setWritePermit\(null[\s\S]{0,500}goOnboarding\(false\)/)
	})
})
