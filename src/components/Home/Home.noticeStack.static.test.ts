/**
 * 0.53.102 (H39-P1): the home notices sit in a stack that starts below the fixed wallet capsule (the capsule's top is
 * max(1rem, safe-area) and the stack is pushed to the same clearance as the scroll area's top spacer), and the stack takes no height when empty.
 */
import fs from 'fs'
import path from 'path'

const src = fs.readFileSync(path.join(__dirname, 'Home.tsx'), 'utf8')

describe('Home notice stack', () => {
	it('wraps both notices in one stack with the capsule clearance and empty:hidden', () => {
		const attr = src.indexOf('data-home-notice-stack')
		expect(attr).toBeGreaterThan(-1)
		const start = src.lastIndexOf('<div', attr)
		const block = src.slice(start, src.indexOf('</div>', attr))
		expect(block).toContain('empty:hidden')
		expect(block).toContain('calc(max(1rem, env(safe-area-inset-top, 0px)) + 5rem)')
		expect(block).toContain('<HomeBridgeHandoffNotice />')
		expect(block).toContain('<ShellSyncNotice />')
	})

	it('keeps the fixed capsule layer where it was (top clearance unchanged, z-30)', () => {
		expect(src).toContain("top: 'max(1rem, env(safe-area-inset-top, 0px))'")
		expect(src).toContain('pointer-events-none fixed inset-x-0 z-30 px-3 sm:px-5')
	})
})
