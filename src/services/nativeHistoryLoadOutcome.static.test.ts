/**
 * @jest-environment node
 */
/** Source pins: where the load outcome is produced and passed on. */
import * as fs from 'fs'
import * as path from 'path'

const transport = fs.readFileSync(path.join(__dirname, 'nativeConetChatTransport.ts'), 'utf8')
const bridge = fs.readFileSync(path.join(__dirname, 'chatWorkerBridge.ts'), 'utf8')

describe('the history load outcome', () => {
	it('the native client reports complete after an answered load and incomplete after a failed one', () => {
		expect(transport).toContain("this.syncFailedRetries = 0\n			this.noteOutcome(options, 'complete')")
		expect(transport).toContain("} catch (ex) {\n			this.noteOutcome(options, 'incomplete')")
		expect(transport).toContain("this.noteOutcome(options, entries ? 'complete' : 'incomplete')")
		expect(transport).toContain("if (!options?.peer) this.outcome.note(outcome)")
	})
	it('the bridge passes on the active client\'s outcome only', () => {
		expect(bridge).toContain('if (activeClient !== client) return\n		for (const cb of historyLoadOutcomeListeners) cb()')
		expect(bridge).toContain("if (!activeClient) return 'unknown'")
	})
})
