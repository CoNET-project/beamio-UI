/**
 * @jest-environment node
 */
/**
 * U-5 (new cases only): the native-record landing of an onboarding save (J55/J56; D, DESIGN-D-r1 section 2).
 *
 * Shell persistInitRecord of account A while the native side holds a record of ANOTHER account B: inside the onboarding scope of A the native record does
 * not refuse the save (the page copy is written); outside the scope the same save is refused and nothing is written. The native bridge is replaced by
 * a probe read that returns B's record; page store, scope and refusal floor are production code.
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
jest.mock('./shellContext', () => ({ isShellContext: () => true }))
jest.mock('./shellRecordStore', () => ({
	...jest.requireActual('./shellRecordStore'),
	// the native probe read: absent, or the message set by a case (the shell_record_* family maps to an unavailable reason)
	shellRecordRead: async (o: { probe?: boolean }) => {
		if (o?.probe && mockNativeProbeError) throw new Error(mockNativeProbeError)
		return mockNativeRecord ? { status: 'ok' } : { status: 'absent' }
	},
	shellRecordAsWalletRecord: () => mockNativeRecord,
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
let mockNativeProbeError: string | null = null
let mockNativeRecord: Record<string, unknown> | null = null

// jsdom has no TextEncoder and beamio.ts uses one at load time: the polyfill is set before beamio is required (in beforeAll)
const nodeUtil = require('util')
Object.assign(globalThis, { TextEncoder: nodeUtil.TextEncoder, TextDecoder: nodeUtil.TextDecoder })



const PHRASE_A = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
const A = '0x9858effd232b4033e47d90003d41ec34ecaeda94'
// the public Hardhat test phrase and its first account: the other account B that the native side holds
const PHRASE_B = 'test test test test test test test test test test test junk'
const B = '0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266'

let persistInitRecord: (temp: Record<string, unknown>) => Promise<void>
let runOnboardingWriteScope: <T>(owner: string | null, run: () => Promise<T>) => Promise<T>
beforeAll(() => {
	const { webcrypto } = require('crypto')
	if (!(globalThis as { crypto?: { subtle?: unknown } }).crypto?.subtle) Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true })
	persistInitRecord = require('./beamio').persistInitRecord
	runOnboardingWriteScope = require('./onboardingWriteScope').runOnboardingWriteScope
}, 60_000)

beforeEach(() => {
	mockDocs.clear()
	mockNativeProbeError = null
	mockNativeRecord = { mnemonicPhrase: PHRASE_B, profiles: [{ keyID: B }] }
})

const RECORD_A = () => ({ mnemonicPhrase: PHRASE_A, profiles: [{ keyID: A }] })

describe('U-5: onboarding save of A while the native side holds the record of B', () => {
	it('inside the onboarding scope of A: the native record of B does not refuse, the page copy of A is written', async () => {
		await runOnboardingWriteScope(A, () => persistInitRecord(RECORD_A()))
		expect(mockDocs.size).toBe(1)
		const written = parseInitRaw([...mockDocs.values()][0].title) as { mnemonicPhrase?: string; profiles?: Array<{ keyID?: string }> }
		expect(written.profiles?.[0]?.keyID).toBe(A)
		expect(written.mnemonicPhrase).toBe(PHRASE_A)
	})

	it('control: outside any onboarding scope the same save is refused and nothing is written', async () => {
		await expect(persistInitRecord(RECORD_A())).rejects.toThrow('page_record_overwrite_refused')
		expect(mockDocs.size).toBe(0)
	})

	it('control: inside the scope of another owner (B) the save of A is refused too', async () => {
		await expect(runOnboardingWriteScope(B, () => persistInitRecord(RECORD_A()))).rejects.toThrow('page_record_overwrite_refused')
		expect(mockDocs.size).toBe(0)
	})
})
