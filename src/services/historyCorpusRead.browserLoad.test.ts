/**
 * Q-4 (browser): the chat list must not settle while the client's full history load has not answered ('unknown').
 * An empty read that answers before the load is whole is not "no history". A read waiting for the load's outcome is not
 * counted and sets no timer; only real failures count toward the three attempts. Observable behaviour only: the statuses the
 * list is given, what is applied, the reads made and the retries scheduled. SYNTHETIC values only.
 */
import { createCorpusReadScheduler, type CorpusReadStatus } from './historyCorpusRead'
import type { HistoryEntry } from '@conet.project/chat-sdk'
import type { HistoryLoadOutcome } from './historyLoadOutcome'

const ACCOUNT = '0x1111111111111111111111111111111111111111'
const PEER = '0x3333333333333333333333333333333333333333'
const entry = (n: number): HistoryEntry => ({
	seq: n,
	ts: 1762000000000 + n,
	peer: PEER,
	dir: 'in',
	sendId: undefined,
	body: `{"text":"synthetic-${n}"}`,
})
const flush = () => new Promise<void>((r) => setTimeout(r, 0))

/**
 * A browser page: no backoff, the load outcome is set by the test, every read is resolved (or rejected) by hand. `mergeResult: false`
 * makes the page report that the entries were not merged in full.
 */
function browserPage(opts: { mergeResult?: boolean } = {}) {
	let outcome: HistoryLoadOutcome = 'unknown'
	const reads: Array<{ resolve: (v: HistoryEntry[]) => void; reject: (e: Error) => void }> = []
	const applied: HistoryEntry[][] = []
	const statuses: CorpusReadStatus[] = []
	const retries: Array<{ fn: () => void; ms: number }> = []
	const sched = createCorpusReadScheduler({
		read: () => new Promise<HistoryEntry[]>((resolve, reject) => void reads.push({ resolve, reject })),
		apply:
			opts.mergeResult === false
				? async (entries) => {
						applied.push(entries)
						return false
					}
				: (entries) => void applied.push(entries),
		loadOutcome: () => outcome,
		boundAccount: () => ACCOUNT,
		onStatus: (s) => void statuses.push(s),
		schedule: (fn, ms) => void retries.push({ fn, ms }),
	})
	return {
		sched,
		reads,
		applied,
		statuses,
		retries,
		setOutcome: (o: HistoryLoadOutcome) => {
			outcome = o
		},
		last: () => statuses[statuses.length - 1],
	}
}
const st = (epoch = 1) => ({ account: ACCOUNT, keyReady: true, epoch })
const realFailure = () => new Error('history_read_failed')

describe('browser: the list is not settled while the full load has not answered', () => {
	// A.1 - A.5: the Q-4 cases (red before the fix)
	it('an empty read answered while the load is pending shows loading and does not settle', async () => {
		const p = browserPage()
		p.sched.sync(st())
		p.reads[0].resolve([])
		await flush()
		expect(p.statuses).not.toContain('settled')
		expect(p.last()).toBe('loading')
	})

	it('when the load completes the read runs again, the rows are applied, and then the list settles', async () => {
		const p = browserPage()
		p.sched.sync(st())
		p.reads[0].resolve([])
		await flush()
		p.setOutcome('complete')
		p.sched.loadOutcomeChanged()
		await flush()
		expect(p.reads.length).toBeGreaterThanOrEqual(2)
		p.reads[p.reads.length - 1].resolve([entry(1), entry(2)])
		await flush()
		expect(p.applied[p.applied.length - 1]).toEqual([entry(1), entry(2)])
		expect(p.last()).toBe('settled')
	})

	it('an empty read after a complete load is confirmed empty: the list settles (regression guard, green before the fix)', async () => {
		const p = browserPage()
		p.setOutcome('complete')
		p.sched.sync(st())
		p.reads[0].resolve([])
		await flush()
		expect(p.last()).toBe('settled')
		expect(p.applied).toHaveLength(0)
	})

	it('a load that fails (IO timeout, incomplete) shows the error, and an empty read before it never settled the list', async () => {
		const p = browserPage()
		p.sched.sync(st())
		p.reads[0].resolve([])
		await flush()
		p.setOutcome('incomplete')
		p.sched.loadOutcomeChanged()
		await flush()
		expect(p.last()).toBe('error')
		expect(p.statuses).not.toContain('settled')
	})

	it('rows that arrive while the load is still pending are applied, but the list is not settled until the load is whole', async () => {
		const p = browserPage()
		p.sched.sync(st())
		p.reads[0].resolve([entry(1)])
		await flush()
		expect(p.applied).toHaveLength(1)
		expect(p.statuses).not.toContain('settled')
	})

	// B.6 - B.14: the waiting rules (no attempt, no timer, guard, race, error recovery, retry, merge failure, new client, give-up)
	it('a repeated sync of the same state while waiting reads nothing and schedules nothing', async () => {
		const p = browserPage()
		p.sched.sync(st())
		p.reads[0].resolve([])
		await flush()
		p.sched.sync(st())
		p.sched.sync(st())
		await flush()
		expect(p.reads).toHaveLength(1)
		expect(p.retries).toHaveLength(0)
	})

	it('an unknown load counts no attempt and sets no timer', async () => {
		const p = browserPage()
		p.sched.sync(st())
		p.reads[0].resolve([])
		await flush()
		expect(p.sched.state().attempts).toBe(0)
		expect(p.sched.state().inFlight).toBeNull()
		expect(p.sched.state().doneFor).toBeNull()
		expect(p.retries).toHaveLength(0)
	})

	it('the load completes between the read start and its answer: the read is not done, one more read runs at once, and then it settles (bounded)', async () => {
		const p = browserPage()
		p.sched.sync(st())
		p.setOutcome('complete')
		p.reads[0].resolve([])
		await flush()
		expect(p.statuses).not.toContain('settled')
		expect(p.reads).toHaveLength(2)
		expect(p.last()).toBe('loading')
		p.reads[1].resolve([])
		await flush()
		expect(p.reads).toHaveLength(2)
		expect(p.last()).toBe('settled')
	})

	it('after settled, a complete echo from the load does not read again', async () => {
		const p = browserPage()
		p.setOutcome('complete')
		p.sched.sync(st())
		p.reads[0].resolve([entry(1)])
		await flush()
		expect(p.last()).toBe('settled')
		p.sched.loadOutcomeChanged()
		await flush()
		expect(p.reads).toHaveLength(1)
		expect(p.last()).toBe('settled')
	})

	it('rows stay while the load fails: the error shows with them; a same-state sync reads nothing; a late complete reads again and settles', async () => {
		const p = browserPage()
		p.sched.sync(st())
		p.reads[0].resolve([entry(1)])
		await flush()
		expect(p.applied).toHaveLength(1)
		p.setOutcome('incomplete')
		p.sched.loadOutcomeChanged()
		await flush()
		expect(p.last()).toBe('error')
		p.sched.sync(st())
		await flush()
		expect(p.reads).toHaveLength(1)
		p.setOutcome('complete')
		p.sched.loadOutcomeChanged()
		await flush()
		expect(p.reads).toHaveLength(2)
		p.reads[1].resolve([entry(1), entry(2)])
		await flush()
		expect(p.last()).toBe('settled')
	})

	it('retry() from the error starts a new read; once the load is complete the list settles', async () => {
		const p = browserPage()
		p.sched.sync(st())
		p.reads[0].resolve([])
		await flush()
		p.setOutcome('incomplete')
		p.sched.loadOutcomeChanged()
		await flush()
		expect(p.last()).toBe('error')
		p.setOutcome('complete')
		p.sched.retry()
		expect(p.last()).toBe('loading')
		expect(p.reads).toHaveLength(2)
		p.reads[1].resolve([])
		await flush()
		expect(p.last()).toBe('settled')
	})

	it('a read that does not merge in full counts a real failure: an attempt is counted and a retry is scheduled', async () => {
		const p = browserPage({ mergeResult: false })
		p.sched.sync(st())
		p.reads[0].resolve([entry(1)])
		await flush()
		expect(p.sched.state().attempts).toBe(1)
		expect(p.retries).toHaveLength(1)
		expect(p.last()).not.toBe('settled')
		p.retries[0].fn()
		await flush()
		expect(p.reads).toHaveLength(2)
	})

	it('a new client (a new epoch) while waiting clears the wait: the new key reads at once', async () => {
		const p = browserPage()
		p.sched.sync(st(1))
		p.reads[0].resolve([])
		await flush()
		p.setOutcome('complete')
		p.sched.sync(st(2))
		await flush()
		expect(p.reads).toHaveLength(2)
		p.reads[1].resolve([entry(1)])
		await flush()
		expect(p.applied).toHaveLength(1)
		expect(p.last()).toBe('settled')
	})

	it('three real read failures: error, a same-state sync reads nothing more; a complete load restarts the read and it settles', async () => {
		const p = browserPage()
		p.sched.sync(st())
		p.reads[0].reject(realFailure())
		await flush()
		p.retries.shift()!.fn()
		await flush()
		p.reads[1].reject(realFailure())
		await flush()
		p.retries.shift()!.fn()
		await flush()
		p.reads[2].reject(realFailure())
		await flush()
		expect(p.last()).toBe('error')
		expect(p.reads).toHaveLength(3)
		p.sched.sync(st())
		await flush()
		expect(p.reads).toHaveLength(3)
		p.setOutcome('complete')
		p.sched.loadOutcomeChanged()
		await flush()
		expect(p.reads).toHaveLength(4)
		p.reads[3].resolve([])
		await flush()
		expect(p.last()).toBe('settled')
	})
})
