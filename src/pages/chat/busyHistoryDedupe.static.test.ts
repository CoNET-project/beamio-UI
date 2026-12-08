/**
 * @jest-environment node
 */
/**
 * H1 (contract §2.3, §4): the SDK's busy history entry and the page's own record of the same call are one row. The page keys a call by its
 * sessionId first and only then by its callId, so the entry written as `phone:<sessionId||callId>:busy` merges with the page record. Source
 * pin of the key rule and of the merge, like callUpgradeTap.static.test.ts.
 */
import * as fs from 'fs'
import * as path from 'path'

const chat = fs.readFileSync(path.join(__dirname, 'chat.tsx'), 'utf8')

describe('H1 busy history entry dedupes against the page record by sessionId', () => {
	it('the call key is the sessionId when there is one, and the callId only without it', () => {
		const key = chat.indexOf('const callDedupeKey = (record: PhoneCallRecord | undefined): string => {')
		expect(key).toBeGreaterThan(0)
		const body = chat.slice(key, key + 320)
		const bySession = body.indexOf("if (sid) return `s:${sid}`")
		const byCall = body.indexOf("return cid ? `c:${cid}` : ''")
		expect(bySession).toBeGreaterThan(0)
		expect(byCall).toBeGreaterThan(bySession)
	})

	it('a message whose key was already seen is merged into the kept row and not added again', () => {
		const seen = chat.indexOf('if (seenCallKeys.has(key)) {')
		expect(seen).toBeGreaterThan(0)
		expect(chat.slice(seen, seen + 700)).toMatch(/continue\s*\}/)
	})
})
