/**
 * @jest-environment node
 */
// 0.53.75: a queue record written by the keyless codec (base64 JSON) before the page had its key armor stays readable when the page
// reads with the AES codec (read-only fallback; the next write uses the current codec). A record that neither codec opens is still
// "unreadable": it stays on disk and is never deleted. The unreadable state has no retry button; the load_failed state keeps it.
import { ethers } from 'ethers'
import { createChatDocStores } from './chatDocStores'
import { createSendQueue, type QueueDocAdapter, type QueueItem } from './sendQueue'
import { loadQueueChecked } from './sendFlow'
import { queueCodecFor } from './sendQueueCodec'

if (!(globalThis as { crypto?: { subtle?: unknown } }).crypto?.subtle) {
	// eslint-disable-next-line @typescript-eslint/no-var-requires
	;(globalThis as unknown as { crypto: unknown }).crypto = require('crypto').webcrypto
}

const EOA = '0xaaaa000000000000000000000000000000000001'
const PEER = '0xbbbb000000000000000000000000000000000002'
const KEY = `0x${'33'.repeat(32)}`
const tick = async () => { for (let i = 0; i < 80; i++) await new Promise((r) => setImmediate(r)) }
const docIdOf = (sendId: string) => `chat-queue-v1:${EOA}:${sendId}`

function memoryDoc() {
	const docs = new Map<string, string>()
	const doc: QueueDocAdapter = {
		read: async (id) => docs.get(id) ?? null,
		put: async (id, text) => void docs.set(id, text),
		remove: async (id) => void docs.delete(id),
		list: async (p) => [...docs.keys()].filter((k) => k.startsWith(p)).sort(),
	}
	return { docs, doc }
}

const item = (sendId: string, extra: Partial<QueueItem> = {}): QueueItem => ({ v: 1, sendId, peer: PEER, text: 'synthetic text', createdAt: 1, queuedAt: 2, ...extra })
/** the keyless record as 0.53.74 and earlier wrote it: base64 of the JSON, no key */
const base64Record = (value: unknown) => Buffer.from(JSON.stringify(value), 'utf8').toString('base64')
const aesRecord = async (value: unknown) => queueCodecFor(KEY).encode(JSON.stringify(value))

function queueFor(doc: QueueDocAdapter, privateKey: string | undefined, nativeShell: boolean) {
	const stores = createChatDocStores({ eoa: EOA, privateKey, nativeShell, doc })!
	const resumed: string[] = []
	const queue = createSendQueue({
		store: stores.queueStore,
		peer: PEER,
		resume: async (i) => { resumed.push(i.sendId); return { kind: 'awaiting', persisted: true } },
		persistConfirmed: async () => true,
		heartbeatMs: 0,
		retryDelaysMs: [],
	})
	return { stores, queue, resumed }
}

describe('a queue record the keyed page can read only with the keyless codec', () => {
	it('(a) a base64 record with receipt legacy_empty is read, then settled and removed without a new post', async () => {
		const { docs, doc } = memoryDoc()
		const id = docIdOf('s-legacy')
		const original = base64Record({ item: item('s-legacy', { receipt: 'legacy_empty' }) })
		docs.set(id, original)
		const { stores, queue, resumed } = queueFor(doc, KEY, false)
		const r = await loadQueueChecked(queue, stores.queueStore)
		expect([r.problem, r.unreadable, r.items.map((i) => i.sendId)]).toEqual([null, 0, ['s-legacy']])
		queue.kick('load')
		await tick()
		expect(docs.has(id)).toBe(false)
		expect(resumed).toEqual([])
		queue.dispose()
	})

	it('(b) a base64 record that was never accepted is read and sent again; a write rewrites it with the keyed codec, the read never does', async () => {
		const { docs, doc } = memoryDoc()
		const id = docIdOf('s-open')
		const original = base64Record({ item: item('s-open') })
		docs.set(id, original)
		const { stores, queue, resumed } = queueFor(doc, KEY, false)
		const r = await loadQueueChecked(queue, stores.queueStore)
		expect([r.problem, r.items.map((i) => i.sendId)]).toEqual([null, ['s-open']])
		expect(docs.get(id)).toBe(original) // reading does not rewrite
		queue.kick('load')
		await tick()
		expect(resumed).toEqual(['s-open'])
		await queue.recordArmor('s-open', 'armor-synthetic', ethers.keccak256(ethers.toUtf8Bytes('armor-synthetic')))
		const rewritten = docs.get(id)!
		expect(rewritten).not.toBe(original)
		expect(rewritten).toContain('.') // AES-GCM form: iv.cipher
		expect(await queueCodecFor(undefined).decode(rewritten)).toBeNull() // no longer keyless
		const back = await stores.queueStore.get('s-open')
		expect(back?.sendId).toBe('s-open')
		expect(back?.armor).toBe('armor-synthetic')
		queue.dispose()
	})

	it('(c) an AES record is NOT read by the keyless page: it stays unreadable and on disk', async () => {
		const { docs, doc } = memoryDoc()
		const id = docIdOf('s-sealed')
		const sealed = await aesRecord({ item: item('s-sealed') })
		docs.set(id, sealed)
		const { stores, queue } = queueFor(doc, undefined, true)
		const r = await loadQueueChecked(queue, stores.queueStore)
		expect([r.problem, r.unreadable, r.items]).toEqual(['unreadable', 1, []])
		expect(docs.get(id)).toBe(sealed)
		queue.dispose()
	})

	it('(d) damaged, wrong-version, foreign-id and non-text records stay unreadable under both codecs and are never deleted', async () => {
		const { docs, doc } = memoryDoc()
		const bad: Record<string, string> = {
			[docIdOf('junk')]: 'not a sealed record',
			[docIdOf('v2')]: base64Record({ item: item('v2', { v: 2 as unknown as 1 }) }),
			[docIdOf('mismatch')]: base64Record({ item: item('someone-else') }),
			[docIdOf('text')]: base64Record({ item: { ...item('text'), text: 42 } }),
			[docIdOf('no-item')]: base64Record({ notItem: true }),
		}
		for (const [k, v] of Object.entries(bad)) docs.set(k, v)
		const { stores, queue } = queueFor(doc, KEY, false)
		const r = await loadQueueChecked(queue, stores.queueStore)
		expect([r.problem, r.unreadable, r.items]).toEqual(['unreadable', 5, []])
		for (const [k, v] of Object.entries(bad)) expect(docs.get(k)).toBe(v)
		queue.dispose()
	})

	it('(e) the page has no retry button for an unreadable queue and keeps it for a failed read (source check)', () => {
		// eslint-disable-next-line @typescript-eslint/no-var-requires
		const src: string = require('fs').readFileSync(require('path').join(__dirname, '../pages/chat/chat.tsx'), 'utf8')
		const start = src.indexOf('{queueProblem && (')
		const block = src.slice(start, src.indexOf('{chatError && (', start))
		expect(start).toBeGreaterThan(0)
		expect(block).toContain('data-testid="send-queue-problem"')
		expect(block).toContain("tu('chat.send.queue_unreadable')")
		expect(block).toContain("queueProblem === 'load_failed' && (")
		expect(block).toContain("tu('chat.send.queue_retry')")
		expect(block).not.toContain('text-amber-200')
		expect(block).toContain('border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800')
		// the retry button sits inside the load_failed guard only
		const guard = block.indexOf("queueProblem === 'load_failed' && (")
		expect(block.indexOf("tu('chat.send.queue_retry')")).toBeGreaterThan(guard)
	})
})
