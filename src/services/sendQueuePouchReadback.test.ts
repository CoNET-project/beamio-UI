/**
 * @jest-environment node
 *
 * P1 adapter check: the queue inspect is an independent read against a real
 * PouchDB LevelDB instance, including close/reopen and cleanup races.
 */
import { base64JsonCodec } from './chatDraftStore'
import { createQueueStore, queueDocId, type QueueDocAdapter, type QueueItem } from './sendQueue'

const PouchDB = (require('pouchdb').default ?? require('pouchdb')) as new (name: string, opts?: Record<string, unknown>) => any
const os = require('os') as typeof import('os')
const path = require('path') as typeof import('path')

const makeDbName = () => path.join(os.tmpdir(), `beamio-send-queue-readback-${process.pid}-${Math.random().toString(36).slice(2)}`)
const makeAdapter = (db: any): QueueDocAdapter => ({
	read: async (id) => {
		try {
			const doc = await db.get(id)
			return typeof doc.title === 'string' ? doc.title : null
		} catch (error) {
			if ((error as { status?: number }).status === 404) return null
			throw error
		}
	},
	put: async (id, text) => {
		let rev: string | undefined
		try { rev = (await db.get(id))._rev } catch (error) { if ((error as { status?: number }).status !== 404) throw error }
		await db.put({ _id: id, ...(rev ? { _rev: rev } : {}), title: text })
	},
	remove: async (id) => {
		try { await db.remove(await db.get(id)) } catch (error) { if ((error as { status?: number }).status !== 404) throw error }
	},
	list: async (prefix) => {
		const result = await db.allDocs({ startkey: prefix, endkey: `${prefix}\uffff` })
		return result.rows.map((row: { id: string }) => row.id)
	},
})

const item = (sendId: string): QueueItem => ({ v: 1, sendId, peer: '0xpeer', text: 'synthetic only', createdAt: 1, queuedAt: 1 })

describe('queue independent durable readback with a PouchDB LevelDB adapter', () => {
	it('writes once, independently reads the same sendId, and finds it again after closing and reopening PouchDB', async () => {
		const name = makeDbName()
		let db = new PouchDB(name, { auto_compaction: true })
		try {
			const store = createQueueStore({ eoa: '0xaaaa000000000000000000000000000000000001', doc: makeAdapter(db), codec: base64JsonCodec() })
			await store.put(item('persistent-send'))
			expect(await store.inspect('persistent-send')).toMatchObject({ kind: 'item', item: { sendId: 'persistent-send', text: 'synthetic only' } })
			await db.close()
			db = new PouchDB(name, { auto_compaction: true })
			const reopened = createQueueStore({ eoa: '0xaaaa000000000000000000000000000000000001', doc: makeAdapter(db), codec: base64JsonCodec() })
			expect(await reopened.inspect('persistent-send')).toMatchObject({ kind: 'item', item: { sendId: 'persistent-send' } })
		} finally {
			await db.destroy()
		}
	})

	it('a quick removal is ABSENT, a wrong decoded sendId is unreadable, and adapter failures remain errors', async () => {
		const db = new PouchDB(makeDbName(), { auto_compaction: true })
		try {
			const eoa = '0xaaaa000000000000000000000000000000000001'
			const adapter = makeAdapter(db)
			const store = createQueueStore({ eoa, doc: adapter, codec: base64JsonCodec() })
			await store.put(item('quick-cleanup'))
			await store.remove('quick-cleanup')
			expect(await store.inspect('quick-cleanup')).toEqual({ kind: 'absent' })
			expect(await store.inspect('never-written')).toEqual({ kind: 'absent' })
			await adapter.put(queueDocId(eoa, 'mismatched'), await base64JsonCodec().encode(JSON.stringify({ item: item('other-send') })))
			expect(await store.inspect('mismatched')).toEqual({ kind: 'unreadable' })
			const failing = createQueueStore({ eoa, doc: { ...adapter, read: async () => { throw new Error('synthetic_read_failure') } }, codec: base64JsonCodec() })
			await expect(failing.inspect('mismatched')).rejects.toThrow('synthetic_read_failure')
		} finally {
			await db.destroy()
		}
	})
})
