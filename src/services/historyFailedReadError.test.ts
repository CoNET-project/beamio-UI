/**
 * @jest-environment node
 *
 * J70 (PM, 2026-12-05): the SDK's terminal semantics for historyRead. A real failure (ok:false) is shown as the list's existing error row
 * at once, never as an empty history; a read that answers with data is shown normally; a later read tells a failure from an empty history
 * (three answered empty reads settle the list, a failure breaks that run). There is no separate not-ready branch: the SDK waits. SYNTHETIC values only.
 */
import type { HistoryEntry } from '@conet.project/chat-sdk'

jest.mock('./chatWorkerBridge', () => ({ appendWorkerHistory: jest.fn() }))
jest.mock('@/services/beamioTagWorkerBridge', () => ({}), { virtual: true })
import { createCorpusReadScheduler, type CorpusReadState, type CorpusReadStatus } from './historyCorpusRead'
import { createColdStartBackoff } from './coldStartBackoff'

const X = '0x1111111111111111111111111111111111111111'
const PEER = '0x3333333333333333333333333333333333333333'
const flush = () => new Promise<void>((r) => setTimeout(r, 0))
const entry = (n: number): HistoryEntry => ({
	seq: n,
	ts: 1762000000000 + n,
	peer: PEER,
	dir: 'in',
	sendId: undefined,
	body: JSON.stringify({ id: `m-${n}`, from: 'them', text: `synthetic-${n}`, createdAt: 1762000000000 + n, status: 'sent' }),
})
const st = (): CorpusReadState => ({ account: X, keyReady: true, epoch: 1 })

/** One scheduler whose reads answer in turn (the last answer repeats); each retry is fired by hand. */
function harness(reads: Array<HistoryEntry[] | null>) {
	let t = 1_000_000
	const timers: Array<{ fn: () => void; ms: number }> = []
	const statuses: CorpusReadStatus[] = []
	const applied: HistoryEntry[][] = []
	const read = jest.fn(async () => {
		const next = reads.length > 1 ? reads.shift() : reads[0]
		if (next === null) throw new Error('history_read_failed')
		return next as HistoryEntry[]
	})
	const s = createCorpusReadScheduler({
		read,
		apply: (e) => void applied.push(e),
		boundAccount: () => X,
		backoff: createColdStartBackoff(() => t),
		onStatus: (v) => void statuses.push(v),
		schedule: (fn, ms) => void timers.push({ fn, ms }),
	})
	/** runs the next retry, if one is scheduled */
	const fire = async (): Promise<boolean> => {
		const next = timers.shift()
		if (!next) return false
		t += next.ms
		next.fn()
		await flush()
		return true
	}
	return { s, read, statuses, applied, fire }
}

describe('J70: a failed historyRead is the error row at once, never an empty history', () => {
	it('ok:false (a null read) shows the error row at once; it is not "loading" and not "settled"', async () => {
		const h = harness([null])
		h.s.sync(st())
		await flush()
		expect(h.statuses[h.statuses.length - 1]).toBe('error')
		expect(h.statuses).not.toContain('settled')
	})

	it('a later read that answers with data clears the error once the entries are merged', async () => {
		const h = harness([null, [entry(1), entry(2)]])
		h.s.sync(st())
		await flush()
		expect(h.statuses[h.statuses.length - 1]).toBe('error')
		expect(await h.fire()).toBe(true)
		expect(h.applied.flat()).toHaveLength(2)
		expect(h.statuses[h.statuses.length - 1]).toBe('settled')
	})

	it('the reads that answer with data are shown normally, with no error row', async () => {
		const h = harness([[entry(1)]])
		h.s.sync(st())
		await flush()
		expect(h.statuses).not.toContain('error')
		expect(h.statuses[h.statuses.length - 1]).toBe('settled')
	})

	it('after a failure, three answered empty reads settle the list as empty; the failure is not counted as one of them', async () => {
		// run 1: empty, run 2: empty, run 3: failure (breaks the run), runs 4-5: empty, run 6: empty
		const h = harness([[], [], null, [], [], []])
		h.s.sync(st())
		await flush()
		expect(await h.fire()).toBe(true) // run 2
		expect(await h.fire()).toBe(true) // run 3: failure
		expect(h.statuses[h.statuses.length - 1]).toBe('error')
		expect(await h.fire()).toBe(true) // run 4: first empty after the failure
		expect(await h.fire()).toBe(true) // run 5: second empty after the failure
		expect(h.statuses).not.toContain('settled')
		expect(h.statuses[h.statuses.length - 1]).toBe('error')
		expect(await h.fire()).toBe(true) // run 6: third empty after the failure
		expect(h.statuses[h.statuses.length - 1]).toBe('settled')
	})
})
