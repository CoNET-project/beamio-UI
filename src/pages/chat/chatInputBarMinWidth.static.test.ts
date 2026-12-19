/**
 * The chat input bar's flex container must allow shrinking below its content width, so a long
 * attachment name cannot push the send button past the screen edge. Source pins on chat.tsx.
 */
/**
 * @jest-environment node
 */
import * as fs from 'fs'
import * as path from 'path'

const chat = fs.readFileSync(path.join(__dirname, 'chat.tsx'), 'utf8')

const ANCHOR = '{/* ✅ 输入框：内部放 send 按钮 */}'

describe('chat input bar width', () => {
	it('input bar container has flex-1 and min-w-0 together', () => {
		const anchor = chat.indexOf(ANCHOR)
		expect(anchor).toBeGreaterThan(0)
		const start = chat.indexOf('className={[', anchor)
		expect(start).toBeGreaterThan(anchor)
		const end = chat.indexOf('].join(" ")', start)
		expect(end).toBeGreaterThan(start)
		const classes = chat.slice(start, end)
		const container = classes.match(/"relative flex-1[^"]*"/)
		expect(container).not.toBeNull()
		expect(container?.[0]).toContain('flex-1')
		expect(container?.[0]).toContain('min-w-0')
	})
})
