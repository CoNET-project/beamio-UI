/**
 * @jest-environment node
 */
/**
 * Q-4 (browser): the chat list reflects the status of the full read in the browser too (the loading line and the error line are
 * shown, not only the shell's). Integration of the list status with the corpus read scheduler. The plain status rule (the browser
 * shows the status it is given) is pinned in historyListStatus.test.ts. SYNTHETIC values only.
 */
import type { HistoryEntry } from '@conet.project/chat-sdk'
import { createCorpusReadScheduler } from './historyCorpusRead'
import { getHistoryListStatus, resetHistoryListStatusForTest, setHistoryListStatus } from './historyListStatus'
import type { HistoryLoadOutcome } from './historyLoadOutcome'

let mockShell = false
jest.mock('./shellContext', () => ({ isShellContext: () => mockShell }))

const ACCOUNT = '0x1111111111111111111111111111111111111111'
const flush = () => new Promise<void>((r) => setTimeout(r, 0))

beforeEach(() => {
	mockShell = false
	resetHistoryListStatusForTest()
})

describe('browser: the scheduler drives the list status through the list', () => {
	it('loading while the load is pending; error when it fails; a complete load and an empty read settle the list', async () => {
		let outcome: HistoryLoadOutcome = 'unknown'
		const reads: Array<(v: HistoryEntry[]) => void> = []
		const sched = createCorpusReadScheduler({
			read: () => new Promise<HistoryEntry[]>((resolve) => void reads.push(resolve)),
			apply: () => undefined,
			loadOutcome: () => outcome,
			boundAccount: () => ACCOUNT,
			onStatus: setHistoryListStatus,
			schedule: () => undefined,
		})
		sched.sync({ account: ACCOUNT, keyReady: true, epoch: 1 })
		reads[0]([])
		await flush()
		expect(getHistoryListStatus()).toBe('loading')
		outcome = 'incomplete'
		sched.loadOutcomeChanged()
		await flush()
		expect(getHistoryListStatus()).toBe('error')
		outcome = 'complete'
		sched.loadOutcomeChanged()
		await flush()
		expect(reads).toHaveLength(2)
		reads[1]([])
		await flush()
		expect(getHistoryListStatus()).toBe('settled')
	})
})
