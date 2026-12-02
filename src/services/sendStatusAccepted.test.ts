/**
 * @jest-environment node
 */
// Send status rule (beamio-conet-chat-protocol.mdc, core principle 24, decided 2026-12-02):
//  - an entry that ACCEPTED the message (bound receipt, or an empty 200 with no binding) shows `Sent` at once and is never posted again by the queue;
//  - `Awaiting confirmation` and its Retry button are gone; the queue's `awaiting` state is kept only for compatibility and is not produced by the chat page;
//  - a failed send shows the failure bubble; a banner raised by that failure is cleared by a later successful send, nothing else is cleared;
//  - an item left by an older build as "awaiting" (a queue document with an empty-200 answer recorded) is settled as sent on upgrade and never re-posted.
import { readFileSync } from 'fs'
import { join } from 'path'
import { base64JsonCodec } from './chatDraftStore'
import { createSendFailureBanner } from './sendFailureBanner'
import { decideReceipt } from './sendReceiptPolicy'
import { heldSettleOf, statusAfterPostAnswered } from './sendResultMapping'
import { createQueueStore, createSendQueue, type QueueDocAdapter, type QueueItem } from './sendQueue'

const EOA = '0xaaaa000000000000000000000000000000000001'
const PEER = '0xcccc000000000000000000000000000000000003'

function disk() {
	const docs = new Map<string, string>()
	const adapter: QueueDocAdapter = {
		read: async (id) => docs.get(id) ?? null,
		put: async (id, t) => { docs.set(id, t) },
		remove: async (id) => { docs.delete(id) },
		list: async (p) => [...docs.keys()].filter((k) => k.startsWith(p)),
	}
	return { docs, adapter }
}
const item = (sendId: string, extra: Partial<QueueItem> = {}): QueueItem => ({ v: 1, sendId, peer: PEER, text: 'hello', createdAt: 1, queuedAt: 1, ...extra })
const flush = async () => { for (let i = 0; i < 100; i++) await Promise.resolve() }

beforeEach(() => { jest.useFakeTimers('modern'); jest.setSystemTime(new Date('2026-12-02T12:00:00Z')) })
afterEach(() => { jest.useRealTimers() })

describe('chat.sendStatus.acceptedEmpty200ShowsSent', () => {
	it('an empty 200 is an accepted answer: the decision is confirmed (not awaiting); a bound receipt is too; no answer at all is not', () => {
		expect(decideReceipt({ kind: 'legacy_empty', digest: '0x1' })).toBe('confirmed')
		expect(decideReceipt({ kind: 'bound', digest: '0x1' })).toBe('confirmed')
		expect(decideReceipt(null)).toBe('awaiting')
	})

	it('the attempt result of an accepted send is sent and persisted by the queue, so the item leaves and is not an awaiting item', async () => {
		const ackCopy = jest.fn(async () => true)
		const result = await heldSettleOf({ ok: true, receipt: { kind: 'legacy_empty', digest: '0x1' }, persisted: true, ackCopy })
		expect(result).toEqual({ kind: 'sent', persisted: true })
	})

	it('an accepted item is never posted again: after 3 s, 30 s, 1 min and 10 min of timers the resume is not called and the document is gone', async () => {
		const d = disk()
		const resume = jest.fn(async () => ({ kind: 'failed' as const }))
		const q = createSendQueue({
			store: createQueueStore({ eoa: EOA, doc: d.adapter, codec: base64JsonCodec() }),
			peer: PEER,
			isOnline: () => true,
			isVisible: () => true,
			resume,
			persistConfirmed: async () => true,
		})
		await q.enqueue(item('s1'))
		await q.run('s1', async () => ({ kind: 'sent', persisted: true }))
		await flush()
		expect(q.has('s1')).toBe(false)
		expect(d.docs.size).toBe(0)
		for (const ms of [3_000, 27_000, 60_000, 600_000]) { jest.advanceTimersByTime(ms); await flush() }
		q.kick('timer')
		await flush()
		expect(resume).not.toHaveBeenCalled()
		expect(q.stateOf('s1')).toBeUndefined()
		q.dispose()
	})

	it('a delivered message stays delivered: a later POST answer never writes sent over delivered', () => {
		expect(statusAfterPostAnswered('delivered')).toBe('delivered')
		expect(statusAfterPostAnswered('sending')).toBe('sent')
	})
})

describe('chat.sendStatus.failedThenRetrySuccessClearsBanner', () => {
	const FAIL = 'Message failed to reach CoNET entry nodes. Please try again.'
	const NOT_SAVED = 'This message could not be saved on this device.'

	it('a failure raises its banner; a successful send clears exactly that banner', () => {
		const b = createSendFailureBanner()
		const shown = b.raise(FAIL)
		expect(shown).toBe(FAIL)
		expect(b.clearIfOurs(FAIL)).toBeNull()
	})

	it('an unrelated banner (chat.send.not_saved) is never cleared by a successful send', () => {
		const b = createSendFailureBanner()
		b.raise(FAIL)
		expect(b.clearIfOurs(NOT_SAVED)).toBe(NOT_SAVED)
		expect(b.clearIfOurs(null)).toBeNull()
	})

	it('a manual Dismiss followed by a successful retry leaves no error and does not throw', () => {
		const b = createSendFailureBanner()
		b.raise(FAIL)
		b.dismiss()
		expect(b.clearIfOurs(null)).toBeNull()
		expect(b.clearIfOurs(NOT_SAVED)).toBe(NOT_SAVED)
	})

	it('clearing is idempotent: calling it again with the same banner changes nothing', () => {
		const b = createSendFailureBanner()
		b.raise(FAIL)
		expect(b.clearIfOurs(FAIL)).toBeNull()
		expect(b.clearIfOurs(FAIL)).toBeNull()
		expect(b.clearIfOurs(NOT_SAVED)).toBe(NOT_SAVED)
	})
})

describe('an item left by the older build as awaiting is settled on upgrade, never re-posted', () => {
	it('a queue document with an empty-200 answer recorded is confirmed on load: the sent state is written and the document removed, no POST', async () => {
		const d = disk()
		const store = createQueueStore({ eoa: EOA, doc: d.adapter, codec: base64JsonCodec() })
		await store.put(item('old1', { receipt: 'legacy_empty', armor: '-----BEGIN PGP MESSAGE-----\nx\n-----END PGP MESSAGE-----', armorDigest: '0x1' }))
		const resume = jest.fn(async () => ({ kind: 'failed' as const }))
		const persisted: string[] = []
		const q = createSendQueue({
			store,
			peer: PEER,
			isOnline: () => true,
			isVisible: () => true,
			resume,
			persistConfirmed: async (it) => { persisted.push(it.sendId); return true },
		})
		await q.load()
		q.kick('load')
		await flush()
		for (let i = 0; i < 3; i++) { jest.advanceTimersByTime(600_000); await flush() }
		expect(resume).not.toHaveBeenCalled()
		expect(persisted).toEqual(['old1'])
		expect(q.has('old1')).toBe(false)
		expect(d.docs.size).toBe(0)
		q.dispose()
	})

	it('an item without any recorded answer is still retried as before (nothing was accepted)', async () => {
		const d = disk()
		const store = createQueueStore({ eoa: EOA, doc: d.adapter, codec: base64JsonCodec() })
		await store.put(item('new1'))
		const resume = jest.fn(async () => ({ kind: 'failed' as const }))
		const q = createSendQueue({ store, peer: PEER, isOnline: () => true, isVisible: () => true, resume, persistConfirmed: async () => true })
		await q.load()
		q.kick('load')
		await flush()
		expect(resume).toHaveBeenCalledTimes(1)
		q.dispose()
	})
})

describe('chat.tsx no longer shows the awaiting state (static)', () => {
	const chat = readFileSync(join(__dirname, '../pages/chat/chat.tsx'), 'utf8')
	it('no awaiting-confirmation set, no awaiting Retry button, the failure banner goes through the banner tracker', () => {
		expect(chat).not.toMatch(/awaitingSendIds/)
		expect(chat).not.toMatch(/awaiting-retry/)
		expect(chat).not.toMatch(/chat\.status\.awaiting_ack/)
		expect(chat).toMatch(/sendFailureBannerRef/)
	})
})
