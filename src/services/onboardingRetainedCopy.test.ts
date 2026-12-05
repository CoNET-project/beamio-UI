/**
 * D stage 3, F2/F5 (DESIGN-D-r1-addendum-pwa-android §三 F5; REVIEW-D-r2 §一 F2, §三 F5, §六 test 6): the wallet-retained copy.
 *
 * An onboarding save that would replace a locked copy of the same owner first keeps the original bytes in a new local document named
 * wallet-retained-<owner>-<UTC>. These cases pin the name (never a wallet record or chat document), the copy (byte-equal, still locked),
 * the refusal when the copy is not locked or the name is taken (nothing is written), and that the retained document is not picked up
 * by the wallet or chat enumerations.
 *
 * The locked record is a fixture: openWalletForStartup is replaced for records carrying the test marker, so no passcode session is needed.
 * Everything else (the PouchDB stand-in with its 409 conflicts, the byte-equal read-back, the classifier) is the production code.
 */
import { encodeInitRaw } from './initRecordCodec'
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
let retainedDocIdFor: (owner: string, at?: Date) => string
let retainLockedPageCopy: (raw: string, owner: string) => Promise<string>
beforeAll(() => {
	const beamio = require('./beamio')
	retainedDocIdFor = beamio.retainedDocIdFor
	retainLockedPageCopy = beamio.retainLockedPageCopy
}, 60_000)

const OWNER = `0x${'c3'.repeat(20)}`
const LOCKED_RAW = encodeInitRaw({ profiles: [{ keyID: OWNER }], __testLocked: true })
const PLAIN_RAW = encodeInitRaw({ profiles: [{ keyID: OWNER }], mnemonicPhrase: 'x' })
const FIXED = new Date('2026-12-05T01:55:00.123Z')
const FIXED_ID = `wallet-retained-${OWNER}-20261205T015500123Z`

beforeEach(() => {
	mockDocs.clear()
	jest.useFakeTimers()
	jest.setSystemTime(FIXED)
})
afterEach(() => {
	jest.useRealTimers()
})

describe('F2: the retained document name', () => {
	it('is wallet-retained-<owner>-<UTC digits>, the owner lowercased', () => {
		expect(retainedDocIdFor(OWNER.toUpperCase().replace('0X', '0x'), FIXED)).toBe(FIXED_ID)
	})

	it('differs for two instants (a second copy never takes the first name)', () => {
		expect(retainedDocIdFor(OWNER, FIXED)).not.toBe(retainedDocIdFor(OWNER, new Date(FIXED.getTime() + 1)))
	})

	it('is neither a wallet record group, an owner route, nor a chat document', () => {
		const id = retainedDocIdFor(OWNER, FIXED)
		expect(id.startsWith('wallet-init-')).toBe(false)
		expect(id).not.toBe(groupDocId(OWNER))
		expect(id).not.toBe(ownerRouteDocId(OWNER))
		expect(id.startsWith('wallet-owner-route-v1:')).toBe(false)
		expect(CHAT_AUX_DOC_ID.test(id)).toBe(false)
	})
})

describe('F-1 (J73): a retained copy with the same bytes is reused, never saved twice', () => {
	it('an existing copy of this owner with the same bytes is returned, and nothing is written', async () => {
		const EARLIER = `wallet-retained-${OWNER}-20261204T000000000Z`
		mockDocs.set(EARLIER, { title: LOCKED_RAW, rev: '1-a' })
		const id = await retainLockedPageCopy(LOCKED_RAW, OWNER)
		expect(id).toBe(EARLIER)
		expect([...mockDocs.keys()]).toEqual([EARLIER])
	})

	it('a copy with other bytes is not reused: a new copy is saved beside it', async () => {
		const EARLIER = `wallet-retained-${OWNER}-20261204T000000000Z`
		mockDocs.set(EARLIER, { title: 'other-locked-bytes', rev: '1-a' })
		expect(await retainLockedPageCopy(LOCKED_RAW, OWNER)).toBe(FIXED_ID)
		expect(mockDocs.get(EARLIER)?.title).toBe('other-locked-bytes')
		expect(mockDocs.get(FIXED_ID)?.title).toBe(LOCKED_RAW)
	})

	it('a copy of another owner with the same bytes is not reused', async () => {
		const OTHER = `0x${'d4'.repeat(20)}`
		mockDocs.set(`wallet-retained-${OTHER}-20261204T000000000Z`, { title: LOCKED_RAW, rev: '1-a' })
		expect(await retainLockedPageCopy(LOCKED_RAW, OWNER)).toBe(FIXED_ID)
	})

	it('a failed listing is a failed retention: nothing is written', async () => {
		mockFailListing = true
		try {
			await expect(retainLockedPageCopy(LOCKED_RAW, OWNER)).rejects.toThrow('page_idb_retain_failed')
		} finally {
			mockFailListing = false
		}
		expect(mockDocs.size).toBe(0)
	})
})

describe('U-6: the retained copy is outside every reset and enumeration prefix', () => {
	it('no reset prefix of the chat or the wallet matches a retained name (both unsent modes)', () => {
		const id = retainedDocIdFor(OWNER, FIXED)
		for (const includeUnsent of [false, true]) {
			for (const prefix of resetPrefixes(includeUnsent)) expect(id.startsWith(prefix)).toBe(false)
		}
		expect(id.startsWith('wallet-init-')).toBe(false)
	})
})

describe('F2: retainLockedPageCopy', () => {
	it('copies the locked bytes to a new document and leaves the source untouched', async () => {
		mockDocs.set('wallet-init-' + OWNER, { title: LOCKED_RAW, rev: '3-a' })
		const id = await retainLockedPageCopy(LOCKED_RAW, OWNER)
		expect(id).toBe(FIXED_ID)
		expect(mockDocs.get(id)?.title).toBe(LOCKED_RAW)
		expect(mockDocs.get('wallet-init-' + OWNER)).toEqual({ title: LOCKED_RAW, rev: '3-a' })
	})

	it('refuses a copy that is not locked, and writes nothing', async () => {
		await expect(retainLockedPageCopy(PLAIN_RAW, OWNER)).rejects.toThrow('page_idb_retain_failed')
		expect(mockDocs.size).toBe(0)
	})

	it('refuses when the retained name is already taken: the existing copy is not overwritten', async () => {
		mockDocs.set(FIXED_ID, { title: 'earlier-retained', rev: '1-z' })
		await expect(retainLockedPageCopy(LOCKED_RAW, OWNER)).rejects.toThrow('page_idb_retain_failed')
		expect(mockDocs.get(FIXED_ID)).toEqual({ title: 'earlier-retained', rev: '1-z' })
	})
})
