/**
 * Source-level checks for the restore handler that LoadingPage passes to RestoreWalletUnifiedScreen.onRestore.
 * The handler is large and needs the whole onboarding tree to mount, so the rules are pinned on its source block.
 */
import { readFileSync } from 'fs'
import { join } from 'path'

const source = readFileSync(join(__dirname, 'LoadingPage.tsx'), 'utf8')
const START_MARK = 'onRestore={async ({ temp, beamioTag, handoffOperation }) => {'
const END_MARK = "setSettingsOpen('OnboardingWelcomeScreen')"
const start = source.indexOf(START_MARK)
const end = start < 0 ? -1 : source.indexOf(END_MARK, start)
const block = start < 0 || end < 0 ? '' : source.slice(start, end)

describe('LoadingPage restore handler (recovery code / password submit)', () => {
	it('locates the restore handler block', () => {
		expect(start).toBeGreaterThan(-1)
		expect(end).toBeGreaterThan(start)
	})

	it('has no window.alert in the restore block: a failure goes back to the form line', () => {
		expect(block).not.toContain('window.alert')
	})

	it('rethrows an init failure so the form shows it, instead of returning silently', () => {
		expect(block).toContain('throw ex')
	})

	it('throws (not a silent return) when the restored result has no plaintext mnemonic', () => {
		expect(block).toContain("throw new Error('restore_missing_mnemonic')")
	})

	it('the requireWalletRecover entry into Home is latched once per LoadingPage mount', () => {
		expect(block).toContain('restoreHomeEnteredRef')
		expect(source).toContain('const restoreHomeEnteredRef = useRef(false)')
	})
})
