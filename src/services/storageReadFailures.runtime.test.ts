/**
 * @jest-environment node
 */
/**
 * run-time simulation of the browser storage failures on the real storage read, with the PouchDB store replaced by a
 * fake. Open failure, read error and a read that never answers. Each must be a non-absent answer. SYNTHETIC; no network, no chain.
 */
const mockPouch = jest.fn()
jest.mock('pouchdb', () => ({ __esModule: true, default: (...args: unknown[]) => mockPouch(...args) }))
// argon2idAsync must not run in these tests (the PBKDF2 stand-in is removed). The bridge module cannot load in jest (import.meta),
// so it stays mocked, but a call fails closed. A test that needs the v3 KDF injects it with setMnemonicKdfForTest.
jest.mock('@/services/argon2WorkerBridge', () => ({
	argon2idAsync: () => {
		throw new Error('argon2idAsync must not run in this test: inject the v3 KDF with setMnemonicKdfForTest')
	},
}))
jest.mock('@/services/beamioTagWorkerBridge', () => ({ searchBeamioTagRemote: jest.fn() }))

// eslint-disable-next-line @typescript-eslint/no-var-requires
const beamio = require('./beamio') as typeof import('./beamio')
// eslint-disable-next-line @typescript-eslint/no-var-requires
const blobCompat = require('./idbBlobCompat') as typeof import('./idbBlobCompat')
// eslint-disable-next-line @typescript-eslint/no-var-requires
const judgement = require('./accountJudgement') as typeof import('./accountJudgement')
const previousIndexedDB = (globalThis as typeof globalThis & { indexedDB?: IDBFactory }).indexedDB

function idbWithLateProbeOpen() {
	const events: string[] = []
	const database = {
		objectStoreNames: { contains: () => true },
		close: () => events.push('probe closed'),
		transaction: () => { throw new Error('the delayed probe must not write after its deadline') },
	}
	const idb = {
		open(name: string) {
			const request: Record<string, unknown> = { result: database }
			events.push(`open ${name}`)
			setTimeout(() => {
				events.push('probe open success')
				;(request.onsuccess as (() => void) | undefined)?.()
			}, 2_100)
			return request
		},
		deleteDatabase(name: string) {
			const request: Record<string, unknown> = {}
			events.push(`delete ${name}`)
			setTimeout(() => (request.onsuccess as (() => void) | undefined)?.(), 0)
			return request
		},
	}
	return { idb: idb as unknown as IDBFactory, events }
}

describe('storage read failures on the real read path', () => {
	beforeEach(() => {
		mockPouch.mockReset()
		blobCompat.resetIdbBlobCompatForTests()
	})

	afterEach(() => {
		blobCompat.resetIdbBlobCompatForTests()
		if (previousIndexedDB) (globalThis as typeof globalThis & { indexedDB?: IDBFactory }).indexedDB = previousIndexedDB
		else delete (globalThis as typeof globalThis & { indexedDB?: IDBFactory }).indexedDB
		jest.useRealTimers()
	})

	it('open failure: the store cannot be opened, so the read reports unavailable, and the account is undetermined', async () => {
		mockPouch.mockImplementation(() => {
			throw new Error('IndexedDB open failed (simulated)')
		})
		const result = await beamio.checkStorageWithStatus({ probe: true })
		expect(result.status).toBe('unavailable')
		expect(judgement.judgeBrowser(judgement.idbSignalOf(result as any))).toEqual({ account: 'undetermined', action: 'retry' })
	})

	it('read error: the store opens but the read fails (not a missing document), so the read reports unavailable', async () => {
		mockPouch.mockImplementation(() => ({
			get: async () => {
				throw Object.assign(new Error('read failed (simulated)'), { status: 500, name: 'unknown_error' })
			},
		}))
		const result = await beamio.checkStorageWithStatus({ probe: true })
		expect(result.status).toBe('unavailable')
		expect(judgement.judgeBrowser(judgement.idbSignalOf(result as any))).toEqual({ account: 'undetermined', action: 'retry' })
	})

	it('a read that never answers: the timed read gives no record, so it is never a confirmed empty store', async () => {
		mockPouch.mockImplementation(() => ({ get: () => new Promise(() => undefined) }))
		const timed = await beamio.checkStorageWithTimeout(20)
		expect(timed).toBeNull()
	})

	it('a missing init document is the only confirmed empty store (the control case)', async () => {
		mockPouch.mockImplementation(() => ({
			get: async () => {
				throw Object.assign(new Error('missing'), { status: 404, name: 'not_found' })
			},
		}))
		const result = await beamio.checkStorageWithStatus({ probe: true })
		expect(result.status).toBe('empty')
	})

	it('a probe open succeeding after its deadline still reaches the authoritative Pouch 404, and deletes only its probe DB', async () => {
		jest.useFakeTimers()
		const controlled = idbWithLateProbeOpen()
		;(globalThis as typeof globalThis & { indexedDB?: IDBFactory }).indexedDB = controlled.idb
		const get = jest.fn(async () => { throw Object.assign(new Error('missing'), { status: 404, name: 'not_found' }) })
		const put = jest.fn()
		mockPouch.mockImplementation(() => ({ get, put }))

		const pending = beamio.checkStorageWithStatus({ probe: true })
		jest.advanceTimersByTime(2_100)
		const result = await pending
		jest.advanceTimersByTime(1)

		expect(result.status).toBe('empty')
		// activeDoc probes the existing route first, then the wallet record is read through the same PouchDB instance.
		expect(get).toHaveBeenCalledTimes(2)
		expect(put).not.toHaveBeenCalled()
		expect(controlled.events).toContain('probe open success')
		expect(controlled.events).toContain('probe closed')
		expect(controlled.events).toContain('delete beamio-idb-blob-probe-v1')
	})

	it('a probe open timing out before a Pouch 500 remains unavailable, never empty, and does not write', async () => {
		jest.useFakeTimers()
		const controlled = idbWithLateProbeOpen()
		;(globalThis as typeof globalThis & { indexedDB?: IDBFactory }).indexedDB = controlled.idb
		const get = jest.fn(async () => { throw Object.assign(new Error('read failed'), { status: 500, name: 'unknown_error' }) })
		const put = jest.fn()
		mockPouch.mockImplementation(() => ({ get, put }))

		const pending = beamio.checkStorageWithStatus({ probe: true })
		jest.advanceTimersByTime(2_100)
		const result = await pending

		expect(result.status).toBe('unavailable')
		expect(get).toHaveBeenCalledTimes(1)
		expect(put).not.toHaveBeenCalled()
		expect(controlled.events).toContain('probe open success')
	})
})
