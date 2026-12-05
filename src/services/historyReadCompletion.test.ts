/**
 * @jest-environment node
 */
/**
 * The full history read is done only when the history was loaded in full AND is in the page's conversations; a failure is an error that
 * can be retried and is not an empty history; only messages a conversation holds are recorded as merged. Real scheduler, applier rules and
 * merge; SYNTHETIC values only.
 */
jest.mock('@/utils/qaLog', () => ({ qaLine: () => {} }))
jest.mock('./chatWorkerBridge', () => ({ appendWorkerHistory: async () => {} }))
jest.mock('@/services/beamioTagWorkerBridge', () => ({}), { virtual: true })

import type { HistoryEntry } from '@conet.project/chat-sdk'
import { createCorpusReadScheduler, type CorpusReadStatus } from './historyCorpusRead'
import { createColdStartBackoff } from './coldStartBackoff'
import { commitRestorePlan, createHistoryApplier, unmergedHistoryEntries } from './historyRestoreApply'
import { waitForHistoryMerge } from './historyMergeWait'
import type { HistoryLoadOutcome } from './historyLoadOutcome'

const ACCOUNT = '0x' + '11'.repeat(20)
const PEER = '0x' + 'ab'.repeat(20)
const T0 = 1_790_000_000_000
const entry = (i: number, body?: string): HistoryEntry => ({
	seq: i, ts: T0 + i * 1000, peer: PEER, dir: 'in', sendId: `syn-${i}`,
	body: body ?? JSON.stringify({ id: String(T0 + i * 1000), sendId: `syn-${i}`, from: 'them', text: `synthetic ${i}`, createdAt: T0 + i * 1000, status: 'sent' }),
})
const ALL = [entry(0), entry(1)]

const run = async (ms: number) => {
	for (let done = 0; done < ms; done += 250) {
		jest.advanceTimersByTime(250)
		for (let i = 0; i < 60; i += 1) await Promise.resolve()
	}
}

/** The page as App wires it: the account record may arrive late; entries reach it through the real applier and commit. */
function page(options: { hasRecord?: boolean } = {}) {
	const seen = new Set<string>()
	let list: any[] = options.hasRecord === false ? [] : [{ chats: [] }]
	const statuses: CorpusReadStatus[] = []
	const native = { outcome: 'complete' as HistoryLoadOutcome, entries: [...ALL] as HistoryEntry[] | null, reads: 0 }
	const applier = createHistoryApplier({
		accountNow: () => ACCOUNT, keyNow: () => '', accountOfKey: () => '', shellAccountCheck: () => true, seen,
		isCancelled: () => false,
		existingPeersNow: () => new Set((list[0]?.chats ?? []).map((c: any) => c.address)),
		createStubFor: async (_pk, peer) => ({ address: peer, messages: [] }) as any,
		commit: (plan) => {
			const result = commitRestorePlan(list, plan, ACCOUNT, seen)
			list = result.list
			return { changed: result.changed }
		},
		afterCommit: async () => {},
	})
	const scheduler = createCorpusReadScheduler({
		read: async () => {
			native.reads += 1
			if (native.entries === null) throw new Error('history_read_failed')
			return native.entries
		},
		apply: async (entries) => {
			applier.enqueue(entries)
			await applier.idle()
			return waitForHistoryMerge(() => unmergedHistoryEntries(ACCOUNT, seen, entries).length === 0)
		},
		loadOutcome: () => native.outcome,
		boundAccount: () => ACCOUNT,
		backoff: createColdStartBackoff(),
		onStatus: (s) => statuses.push(s),
	})
	const sync = () => scheduler.sync({ account: ACCOUNT, keyReady: true, epoch: 1, pageReady: !!list[0] })
	return {
		scheduler, sync, native, seen, statuses,
		status: () => statuses[statuses.length - 1],
		messages: () => (list[0]?.chats ?? []).flatMap((c: any) => c.messages ?? []).map((m: any) => m.sendId).sort(),
		receiveRecord: () => { list = [{ chats: [] }] },
	}
}

beforeEach(() => jest.useFakeTimers('modern'))
afterEach(() => jest.useRealTimers())

describe('done means loaded in full and in the page', () => {
	it('entries read before the page holds the account record are not recorded as merged, and are merged once it does', async () => {
		const p = page({ hasRecord: false })
		p.sync()
		await run(5_000)
		expect(p.messages()).toEqual([])
		expect(p.seen.size).toBe(0)
		expect(p.scheduler.state().doneFor).toBeNull()
		p.receiveRecord()
		p.sync()
		await run(5_000)
		expect(p.messages()).toEqual(['syn-0', 'syn-1'])
		expect(p.status()).toBe('settled')
	})

	it('the record arriving after the retries were used up still gets the history', async () => {
		const p = page({ hasRecord: false })
		p.sync()
		await run(240_000)
		expect(p.status()).toBe('error')
		const reads = p.native.reads
		p.sync()
		await run(5_000)
		expect(p.native.reads).toBe(reads)
		p.receiveRecord()
		p.sync()
		await run(5_000)
		expect(p.messages()).toEqual(['syn-0', 'syn-1'])
		expect(p.status()).toBe('settled')
	})

	it('a partial history is shown, is not done, and a later complete load reads the rest', async () => {
		const p = page()
		p.native.outcome = 'incomplete'
		p.native.entries = [ALL[1]]
		p.sync()
		await run(5_000)
		expect(p.messages()).toEqual(['syn-1'])
		expect(p.status()).toBe('error')
		expect(p.scheduler.state().doneFor).toBeNull()
		p.native.outcome = 'complete'
		p.native.entries = [...ALL]
		p.scheduler.loadOutcomeChanged()
		await run(5_000)
		expect(p.messages()).toEqual(['syn-0', 'syn-1'])
		expect(p.status()).toBe('settled')
	})
})

describe('a read asked for before the load was whole', () => {
	it('is not done even when the load is whole by the time it answers: the history is read again', async () => {
		const p = page()
		p.native.outcome = 'unknown'
		p.native.entries = [ALL[1]]
		p.sync()
		p.native.outcome = 'complete'
		await run(250)
		expect(p.scheduler.state().doneFor).toBeNull()
		p.native.entries = [...ALL]
		await run(5_000)
		expect(p.messages()).toEqual(['syn-0', 'syn-1'])
		expect(p.status()).toBe('settled')
	})
})

describe('a failure is not an empty history', () => {
	for (const [name, entries, outcome] of [
		['the load failed and the read is empty', [] as HistoryEntry[], 'incomplete'],
		['the read fails', null, 'complete'],
		['no load has answered', [] as HistoryEntry[], 'unknown'],
	] as const) {
		it(`${name}: never "settled", an error once the retries are used up, and retry() recovers`, async () => {
			const p = page()
			p.native.entries = entries as HistoryEntry[] | null
			p.native.outcome = outcome
			p.sync()
			await run(240_000)
			expect(p.statuses).not.toContain('settled')
			expect(p.status()).toBe('error')
			const reads = p.native.reads
			p.sync()
			await run(5_000)
			expect(p.native.reads).toBe(reads)
			p.native.entries = [...ALL]
			p.native.outcome = 'complete'
			p.scheduler.retry()
			expect(p.status()).toBe('loading')
			await run(5_000)
			expect(p.messages()).toEqual(['syn-0', 'syn-1'])
			expect(p.status()).toBe('settled')
		})
	}

	it('while retrying after a failed load, the list does not go back to "loading"', async () => {
		const p = page()
		p.native.entries = []
		p.native.outcome = 'incomplete'
		p.sync()
		await run(20_000)
		const from = p.statuses.indexOf('error')
		expect(from).toBeGreaterThanOrEqual(0)
		expect(p.statuses.slice(from).every((s) => s === 'error')).toBe(true)
	})

	it('a complete load with an empty read is "no history"', async () => {
		const p = page()
		p.native.entries = []
		p.sync()
		await run(240_000)
		expect(p.status()).toBe('settled')
		expect(p.statuses).not.toContain('error')
	})

	it('a later load that fails after "done" shows the error, and the next complete load reads again', async () => {
		const p = page()
		p.sync()
		await run(5_000)
		expect(p.status()).toBe('settled')
		p.native.outcome = 'incomplete'
		p.scheduler.loadOutcomeChanged()
		expect(p.status()).toBe('error')
		expect(p.scheduler.state().doneFor).toBeNull()
		const reads = p.native.reads
		p.native.outcome = 'complete'
		p.scheduler.loadOutcomeChanged()
		await run(5_000)
		expect(p.native.reads).toBeGreaterThan(reads)
		expect(p.status()).toBe('settled')
	})
})

describe('only what a conversation holds is recorded as merged', () => {
	it('an entry the merge does not take is not recorded', () => {
		const seen = new Set<string>()
		const unreadable = entry(2, 'not a message')
		const plan = { owner: ACCOUNT, fresh: [ALL[0], unreadable], byPeer: new Map([[PEER, [ALL[0], unreadable]]]), created: new Map([[PEER, { address: PEER, messages: [] } as any]]), markable: [ALL[0], unreadable] }
		commitRestorePlan([{ chats: [] } as any], plan, ACCOUNT, seen)
		expect(seen.size).toBe(1)
	})
	it('an entry whose message is already in the conversation is recorded', () => {
		const seen = new Set<string>()
		const plan = { owner: ACCOUNT, fresh: [ALL[0]], byPeer: new Map([[PEER, [ALL[0]]]]), created: new Map(), markable: [ALL[0]] }
		const result = commitRestorePlan([{ chats: [{ address: PEER, messages: [JSON.parse(ALL[0].body)] }] } as any], plan, ACCOUNT, seen)
		expect(result.changed).toBe(false)
		expect(seen.size).toBe(1)
	})
	it('a peer with no conversation after the merge records nothing', () => {
		const seen = new Set<string>()
		const plan = { owner: ACCOUNT, fresh: [ALL[0]], byPeer: new Map([[PEER, [ALL[0]]]]), created: new Map(), markable: [ALL[0]] }
		commitRestorePlan([{ chats: [] } as any], plan, ACCOUNT, seen)
		expect(seen.size).toBe(0)
	})
})
