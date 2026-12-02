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
import { failureCodeOf, withBubbleNote, withoutBubbleNote } from './bubbleNotes'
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

// changed 2026-12-02 (project decision): a send error is shown under its own message bubble, never as a banner at the bottom of the chat
describe('chat.sendStatus.failureShowsOnTheBubbleAndRetrySuccessClearsIt', () => {
	const FAIL_DETAIL = 'Not delivered. Tap the message to retry.'
	const NOT_SAVED = 'This message could not be saved on this device.'

	it('a refused send is a failed message: its failure code is send_failed when the attempt gave none, so the bubble shows the failure text', () => {
		expect(failureCodeOf(undefined)).toBe('send_failed')
		expect(failureCodeOf(null)).toBe('send_failed')
		expect(failureCodeOf('')).toBe('send_failed')
		expect(failureCodeOf('route_unconfirmed')).toBe('route_unconfirmed') // a held code is kept as it is
		expect(FAIL_DETAIL).toMatch(/Tap the message to retry/)
	})

	it('a notice belongs to its own message: it sets and replaces only that message, and a sent message loses it', () => {
		const a = withBubbleNote({}, 'tmp_a', NOT_SAVED)
		const both = withBubbleNote(a, 'tmp_b', 'other')
		expect(both).toEqual({ tmp_a: NOT_SAVED, tmp_b: 'other' })
		expect(withoutBubbleNote(both, 'tmp_a')).toEqual({ tmp_b: 'other' })
		expect(withoutBubbleNote(both, 'missing')).toBe(both)
		expect(withBubbleNote(a, 'tmp_a', NOT_SAVED)).toBe(a)
	})

	it('a retry that succeeds leaves no notice on the bubble; the other bubbles keep theirs', () => {
		const notes = withBubbleNote(withBubbleNote({}, 'tmp_a', NOT_SAVED), 'tmp_b', 'Not saved and not sent.')
		const afterSend = withoutBubbleNote(notes, 'tmp_a')
		expect(afterSend).toEqual({ tmp_b: 'Not saved and not sent.' })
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

describe('chat.tsx: send errors are not a bottom banner (static)', () => {
	const chat = readFileSync(join(__dirname, '../pages/chat/chat.tsx'), 'utf8')
	it('the failure of a refused send is a failed bubble (no banner raise, no sendFailureBanner tracker)', () => {
		expect(chat).not.toMatch(/sendFailureBanner/)
		expect(chat).not.toMatch(/Message failed to reach CoNET entry nodes/)
		expect(chat).toMatch(/sendError: failureCodeOf\(lastSendCodeRef\.current\)/)
	})
	it('the notice of a message is shown under its bubble, and a sent message clears it', () => {
		expect(chat).toMatch(/bubbleNotes\[m\.id as string\]/)
		expect(chat).toMatch(/if \(result\.kind === 'sent'\) clearBubbleNote\(tempId\)/)
	})
	it('the held route bubble keeps its Retry and Send-anyway actions (the long banner sentence is not repeated at the bottom)', () => {
		expect(chat).toMatch(/\{m\.status === "route_unconfirmed" && m\.id && \(/)
		expect(chat).toMatch(/retryHeldSend\(m\.id as string, 'cached'\)/)
	})
	// the banner is kept only for the notices that have no message bubble (B list in the report). Pinned count: a new banner call on a send path must be a decision, not an accident.
	it('the banner (role="alert") is kept only for the kinds with no bubble: contact refresh, key save, recipient lookup, cancel / receipt with no bubble, not-saved hooks, the Dismiss control', () => {
		const lines = chat.split('\n').filter((l) => /setChatError\(/.test(l) && !/const \[chatError/.test(l))
		expect(lines).toHaveLength(11) // 2026-12-02: the periodic refresh failure is silent (was 12)
		for (const l of lines) expect(l).not.toMatch(/Message failed to reach|could not be saved on this device, so it was not sent/)
	})
})

// project decision 2026-12-02 (QA round 2, e-5): a failed PERIODIC route/key refresh in the chat page is silent; it is retried next period and never leaves a banner
describe('chat.tsx: periodic refresh failure is silent (static)', () => {
	const chat = readFileSync(join(__dirname, '../pages/chat/chat.tsx'), 'utf8')
	const refreshBlock = chat.slice(chat.indexOf('const r = await refreshPeerRoute()'), chat.indexOf('void run()', chat.indexOf('const r = await refreshPeerRoute()')))
	it('the refresh failure branch does not set the banner', () => {
		const failBranch = refreshBlock.match(/if \(!r\.ok\)[^\n]*/)?.[0] ?? ''
		expect(failBranch).not.toMatch(/setChatError/)
		expect(failBranch).toMatch(/console\.warn/)
	})
	it('the fingerprint-changed branch still shows its banner (security notice)', () => {
		expect(refreshBlock).toMatch(/else if \(r\.fingerprintChanged\) setChatError\(chatHeldBannerText\("fingerprint_changed"\)\)/)
	})
	it('the refresh error copy helper is gone (no unused banner text path)', () => {
		expect(chat).not.toMatch(/recipientRefreshErrorText/)
	})
})
