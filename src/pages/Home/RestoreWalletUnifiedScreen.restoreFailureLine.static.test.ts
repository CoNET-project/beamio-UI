/**
 * Source-level checks for the restore screen's failure line (P3, decided J16／J20; P4 = (a)).
 * The browser shows the system text (restoreFailureLine); the shell shows the system text with the fixed line and no hint (restoreShellFailureLine, J54).
 * The behaviour of each branch is in services/restoreFailureText.test.ts; the render behaviour is in RestoreWalletUnifiedScreen.render.test.tsx.
 */
import { readFileSync } from 'fs'
import { join } from 'path'

const SRC = readFileSync(join(__dirname, 'RestoreWalletUnifiedScreen.tsx'), 'utf8')

describe('restore screen: failure line (browser: system text, shell: fixed line)', () => {
	it('both submit catches choose the line by the shell, and only the browser calls restoreFailureLine', () => {
		const gated = SRC.match(
			/shell \? restoreShellFailureLine\(ex, tu\) : restoreFailureLine\(ex, \{ localWrite: reachedRestore \}, tu\)/g,
		)
		expect(gated?.length).toBe(2)
	})

	it('the local-write flag starts false in each submit and turns true only right before onRestore', () => {
		expect(SRC.match(/let reachedRestore = false/g)?.length).toBe(2)
		expect(SRC.match(/reachedRestore = true\n\s*await onRestore\(/g)?.length).toBe(2)
	})

	it('no window.alert on the restore screen', () => {
		expect(SRC).not.toContain('window.alert')
	})
})
