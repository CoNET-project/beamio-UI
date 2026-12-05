/**
 * @jest-environment node
 */
/** Source pins: where the load outcome is produced and passed on. */
import * as fs from 'fs'
import * as path from 'path'
import { createLoadOutcomeTracker, loadOutcomeOfClient } from './historyLoadOutcome'

const transport = fs.readFileSync(path.join(__dirname, 'nativeConetChatTransport.ts'), 'utf8')
const bridge = fs.readFileSync(path.join(__dirname, 'chatWorkerBridge.ts'), 'utf8')

describe('the history load outcome', () => {
	it('the native client reports complete after an answered load and incomplete after a failed one', () => {
		expect(transport).toContain("this.noteOutcome(options, answer.entries.length < answer.rows ? 'incomplete' : 'complete')") // J71-1: the answered list is the completion
		expect(transport).toContain("} catch (ex) {\n			this.nativeLoadPending = false\n			this.noteOutcome(options, 'incomplete')")
		expect(transport).toContain("this.noteOutcome(options, trusted && !unreadableRows ? 'complete' : 'incomplete')")
		expect(transport).toContain("if (!options?.peer) this.outcome.note(this.readyState === 'failed' ? 'incomplete' : outcome)")
	})
	it('the bridge passes on the active client\'s outcome only', () => {
		expect(bridge).toContain('if (activeClient !== client) return\n		for (const cb of historyLoadOutcomeListeners) cb()')
		expect(bridge).toContain('export const historyLoadOutcome = (): HistoryLoadOutcome => loadOutcomeOfClient(activeClient)')
	})
})

describe('the outcome of a client', () => {
	it('is unknown without a client, what the client reports, and complete for a client that reports nothing', () => {
		expect(loadOutcomeOfClient(null)).toBe('unknown')
		const tracker = createLoadOutcomeTracker()
		const client = { history: tracker }
		expect(loadOutcomeOfClient(client)).toBe('unknown')
		tracker.note('incomplete')
		expect(loadOutcomeOfClient(client)).toBe('incomplete')
		tracker.note('complete')
		expect(loadOutcomeOfClient(client)).toBe('complete')
		expect(loadOutcomeOfClient({ history: {} })).toBe('complete')
	})
})
