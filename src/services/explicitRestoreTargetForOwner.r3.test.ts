/**
 * R3 (PM 2026-12-05, J41 / D3 附加条件): the explicit restore's empty base is narrowed.
 * A record of this owner that reads here, or a record that names no owner, is never an empty base (never taken over);
 * only another owner's readable record, or one this version cannot read, is an empty base, and only on the canonical group.
 * schema_newer and kcv_mismatch are not decidable inside the init record (no version marker): a known residual risk.
 * The function under test is read-only: every case counts the put and remove calls (both must stay 0), and every stored document keeps its exact bytes.
 */
import { encodeInitRaw } from './initRecordCodec'
import { groupDocId, ownerRouteDocId } from './walletRecordGroups'

jest.mock('pouchdb', () => ({
	__esModule: true,
	default: () => ({
		get: async (docId: string) => {
			const doc = mockDocs.get(docId)
			if (doc === undefined) throw Object.assign(new Error('missing'), { status: 404, name: 'not_found' })
			return { _id: docId, _rev: '1-x', title: doc }
		},
		// a write is counted and applied to the store, so a write made by the decision would change the bytes as well as the count
		put: async (doc: { _id: string; title: string }) => {
			mockWrites.put += 1
			mockDocs.set(doc._id, doc.title)
			return { ok: true }
		},
		remove: async (doc: { _id: string }) => {
			mockWrites.remove += 1
			mockDocs.delete(doc._id)
			return { ok: true }
		},
		close: async () => undefined,
	}),
}))
jest.mock('./idbBlobCompat', () => ({ ...jest.requireActual('./idbBlobCompat'), idbBlobCompatReady: async () => 'ok' }))
// beamio.ts imports the argon2 worker bridge, which uses import.meta (not parsable by Jest); this test never derives a key
jest.mock('@/services/argon2WorkerBridge', () => ({ argon2idAsync: async () => new Uint8Array(32) }))
// the tag search worker bridge is another import.meta worker module that beamio.ts loads; this test never searches a tag
jest.mock('@/services/beamioTagWorkerBridge', () => ({ searchBeamioTagRemote: async () => null }))

// the in-memory document store behind the PouchDB stand-in (docId → title)
const mockDocs = new Map<string, string>()
// the write calls the PouchDB stand-in received (the decision must make none)
const mockWrites = { put: 0, remove: 0 }

// jsdom has no TextEncoder and beamio.ts uses one at load time: the polyfill is set before beamio is required (in beforeAll)
const nodeUtil = require('util')
Object.assign(globalThis, { TextEncoder: nodeUtil.TextEncoder, TextDecoder: nodeUtil.TextDecoder })
let explicitRestoreTargetForOwner: (owner: string) => Promise<{ target: string; treatAsEmpty: boolean }>
beforeAll(() => {
	explicitRestoreTargetForOwner = require('./beamio').explicitRestoreTargetForOwner
}, 60_000)

const OWNER = `0x${'a1'.repeat(20)}`
const OTHER = `0x${'b2'.repeat(20)}`
const CANONICAL = groupDocId(OWNER)
const record = (owner: string) => ({ profiles: [{ keyID: owner }], secret: 'stored-secret' })
const routeTo = (doc: string) => JSON.stringify({ v: 1, eoa: OWNER, doc })
const snapshot = () => new Map(mockDocs)

beforeEach(() => {
	mockDocs.clear()
	mockWrites.put = 0
	mockWrites.remove = 0
})

/** The decision wrote nothing (no put, no remove) and every stored document keeps its exact bytes. */
const expectReadOnly = (before: Map<string, string>) => {
	expect(mockWrites).toEqual({ put: 0, remove: 0 })
	expect(snapshot()).toEqual(before)
}

describe('R3: the owner\'s own or unnamed record is never an empty base', () => {
	it('an absent record: the canonical group, not an empty base', async () => {
		const before = snapshot()
		await expect(explicitRestoreTargetForOwner(OWNER)).resolves.toEqual({ target: CANONICAL, treatAsEmpty: false })
		expectReadOnly(before)
	})

	it('this owner\'s readable record on the canonical group: kept, not emptied', async () => {
		mockDocs.set(CANONICAL, encodeInitRaw(record(OWNER)))
		const before = snapshot()
		await expect(explicitRestoreTargetForOwner(OWNER)).resolves.toEqual({ target: CANONICAL, treatAsEmpty: false })
		expectReadOnly(before)
	})

	it('this owner\'s readable record on the routed base doc (init): kept on its own target, not emptied', async () => {
		mockDocs.set(ownerRouteDocId(OWNER), routeTo('init'))
		mockDocs.set('init', encodeInitRaw(record(OWNER)))
		const before = snapshot()
		await expect(explicitRestoreTargetForOwner(OWNER)).resolves.toEqual({ target: 'init', treatAsEmpty: false })
		expectReadOnly(before)
	})

	it('a readable record that names no owner on the canonical group: never emptied', async () => {
		mockDocs.set(CANONICAL, encodeInitRaw({ profiles: [], secret: 'stored-secret' }))
		const before = snapshot()
		await expect(explicitRestoreTargetForOwner(OWNER)).resolves.toEqual({ target: CANONICAL, treatAsEmpty: false })
		expectReadOnly(before)
	})
})

describe('R3: only another owner\'s or an unreadable record is an empty base, on the canonical group', () => {
	it('another owner\'s readable record on the canonical group: the empty base, the write goes to the canonical group', async () => {
		mockDocs.set(CANONICAL, encodeInitRaw(record(OTHER)))
		const before = snapshot()
		await expect(explicitRestoreTargetForOwner(OWNER)).resolves.toEqual({ target: CANONICAL, treatAsEmpty: true })
		// the other owner's group document keeps its exact bytes: nothing is written by the decision
		expect(snapshot().get(CANONICAL)).toBe(before.get(CANONICAL))
		expectReadOnly(before)
	})

	it('an unreadable record on the canonical group: the empty base', async () => {
		mockDocs.set(CANONICAL, 'not-a-record!!')
		const before = snapshot()
		await expect(explicitRestoreTargetForOwner(OWNER)).resolves.toEqual({ target: CANONICAL, treatAsEmpty: true })
		expectReadOnly(before)
	})

	it('the routed base doc holds another owner, the canonical group holds this owner: canonical is used, not emptied', async () => {
		mockDocs.set(ownerRouteDocId(OWNER), routeTo('init'))
		mockDocs.set('init', encodeInitRaw(record(OTHER)))
		mockDocs.set(CANONICAL, encodeInitRaw(record(OWNER)))
		const before = snapshot()
		await expect(explicitRestoreTargetForOwner(OWNER)).resolves.toEqual({ target: CANONICAL, treatAsEmpty: false })
		expectReadOnly(before)
	})

	it('the routed base doc holds another owner and the canonical group is absent: canonical, no empty base needed', async () => {
		mockDocs.set(ownerRouteDocId(OWNER), routeTo('init'))
		mockDocs.set('init', encodeInitRaw(record(OTHER)))
		const before = snapshot()
		await expect(explicitRestoreTargetForOwner(OWNER)).resolves.toEqual({ target: CANONICAL, treatAsEmpty: false })
		expectReadOnly(before)
	})

	it('the routed base doc holds another owner and the canonical group holds another owner: the empty base on canonical; both documents keep their bytes', async () => {
		mockDocs.set(ownerRouteDocId(OWNER), routeTo('init'))
		mockDocs.set('init', encodeInitRaw(record(OTHER)))
		mockDocs.set(CANONICAL, encodeInitRaw({ profiles: [{ keyID: OTHER }], secret: 'other-secret' }))
		const before = snapshot()
		await expect(explicitRestoreTargetForOwner(OWNER)).resolves.toEqual({ target: CANONICAL, treatAsEmpty: true })
		expect(snapshot().get('init')).toBe(before.get('init'))
		expect(snapshot().get(CANONICAL)).toBe(before.get(CANONICAL))
		expectReadOnly(before)
	})
})

describe('R3: a route target that cannot be read is not emptied itself; the canonical group is judged instead', () => {
	it('the route target is unreadable and the canonical group is absent: canonical, not an empty base', async () => {
		mockDocs.set(ownerRouteDocId(OWNER), routeTo('init'))
		mockDocs.set('init', 'not-a-record!!')
		const before = snapshot()
		await expect(explicitRestoreTargetForOwner(OWNER)).resolves.toEqual({ target: CANONICAL, treatAsEmpty: false })
		expect(snapshot().get('init')).toBe(before.get('init'))
		expectReadOnly(before)
	})

	it('the route target is unreadable and the canonical group holds this owner: canonical, not emptied', async () => {
		mockDocs.set(ownerRouteDocId(OWNER), routeTo('init'))
		mockDocs.set('init', 'not-a-record!!')
		mockDocs.set(CANONICAL, encodeInitRaw(record(OWNER)))
		const before = snapshot()
		await expect(explicitRestoreTargetForOwner(OWNER)).resolves.toEqual({ target: CANONICAL, treatAsEmpty: false })
		expectReadOnly(before)
	})

	it('the route target is unreadable and the canonical group holds another owner: canonical is the empty base', async () => {
		mockDocs.set(ownerRouteDocId(OWNER), routeTo('init'))
		mockDocs.set('init', 'not-a-record!!')
		mockDocs.set(CANONICAL, encodeInitRaw(record(OTHER)))
		const before = snapshot()
		await expect(explicitRestoreTargetForOwner(OWNER)).resolves.toEqual({ target: CANONICAL, treatAsEmpty: true })
		expect(snapshot().get('init')).toBe(before.get('init'))
		expectReadOnly(before)
	})
})
