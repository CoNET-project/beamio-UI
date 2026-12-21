/**
 * @jest-environment node
 */
// The page's write queue of the draft book (chatDraftStore.ts): shared by the chat instances of one page, closed when the page leaves,
// and holding no key at module scope. The stores that use it are made by the chat page exactly as before.
import * as fs from 'fs'
import * as path from 'path'
import { base64JsonCodec, createDraftStore, createDraftWriteQueue, draftDocId, type DraftDocAdapter } from './chatDraftStore'
import type { DraftRecord } from './chatDraftState'

const EOA = '0xDEF0000000000000000000000000000000000031'
const PEER_A = '0xaaa0000000000000000000000000000000000001'
const PEER_B = '0xbbb0000000000000000000000000000000000002'
const EOA_A = '0xAAA0000000000000000000000000000000000041'
const EOA_B = '0xBBB0000000000000000000000000000000000042'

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

describe('switching accounts: the old account never reaches the new account\'s document', () => {
	it('the old queue is closed, its work after the switch touches nothing, and the new account is not blocked by it', async () => {
		const idA = draftDocId(EOA_A)
		const idB = draftDocId(EOA_B)
		const docs = new Map<string, string>()
		const touched: { op: 'read' | 'put'; id: string }[] = []
		// the first write of account A never returns (it stays in flight); the next write of A waits behind it in A's queue
		let holdFirstAPut = true
		let releaseHeldA: () => void = () => undefined
		const heldA = new Promise<void>(resolve => { releaseHeldA = resolve })
		const adapter: DraftDocAdapter = {
			read: async id => { touched.push({ op: 'read', id }); await tick(); return docs.has(id) ? (docs.get(id) as string) : null },
			put: async (id, text) => {
				touched.push({ op: 'put', id })
				if (id === idA && holdFirstAPut) { holdFirstAPut = false; await heldA }
				docs.set(id, text)
			},
		}
		const codec = base64JsonCodec()
		// account A on this page: its own queue and store
		const queueA = createDraftWriteQueue()
		const storeA = createDraftStore({ eoa: EOA_A, doc: adapter, codec, queue: queueA })
		const firstA = storeA.saveSlot(PEER_A, 'draft', rec('A first'))
		const queuedA = storeA.saveSlot(PEER_A, 'draft', { ...rec('A queued'), v: 2 }) // a later version replaces the first one
		// switch to account B: the page releases A's queue and makes a new one for B (index.tsx: useMemo keyed by the account)
		queueA.releaseSoon()
		await tick()
		await tick()
		const mark = touched.length
		const queueB = createDraftWriteQueue()
		const storeB = createDraftStore({ eoa: EOA_B, doc: adapter, codec, queue: queueB })
		// B is not blocked by A's held write
		const bDone = storeB.saveSlot(PEER_B, 'draft', rec('B draft'))
		const blocked = new Promise<'blocked'>(resolve => setTimeout(() => resolve('blocked'), 1000))
		await expect(Promise.race([bDone.then(() => 'written' as const), blocked])).resolves.toBe('written')
		// A's store used after the switch: skipped, no read, no write, nothing in B's document
		await expect(storeA.saveSlot(PEER_A, 'draft', rec('A after switch'))).resolves.toBeUndefined()
		expect(await storeA.load()).toEqual({})
		expect(touched.slice(mark).every(t => t.id === idB)).toBe(true)
		// release A's held write: A's queued write (queued before the switch) lands in A's document only
		releaseHeldA()
		await firstA
		await queuedA
		const book = (id: string) => (JSON.parse(Buffer.from(docs.get(id) as string, 'base64').toString()) as { book: Record<string, { draft?: { text?: string } }> }).book
		const bookA = book(idA)
		const bookB = book(idB)
		expect(bookA[PEER_A.toLowerCase()]?.draft?.text).toBe('A queued')
		expect(JSON.stringify(bookA)).not.toContain('A after switch')
		expect(Object.keys(bookB)).toEqual([PEER_B.toLowerCase()])
		expect(bookB[PEER_B.toLowerCase()]?.draft?.text).toBe('B draft')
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
