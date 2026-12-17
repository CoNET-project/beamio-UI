/**
 * @jest-environment node
 */
// The file-draft send gate wired to the REAL sendMediaJobs, the real createSendQueue and the real createChatDocStores.
// Doubles only: the document store (an in-memory adapter) and the transport (deliverTextRef). Synthetic values only.
import { createChatDocStores } from '../../services/chatDocStores'
import { createSendQueue, type QueueDocAdapter } from '../../services/sendQueue'
import { conversationMediaContext, resetMediaClaimsForTest, sendMediaJobs, type MediaJob } from '../../services/chatMediaSend'
import { resetPendingSendsForTest } from '../../services/pendingSends'
import { createFileDraftSendGate } from './chatFileDraftSend'

if (!(globalThis as { crypto?: { subtle?: unknown } }).crypto?.subtle) {
	// eslint-disable-next-line @typescript-eslint/no-var-requires
	;(globalThis as unknown as { crypto: unknown }).crypto = require('crypto').webcrypto
}

const EOA = '0xaaaa000000000000000000000000000000000001'
const PEER = '0xbbbb000000000000000000000000000000000002'

type Row = { id: string; sendId: string }
type Draft = { id: string; sendId: string; wire: string; ready: boolean }

const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve() }
const draft = (id: string): Draft => ({ id, sendId: `send-${id}`, wire: JSON.stringify({ sendId: `send-${id}`, fileMessage: { name: `${id}.png` } }), ready: true })
const jobOf = (d: Draft): MediaJob<Row> => ({ jobId: d.id, sendId: d.sendId, createdAt: 1, wire: d.wire, message: { id: d.sendId, sendId: d.sendId } })

beforeEach(() => { resetMediaClaimsForTest(); resetPendingSendsForTest() })

/** the page's pieces: a real queue over a real document store (doc adapter is the double); the transport is the double */
function page(releaseDraft: (jobId: string) => void) {
	const docs = new Map<string, string>()
	const doc: QueueDocAdapter = {
		read: async (id) => docs.get(id) ?? null,
		put: async (id, t) => { docs.set(id, t) },
		remove: async (id) => { docs.delete(id) },
		list: async (p) => [...docs.keys()].filter((k) => k.startsWith(p)).sort(),
	}
	const stores = createChatDocStores({ eoa: EOA, privateKey: `0x${'33'.repeat(32)}`, nativeShell: false, doc })!
	const queue = createSendQueue({ store: stores.queueStore, peer: PEER, resume: async () => ({ kind: 'awaiting', persisted: true }), persistConfirmed: async () => true, heartbeatMs: 0, retryDelaysMs: [] })
	const enqueueSpy = jest.spyOn(queue, 'enqueue')
	const delivered: string[] = []
	const messagesRef = { current: [] as Row[] }
	const context = () => conversationMediaContext<Row>({
		wallet: EOA,
		peer: PEER,
		queueRef: { current: queue },
		shownPeer: () => PEER,
		messagesRef,
		applyMessages: (next) => { messagesRef.current = next },
		persistOutgoing: async () => undefined,
		markSendPersistFailed: () => undefined,
		deliverTextRef: { current: async (_id, wire) => { delivered.push(wire); return { kind: 'sent', persisted: true } } },
		releaseDraft,
	})
	return { enqueueSpy, delivered, messagesRef, context }
}

function harness(initial: Draft[]) {
	let drafts = initial
	const released: string[] = []
	const p = page((jobId) => { released.push(jobId); drafts = drafts.filter((d) => d.id !== jobId) })
	let resolveWait: (value: boolean) => void = () => undefined
	const wait = () => new Promise<boolean>((r) => { resolveWait = r })
	const gate = createFileDraftSendGate<Draft>({
		readReadyDrafts: () => drafts.filter((d) => d.ready),
		onTimeout: () => undefined,
		// the real sendMediaJobs, with the page's real context of this click
		dispatch: async (sent) => { await sendMediaJobs(sent.map(jobOf), p.context()) },
	})
	return { p, released, gate, wait, resolve: (v: boolean) => resolveWait(v), drafts: () => drafts, setDrafts: (next: Draft[]) => { drafts = next } }
}

describe('file-draft send gate on the real sendMediaJobs and the real queue', () => {
	it('nodes arrive inside the wait: the draft is enqueued exactly once and released from the list', async () => {
		const h = harness([draft('d1')])
		const sending = h.gate.send(h.wait, () => undefined)
		await flush()
		h.resolve(true)
		await expect(sending).resolves.toBe('sent')
		expect(h.p.enqueueSpy).toHaveBeenCalledTimes(1)
		expect(h.p.delivered).toHaveLength(1)
		expect(h.released).toEqual(['d1'])
		expect(h.drafts()).toEqual([])
	})

	it('a second pass with the same draft enqueues nothing more (the real claim of sendMediaJobs)', async () => {
		const h = harness([draft('d1')])
		const sending = h.gate.send(h.wait, () => undefined)
		await flush()
		h.resolve(true)
		await sending
		const again = await sendMediaJobs([jobOf(draft('d1'))], h.p.context())
		expect(again.skipped).toEqual(['d1'])
		expect(again.accepted).toEqual([])
		expect(h.p.enqueueSpy).toHaveBeenCalledTimes(1)
	})

	it('two taps during the wait reach the real queue once', async () => {
		const h = harness([draft('d1')])
		const first = h.gate.send(h.wait, () => undefined)
		await flush()
		await expect(h.gate.send(h.wait, () => undefined)).resolves.toBe('busy')
		h.resolve(true)
		await first
		expect(h.p.enqueueSpy).toHaveBeenCalledTimes(1)
		expect(h.p.delivered).toHaveLength(1)
	})
})

// One draft made from a readable video. The draft is a synthetic stand-in for what addChatFiles produces (the
// encrypt and draft stage is not reachable in jest); the gate, sendMediaJobs and the real queue are the real code.
describe('a readable video draft on the real queue', () => {
	it('one readable video draft is enqueued exactly once through the gate and released from the list', async () => {
		const video = (id: string): Draft => ({ id, sendId: `send-${id}`, wire: JSON.stringify({ sendId: `send-${id}`, fileMessage: { name: 'camera-1.webm', mediaKind: 'video' } }), ready: true })
		const h = harness([video('v1')])
		const sending = h.gate.send(h.wait, () => undefined)
		await flush()
		h.resolve(true)
		await expect(sending).resolves.toBe('sent')
		expect(h.p.enqueueSpy).toHaveBeenCalledTimes(1)
		expect(h.p.delivered).toHaveLength(1)
		expect(h.released).toEqual(['v1'])
	})
})
