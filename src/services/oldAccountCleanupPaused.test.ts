/**
 * @jest-environment node
 */
/**
 * While deletion is paused the page sends no old-account cleanup, in any state: not after a native recovery (whatever the shell can say about the account then), not at a start that finds a marker of an
 * earlier version, and it writes no new marker; a marker already stored is neither resumed, changed nor removed. Source check over every product file: nothing outside the cleanup modules themselves calls
 * a function that can send the command or write the marker.
 */
import { readdirSync, readFileSync, statSync } from 'fs'
import { join, relative } from 'path'

const root = join(__dirname, '..')
const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
	const p = join(dir, n)
	return statSync(p).isDirectory() ? files(p) : [p]
}).filter((p) => /\.(ts|tsx|js|jsx)$/.test(p) && !/\.test\.|__fixtures__/.test(p))
const code = (p: string) => readFileSync(p, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1')
const OWN = ['services/accountCleanupOld.ts', 'services/accountCleanupPending.ts']
const outside = files(root).filter((p) => !OWN.includes(relative(root, p)))

describe('the old-account cleanup is paused on the page', () => {
	it('no product file calls anything that sends the command or writes the pending marker', () => {
		const senders = /\b(cleanupAfterVerifiedRecovery|startCleanupAfterRecovery|runAccountCleanupOld|sendAccountCleanupOld|CLEANUP_PENDING_KEY)\b/
		expect(outside.filter((p) => senders.test(code(p))).map((p) => relative(root, p))).toEqual([])
	})
	it('the start gate reads no cleanup marker and imports nothing of the cleanup', () => {
		const gate = code(join(root, 'components/AppEntryGate.tsx'))
		expect(gate).not.toMatch(/readCleanupPending|accountCleanupPending|accountCleanupOld/)
	})
	it('no start or account decision elsewhere waits for the cleanup to finish', () => {
		expect(outside.filter((p) => /readCleanupPending|readCleanupDone|cleanupBusy/.test(code(p))).map((p) => relative(root, p))).toEqual([])
	})
})
