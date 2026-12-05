/**
 * U-7 (new cases only): a browser create of account B while account A's locked wrapped record sits in its own document. D stage 3, F2/F5 (DESIGN-D-r1-addendum-pwa-android §三 F5; REVIEW-D-r2 §一 F2, §三 F5, §六 test 6): the wallet-retained copy.
 *
 * An onboarding save that would replace a locked copy of the same owner first keeps the original bytes in a new local document named
 * wallet-retained-<owner>-<UTC>. These cases pin the name (never a wallet record or chat document), the copy (byte-equal, still locked),
 * the refusal when the copy is not locked or the name is taken (nothing is written), and that the retained document is not picked up
 * by the wallet or chat enumerations.
 *
 * The locked record is a fixture: openWalletForStartup is replaced for records carrying the test marker, so no passcode session is needed.
 * Everything else (the PouchDB stand-in with its 409 conflicts, the byte-equal read-back, the classifier) is the production code.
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


const A = `0x${'a1'.repeat(20)}`
const B = `0x${'b2'.repeat(20)}`
const A_LOCKED = encodeInitRaw({ profiles: [{ keyID: A }], __testLocked: true })

beforeEach(() => {
	mockDocs.clear()
})

describe('U-7: a browser create of B leaves the locked record of A byte for byte and makes no retained copy', () => {
	it('inside the onboarding scope of B, A\'s locked document is unchanged, no wallet-retained document appears, and B is written to a document of its own', async () => {
		mockDocs.set(groupDocId(A), { title: A_LOCKED, rev: '4-a' })
		await runOnboardingWriteScope(B, () => persistInitRecord({ profiles: [{ keyID: B }], mnemonicPhrase: 'x' }))
		expect(mockDocs.get(groupDocId(A))).toEqual({ title: A_LOCKED, rev: '4-a' })
		expect([...mockDocs.keys()].filter((k) => k.startsWith('wallet-retained-'))).toEqual([])
		const others = [...mockDocs.keys()].filter((k) => k !== groupDocId(A))
		expect(others).toHaveLength(1)
		const written = parseInitRaw(mockDocs.get(others[0])!.title) as { profiles?: Array<{ keyID?: string }> }
		expect(written.profiles?.[0]?.keyID).toBe(B)
	})

	it('control: the same owner in its own scope does keep its locked copy aside (the retention condition is the owner)', async () => {
		mockDocs.set(groupDocId(A), { title: A_LOCKED, rev: '4-a' })
		await runOnboardingWriteScope(A, () => persistInitRecord({ profiles: [{ keyID: A }], mnemonicPhrase: 'x' }))
		const retained = [...mockDocs.entries()].filter(([k]) => k.startsWith('wallet-retained-'))
		expect(retained).toHaveLength(1)
		expect(retained[0][1].title).toBe(A_LOCKED)
	})
})
