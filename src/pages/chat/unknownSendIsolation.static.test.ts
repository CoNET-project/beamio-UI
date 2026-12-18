/**
 * The unknown-send outcome belongs to one attempt. A component-wide flag would let a send in flight
 * read the outcome of another send: an unknown send could then look like a clear failure and be posted again.
 */
import fs from 'fs'
import path from 'path'

const chat = fs.readFileSync(path.join(__dirname, 'chat.tsx'), 'utf8')

describe('unknown send outcome is kept per attempt (chat.tsx wiring)', () => {
	it('no component-wide flag carries the unknown outcome between attempts', () => {
		expect(chat).not.toMatch(/lastSendUnknownRef/)
	})

	it('an attempt reads and removes its own outcome by its own send context', () => {
		expect(chat).toMatch(/unknownSendAttempts\.current\.delete\(armorCtx\)/)
	})
})
