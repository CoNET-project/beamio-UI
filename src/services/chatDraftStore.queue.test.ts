/**
 * @jest-environment node
 */
// The page's write queue of the draft book (chatDraftStore.ts): shared by the chat instances of one page, closed when the page leaves,
// and holding no key at module scope. The stores that use it are made by the chat page exactly as before.
import * as fs from 'fs'
import * as path from 'path'
import { base64JsonCodec, createDraftStore, createDraftWriteQueue, type DraftDocAdapter } from './chatDraftStore'
import type { DraftRecord } from './chatDraftState'

const EOA = '0xDEF0000000000000000000000000000000000031'
const PEER_A = '0xaaa0000000000000000000000000000000000001'
const PEER_B = '0xbbb0000000000000000000000000000000000002'

const tick = () => new Promise<void>(resolve => setTimeout(resolve, 0))
const never = () => new Promise<never>(() => undefined)

/** a document whose read and write both wait a macrotask: unqueued read-modify-write cycles interleave and one entry is lost */
function slowDoc() {
	const docs = new Map<string, string>()
	const reads = { n: 0 }
	const adapter: DraftDocAdapter = {
		read: async id => { reads.n += 1; await tick(); return docs.has(id) ? (docs.get(id) as string) : null },
		put: async (id, text) => { await tick(); docs.set(id, text) },
		remove: async id => { await tick(); docs.delete(id) },
	}
	return { docs, reads, adapter }
}

const rec = (text: string): DraftRecord => ({ v: 1, sendId: `s-${text}`, text, createdAt: 1, updatedAt: 1, phase: 'draft' })

describe('page write queue of the draft book', () => {
	it('keeps the drafts of both chat instances of one page when they save at the same time', async () => {
		const { adapter } = slowDoc()
		// one page, one queue: the hidden call host and the thread on screen both make their store with it
		const pageQueue = createDraftWriteQueue()
		const hostStore = createDraftStore({ eoa: EOA, doc: adapter, codec: base64JsonCodec(), queue: pageQueue })
		const threadStore = createDraftStore({ eoa: EOA, doc: adapter, codec: base64JsonCodec(), queue: pageQueue })
		await Promise.all([
			hostStore.saveSlot(PEER_A, 'draft', rec('draft for A')),
			threadStore.saveSlot(PEER_B, 'draft', rec('draft for B')),
		])
		const loaded = await threadStore.load()
		expect(loaded[PEER_A.toLowerCase()]?.draft?.text).toBe('draft for A')
		expect(loaded[PEER_B.toLowerCase()]?.draft?.text).toBe('draft for B')
	})

	it('a closed queue writes nothing and reads nothing: after the page left, no draft of this account is touched', async () => {
		const { docs, reads, adapter } = slowDoc()
		const queue = createDraftWriteQueue()
		const store = createDraftStore({ eoa: EOA, doc: adapter, codec: base64JsonCodec(), queue })
		await store.saveSlot(PEER_A, 'draft', rec('before leaving'))
		const before = docs.size + [...docs.values()].join('').length
		const readsBefore = reads.n
		queue.releaseSoon()
		await tick()
		await tick()
		await expect(store.saveSlot(PEER_A, 'draft', rec('after leaving'))).resolves.toBeUndefined()
		await expect(store.removeSlot(PEER_A, 'draft')).resolves.toBeUndefined()
		expect(await store.load()).toEqual({})
		expect(reads.n).toBe(readsBefore)
		expect(docs.size + [...docs.values()].join('').length).toBe(before)
		expect([...docs.values()].join('')).not.toContain('after leaving')
	})

	it('keep() cancels a scheduled release (React StrictMode runs the effect cleanup and setup again at once)', async () => {
		const { adapter } = slowDoc()
		const queue = createDraftWriteQueue()
		const store = createDraftStore({ eoa: EOA, doc: adapter, codec: base64JsonCodec(), queue })
		queue.releaseSoon()
		queue.keep()
		await tick()
		await tick()
		await store.saveSlot(PEER_A, 'draft', rec('still here'))
		expect((await store.load())[PEER_A.toLowerCase()]?.draft?.text).toBe('still here')
	})

	it('a new page is not blocked by a write of the page it replaced that never finishes (its own queue)', async () => {
		const { docs, adapter } = slowDoc()
		// the old page is gone with a write in flight that never returns
		const oldQueue = createDraftWriteQueue()
		void oldQueue.run(never, undefined)
		oldQueue.releaseSoon()
		// the new page makes its own queue and store for the same account
		const newStore = createDraftStore({ eoa: EOA, doc: adapter, codec: base64JsonCodec(), queue: createDraftWriteQueue() })
		const done = newStore.saveSlot(PEER_B, 'draft', rec('new page'))
		const blocked = new Promise<'blocked'>(resolve => setTimeout(() => resolve('blocked'), 1000))
		await expect(Promise.race([done.then(() => 'written' as const), blocked])).resolves.toBe('written')
		// the draft really reached the book: a queue that skipped the write would also "finish"
		const stored = JSON.parse(Buffer.from([...docs.values()][0], 'base64').toString()) as { book: Record<string, { draft?: { text?: string } }> }
		expect(stored.book[PEER_B.toLowerCase()]?.draft?.text).toBe('new page')
	})
})

describe('no key is held at module scope', () => {
	const read = (rel: string) => fs.readFileSync(path.join(__dirname, rel), 'utf8')

	it('the queue and the stores keep no Map, Set or key in module scope', () => {
		for (const rel of ['chatDraftStore.ts', 'chatDocStores.ts']) {
			const src = read(rel)
			expect(src).not.toMatch(/^(export\s+)?(const|let|var)\s+\w+\s*=\s*new (Map|Set|WeakMap|WeakSet)/m)
			expect(src).not.toMatch(/^(export\s+)?(const|let|var)\s+[^\n]*(privateKey|keyBytes)/m)
		}
	})

	it('index.tsx makes one queue per account inside the page and hands it to the chat instances', () => {
		const src = read('../pages/chat/index.tsx')
		expect(src).toContain('const draftWriteQueue = useMemo(() => createDraftWriteQueue(), [chatAccount])')
		expect(src).toContain('draftWriteQueue={draftWriteQueue}')
		expect(src).not.toMatch(/^(export\s+)?(const|let|var)\s+[^\n]*(privateKey|draftWriteQueue)/m)
	})
})
