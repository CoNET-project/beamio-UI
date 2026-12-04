/**
 * Source-level checks for the restore handler that LoadingPage passes to RestoreWalletUnifiedScreen.onRestore.
 * The handler needs the whole onboarding tree to mount, so its rules are pinned on its source block; the behavioural cases live in
 * LoadingPage.restoreOwnership.render.test.tsx.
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

	it('hands the form a fixed failure name only: the original error text (URL, stack) is never thrown on', () => {
		expect(block).toContain("throw new Error('restore_init_failed')")
		expect(block).not.toMatch(/throw ex\b/)
		expect(block).not.toMatch(/ex\.message/)
	})

	it('throws (not a silent return) when the restored result has no plaintext mnemonic', () => {
		expect(block).toContain("throw new Error('restore_missing_mnemonic')")
	})

	it('writes no UI state for a callback that is not owned: the state writes sit inside the owned guard', () => {
		const gate = block.indexOf('if (owned()) {')
		const firstWrite = block.indexOf("setHandoffOrigin('import')")
		expect(gate).toBeGreaterThan(-1)
		expect(firstWrite).toBeGreaterThan(gate)
		expect(block.indexOf('homeHandoffOperationRef.current = handoffOperation')).toBeGreaterThan(gate)
	})

	it('a failure from a callback that is not owned is swallowed: each catch returns before it throws to the form', () => {
		const catches = block.split('} catch (ex) {').slice(1)
		expect(catches.length).toBe(2)
		for (const c of catches) {
			expect(c.indexOf('if (!owned()) return')).toBeGreaterThan(-1)
			expect(c.indexOf('if (!owned()) return')).toBeLessThan(c.indexOf("throw new Error('restore_init_failed')"))
		}
	})

	it('the local save runs for every callback: init is not behind the superseded guard', () => {
		expect(block.match(/await runRestoreWrite\(temp, \(\) => init\(temp, \{/g)?.length).toBe(2)
		const firstInit = block.indexOf('await runRestoreWrite(temp, () => init(temp, {')
		expect(block.slice(firstInit - 60, firstInit)).not.toContain('owned()) return')
	})

	it('Home is reached only after this operation was staged: the staged check comes before each home() call', () => {
		expect(block.match(/if \(!stagedForThisOperation\(\)\) return/g)?.length).toBe(3)
		expect(block.indexOf('if (!stagedForThisOperation()) return')).toBeLessThan(block.indexOf('home()'))
	})

	it('the requireWalletRecover entry into Home is latched once per LoadingPage mount', () => {
		expect(block).toContain('restoreHomeEnteredRef')
		expect(source).toContain('const restoreHomeEnteredRef = useRef(false)')
	})
})
