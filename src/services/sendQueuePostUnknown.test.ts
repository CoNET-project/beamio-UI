/**
 * @jest-environment node
 */
// a POST whose result is UNKNOWN (it may have reached the node) is never posted again by an automatic path.
// It stays failed (red) with Retry; only a manual retry posts it again, with the same sendId. A clearly not-sent failure keeps the automatic retry.
import { base64JsonCodec } from './chatDraftStore'
import { createQueueStore, createSendQueue, type AttemptResult, type QueueDocAdapter, type QueueItem } from './sendQueue'

if (!(globalThis as { crypto?: { subtle?: unknown } }).crypto?.subtle) {
	// eslint-disable-next-line @typescript-eslint/no-var-requires
	;(globalThis as unknown as { crypto: unknown }).crypto = require('crypto').webcrypto
}

const tick = () => new Promise<void>((r) => setImmediate(r))
const flush = async () => { for (let i = 0; i < 6; i++) await tick() }
const EOA = '0xaaaa000000000000000000000000000000000001'
const PEER = '0xcccc000000000000000000000000000000000003'
const mk = (sendId: string): QueueItem => ({ v: 1, sendId, peer: PEER, text: 'synthetic', createdAt: 1, queuedAt: 1 })

function disk(): QueueDocAdapter & { docs: Map<string, string> } {
	const docs = new Map<string, string>()
	return {
		docs,
		read: async (id) => docs.get(id) ?? null,
		put: async (id, t) => { docs.set(id, t) },
		remove: async (id) => { docs.delete(id) },
		list: async (p) => [...docs.keys()].filter((k) => k.startsWith(p)).sort(),
	}
}

function rig(d: ReturnType<typeof disk>, resume: (item: QueueItem) => Promise<AttemptResult>) {
	const store = createQueueStore({ eoa: EOA, doc: d, codec: base64JsonCodec() })
	const q = createSendQueue({ store, peer: PEER, resume, persistConfirmed: async () => true, heartbeatMs: 30_000, retryDelaysMs: [0, 0, 0] })
	return q
}

describe('unknown POST result is not posted again automatically', () => {
	it('an unknown result is not re-posted by a kick, the heartbeat or a reload', async () => {
		const d = disk()
		let posts = 0
		const q = rig(d, async () => { posts += 1; return { kind: 'unknown' } })
		await q.enqueue(mk('u-1'))
		await q.run('u-1', async () => { posts += 1; return { kind: 'unknown' } }, { inline: true })
		expect(posts).toBe(1)
		q.kick('load')
		q.kick('heartbeat')
		await flush()
		expect(posts).toBe(1)
		q.dispose()
		const reloaded = rig(d, async () => { posts += 1; return { kind: 'sent', persisted: false } })
		await reloaded.load()
		reloaded.kick('load')
		await flush()
		expect(posts).toBe(1)
		reloaded.dispose()
	})

	it('a manual retry posts the unknown item once, with the same sendId', async () => {
		const d = disk()
		const seen: string[] = []
		const q = rig(d, async () => ({ kind: 'unknown' }))
		await q.enqueue(mk('u-2'))
		await q.run('u-2', async (item) => { seen.push(item.sendId); return { kind: 'unknown' } }, { inline: true })
		// the user's Retry is a second run() of the same sendId (a manual attempt, not an automatic one)
		await q.run('u-2', async (item) => { seen.push(item.sendId); return { kind: 'sent', persisted: false } })
		expect(seen).toEqual(['u-2', 'u-2'])
		q.dispose()
	})

	it('a clearly not-sent failure is still retried automatically (regression)', async () => {
		const d = disk()
		let posts = 0
		const q = rig(d, async () => { posts += 1; return { kind: 'sent', persisted: false } })
		await q.enqueue(mk('f-1'))
		await q.run('f-1', async () => { posts += 1; return { kind: 'failed' } }, { inline: true })
		q.kick('load')
		await flush()
		expect(posts).toBeGreaterThan(1)
		q.dispose()
	})

	it('a confirmed send is removed from the queue and never marked unknown', async () => {
		const d = disk()
		const q = rig(d, async () => ({ kind: 'sent', persisted: true }))
		await q.enqueue(mk('ok-1'))
		await q.run('ok-1', async () => ({ kind: 'sent', persisted: true }), { inline: true })
		expect(q.has('ok-1')).toBe(false)
		expect([...d.docs.keys()].length).toBe(0)
		q.dispose()
	})

	it('two sends in flight: the unknown one is not posted again, the failed one is retried', async () => {
		const d = disk()
		const seen: string[] = []
		const q = rig(d, async (item) => { seen.push(item.sendId); return { kind: 'sent', persisted: true } })
		await q.enqueue(mk('a-1'))
		await q.enqueue(mk('b-1'))
		await Promise.all([
			q.run('a-1', async () => ({ kind: 'unknown' }), { inline: true }),
			q.run('b-1', async () => ({ kind: 'failed' }), { inline: true }),
		])
		expect(q.stateOf('a-1')).toBe('unknown')
		expect(q.stateOf('b-1')).toBe('failed')
		q.kick('load')
		await flush()
		expect(seen).toEqual(['b-1'])
		expect(q.has('a-1')).toBe(true)
		expect(q.has('b-1')).toBe(false)
		q.dispose()
	})
})
