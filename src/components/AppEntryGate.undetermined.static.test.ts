/**
 * Browser read failures enter the existing onboarding UI while preserving the actual read reason.
 * Native shell lock, passcode-pending and update-protection paths stay independent.
 */
import fs from 'fs'
import path from 'path'

const src = fs.readFileSync(path.join(__dirname, 'AppEntryGate.tsx'), 'utf8')

describe('AppEntryGate: browser read failures enter onboarding; shell protections stay independent', () => {
	it('browser failures preserve the reason and route to onboarding without inventing an empty read', () => {
		const router = src.slice(src.indexOf('const handleStorageUnavailable'), src.indexOf('// Shell'))
		expect(router).toContain('SHELL_SCREEN_REASONS.has(reason)')
		expect(router).toContain('showStorageUnavailable(reason)')
		expect(router).toContain('if (!nativeShell)')
		expect(router).toContain('goOnboarding(false)')
		expect(router).toContain('browser startup read unavailable (${reason})')
	})
	it('the judged undetermined shell branch remains a wait; browser reasons use the onboarding route', () => {
		expect(src).toContain("if (judged.account === 'undetermined') {")
		expect(src).toContain("if (isShellContext()) startupWait('account judgement undetermined (shell): the start state, retry', 'read_failed')")
		expect(src).toContain("else handleStorageUnavailable('undetermined')")
	})
})
