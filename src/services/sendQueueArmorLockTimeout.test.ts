/**
 * Stage limit: the per-sendId armor lock is bounded at the shared 15 s stage limit. A holder that never returns does not hold the lock for ever:
 * the waiting write fails at the limit (nothing is written by it), and the next write may run. The stuck holder is not cancelled.
 */
import { readFileSync } from 'fs'
import { join } from 'path'
import { base64JsonCodec } from './chatDraftStore'
import { createQueueStore, createSendQueue, queueDocId, type QueueDocAdapter, type QueueItem } from './sendQueue'
import { SEND_STAGE_TIMEOUT_MS } from './outgoingSend'

if (!(globalThis as { crypto?: { subtle?: unknown } }).crypto?.subtle) {
	// eslint-disable-next-line @typescript-eslint/no-var-requires
	;(globalThis as unknown as { crypto: unknown }).crypto = require('crypto').webcrypto
}

const EOA = '0xaaaa000000000000000000000000000000000001'
const PEER = '0xcccc000000000000000000000000000000000003'
const ID = queueDocId(EOA, 's1')
const ITEM: QueueItem = { v: 1, sendId: 's1', peer: PEER, text: 'synthetic', createdAt: 1, queuedAt: 1 }
const flush = async () => { for (let i = 0; i < 40; i++) await Promise.resolve() }

function build() {
	const docs = new Map<string, string>()
	const hang: { next: boolean; release: (() => void) | null } = { next: false, release: null }
	const counters = { reads: 0 }
	const doc: QueueDocAdapter & { hangNextRead: boolean } = {
		get hangNextRead() { return hang.next },
		set hangNextRead(v: boolean) { hang.next = v },
		read: async (id) => {
			counters.reads += 1
			if (hang.next) {
				hang.next = false
				return new Promise<string | null>((resolve) => { hang.release = () => resolve(docs.get(id) ?? null) })
			}
			return docs.get(id) ?? null
		},
		put: async (id, t) => { docs.set(id, t) },
		remove: async (id) => { docs.delete(id) },
		list: async (p) => [...docs.keys()].filter((k) => k.startsWith(p)),
	}
	const queue = createSendQueue({
		store: createQueueStore({ eoa: EOA, doc, codec: base64JsonCodec() }),
		peer: PEER,
		resume: async () => ({ kind: 'unknown' }),
		persistConfirmed: async () => false,
		setTimer: () => ({}),
		clearTimer: () => undefined,
		now: () => 1_000_000,
		isVisible: () => true,
	} as Parameters<typeof createSendQueue>[0])
	return { docs, doc, queue, counters, hang }
}

describe('armor lock stage limit', () => {
	beforeEach(() => jest.useFakeTimers())
	afterEach(() => jest.useRealTimers())

	it('a stuck holder: the next write fails at 15 s instead of waiting for ever', async () => {
		const t = build()
		await t.queue.enqueue(ITEM)
		await flush()
		t.doc.hangNextRead = true
		const stuck = t.queue.recordReceipt('s1', 'bound')
		void stuck.catch(() => undefined)
		const next = t.queue.recordReceipt('s1', 'bound')
		let failure: unknown = null
		void next.catch((e) => { failure = e })
		jest.advanceTimersByTime(SEND_STAGE_TIMEOUT_MS)
		await flush()
		await expect(next).rejects.toThrow('armor_lock_timeout')
		expect(failure).not.toBeNull()
	})

	it('a write whose wait timed out never starts late, even after the stuck holder returns', async () => {
		const t = build()
		await t.queue.enqueue(ITEM)
		await flush()
		t.hang.next = true
		const stuck = t.queue.recordReceipt('s1', 'bound')
		void stuck.catch(() => undefined)
		const readsBeforeWaiter = t.counters.reads
		const waiter = t.queue.recordReceipt('s1', 'bound')
		void waiter.catch(() => undefined)
		jest.advanceTimersByTime(SEND_STAGE_TIMEOUT_MS)
		await flush()
		await expect(waiter).rejects.toThrow('armor_lock_timeout')
		const readsAtTimeout = t.counters.reads
		// the stuck holder returns now; the timed-out write must not start its own read or write
		t.hang.release?.()
		await flush()
		expect(t.counters.reads).toBe(readsAtTimeout)
		expect(readsAtTimeout).toBeGreaterThan(readsBeforeWaiter - 1)
	})

	it('the lock code is the one shared stage limit, not a new number in sendQueue', () => {
		const src = readFileSync(join(__dirname, 'sendQueue.ts'), 'utf-8')
		expect(src).toMatch(/SEND_STAGE_TIMEOUT_MS/)
		expect(src).not.toMatch(/15_?000/)
	})
})
