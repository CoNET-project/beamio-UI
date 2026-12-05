/**
 * U-2 (new cases only): the shell persistInitRecord with a locked page record of the same owner. D stage 3, F2 (retain, then replace as absent).
 *
 * Shell path (isShellContext = true): inside the onboarding scope of the owner, a locked page copy is kept aside first and the record is then
 * written; outside the scope, or for a page record that is unreadable for another reason, the save throws page_idb_unknown and writes nothing;
 * when the document's bytes change between the retention and the write, the save throws page_idb_target_changed.
 * The native bridge is replaced by an absent record (probe read null) and a no-op shell copy sync; the page store, the retention and the
 * replace-as-absent rule are the production code.
 */
import { encodeInitRaw, parseInitRaw } from './initRecordCodec'
import { groupDocId, ownerRouteDocId } from './walletRecordGroups'
import { CHAT_AUX_DOC_ID, resetPrefixes } from './chatAuxDocs'

jest.mock('pouchdb', () => ({
	__esModule: true,
	default: () => ({
		get: async (docId: string) => {
			const doc = mockDocs.get(docId)
			if (doc === undefined) throw Object.assign(new Error('missing'), { status: 404, name: 'not_found' })
			return { _id: docId, _rev: doc.rev, title: doc.title }
		},
		put: async (doc: { _id: string; title: string; _rev?: string }) => {
			const cur = mockDocs.get(doc._id)
			// a put without a revision on an existing document, or with a stale revision, is a conflict (PouchDB 409)
			if ((cur && doc._rev !== cur.rev) || (!cur && doc._rev)) throw Object.assign(new Error('conflict'), { status: 409, name: 'conflict' })
			const rev = `${(Number(cur?.rev.split('-')[0]) || 0) + 1}-x`
			mockDocs.set(doc._id, { title: doc.title, rev })
			if (doc._id.startsWith('wallet-retained-')) mockAfterRetainedPut?.()
			return { ok: true, rev }
		},
		// the prefix listing (listDocIds: startkey..endkey); mockFailListing makes it fail, to pin the refusal
			allDocs: async (o: { startkey?: string; endkey?: string } = {}) => {
				if (mockFailListing) throw Object.assign(new Error('synthetic_list_failure'), { status: 500 })
				return { rows: [...mockDocs.keys()].filter((k) => k >= (o.startkey ?? '') && k <= (o.endkey ?? '￿')).sort().map((id) => ({ id })) }
			},
			remove: async () => ({ ok: true }),
		close: async () => undefined,
	}),
}))
jest.mock('./shellContext', () => ({ isShellContext: () => true }))
jest.mock('./shellRecordStore', () => ({
	...jest.requireActual('./shellRecordStore'),
	shellRecordRead: async () => null,
	shellRecordAsWalletRecord: () => null,
	buildShellRecordWriteCommand: () => ({}),
	shellRecordWrite: async () => ({ ok: true }),
}))
jest.mock('./idbBlobCompat', () => ({ ...jest.requireActual('./idbBlobCompat'), idbBlobCompatReady: async () => 'ok' }))
jest.mock('@/services/argon2WorkerBridge', () => ({ argon2idAsync: async () => new Uint8Array(32) }))
jest.mock('@/services/beamioTagWorkerBridge', () => ({ searchBeamioTagRemote: async () => null }))
// a fixture record carries the marker below and reads as locked (a wrapped copy with no passcode session); every other record is read as before
jest.mock('./passcode/walletVault', () => {
	const actual = jest.requireActual('./passcode/walletVault')
	return {
		...actual,
		openWalletForStartup: async (stores: unknown, data: { __testLocked?: boolean }) =>
			data?.__testLocked ? { status: 'locked' } : actual.openWalletForStartup(stores, data),
	}
})

/** The in-memory document store behind the PouchDB stand-in (docId → title and revision) */
const mockDocs = new Map<string, { title: string; rev: string }>()
let mockFailListing = false
/** runs right after the retained copy is stored (the window between the retention and the write) */
let mockAfterRetainedPut: (() => void) | null = null

// jsdom has no TextEncoder and beamio.ts uses one at load time: the polyfill is set before beamio is required (in beforeAll)
const nodeUtil = require('util')
Object.assign(globalThis, { TextEncoder: nodeUtil.TextEncoder, TextDecoder: nodeUtil.TextDecoder })
let runOnboardingWriteScope: <T>(owner: string | null, run: () => Promise<T>) => Promise<T>
let persistInitRecord: (temp: Record<string, unknown>) => Promise<void>
beforeAll(() => {
	const beamio = require('./beamio')
	persistInitRecord = beamio.persistInitRecord
	runOnboardingWriteScope = require('./onboardingWriteScope').runOnboardingWriteScope
}, 60_000)


const A = '0x9858effd232b4033e47d90003d41ec34ecaeda94'
const B = `0x${'b2'.repeat(20)}`
const A_LOCKED = encodeInitRaw({ profiles: [{ keyID: A }], __testLocked: true })
const retainedKeys = (): string[] => [...mockDocs.keys()].filter((k) => k.startsWith('wallet-retained-'))

beforeEach(() => {
	mockDocs.clear()
	mockAfterRetainedPut = null
})

describe('U-2: shell persistInitRecord with a locked page record of the same owner', () => {
	it('inside the onboarding scope of the owner: the locked copy is retained byte for byte, then the record replaces it', async () => {
		mockDocs.set(groupDocId(A), { title: A_LOCKED, rev: '4-a' })
		await runOnboardingWriteScope(A, () => persistInitRecord({ profiles: [{ keyID: A }] }))
		const retained = retainedKeys()
		expect(retained).toHaveLength(1)
		expect(mockDocs.get(retained[0])!.title).toBe(A_LOCKED)
		expect(mockDocs.get(groupDocId(A))!.title).not.toBe(A_LOCKED)
		expect(mockDocs.get(groupDocId(A))!.rev).not.toBe('4-a')
	})

	it('outside any onboarding scope: page_idb_unknown, no copy, the locked record untouched', async () => {
		mockDocs.set(groupDocId(A), { title: A_LOCKED, rev: '4-a' })
		await expect(persistInitRecord({ profiles: [{ keyID: A }], })).rejects.toThrow('page_idb_unknown')
		expect(retainedKeys()).toEqual([])
		expect(mockDocs.get(groupDocId(A))).toEqual({ title: A_LOCKED, rev: '4-a' })
	})

	it('inside the onboarding scope of another owner: page_idb_unknown, nothing written', async () => {
		mockDocs.set(groupDocId(A), { title: A_LOCKED, rev: '4-a' })
		await expect(runOnboardingWriteScope(B, () => persistInitRecord({ profiles: [{ keyID: A }], }))).rejects.toThrow('page_idb_unknown')
		expect(retainedKeys()).toEqual([])
		expect(mockDocs.get(groupDocId(A))).toEqual({ title: A_LOCKED, rev: '4-a' })
	})

	it('a page record that is not locked but unreadable (not on the retention path): page_idb_unknown even inside the scope', async () => {
		mockDocs.set(groupDocId(A), { title: 'not-a-record', rev: '2-a' })
		await expect(runOnboardingWriteScope(A, () => persistInitRecord({ profiles: [{ keyID: A }], }))).rejects.toThrow('page_idb_unknown')
		expect(retainedKeys()).toEqual([])
		expect(mockDocs.get(groupDocId(A))).toEqual({ title: 'not-a-record', rev: '2-a' })
	})

	it('the page document changes between the retention and the write: page_idb_target_changed, the record is not written over the new bytes', async () => {
		mockDocs.set(groupDocId(A), { title: A_LOCKED, rev: '4-a' })
		const CHANGED = encodeInitRaw({ profiles: [{ keyID: A }], __testLocked: true, changed: 1 })
		mockAfterRetainedPut = () => mockDocs.set(groupDocId(A), { title: CHANGED, rev: '5-b' })
		await expect(runOnboardingWriteScope(A, () => persistInitRecord({ profiles: [{ keyID: A }] }))).rejects.toThrow('page_idb_target_changed')
		expect(mockDocs.get(groupDocId(A))).toEqual({ title: CHANGED, rev: '5-b' })
	})
})
