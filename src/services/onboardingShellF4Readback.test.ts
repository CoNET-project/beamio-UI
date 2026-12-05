/**
 * @jest-environment node
 */
/**
 * U-4 (new cases only): the F4 read-back in persistAndVerifyLocalWallet (D F4, DESIGN-D-r1 section 3 F4).
 *
 * Shell, inside the onboarding scope: when the native probe read after the save is unavailable for a reason on ONBOARDING_PASSABLE_UNAVAILABLE and the
 * page copy just written reads back as this owner's valid record of the same phrase, the check passes (nothing is written by the check).
 * A reason off the whitelist, or a scope outside onboarding, still refuses. The whitelist itself is pinned by onboardingWriteScope.test.ts.
 * The native bridge is replaced (probe read absent, or a throw whose message maps to the reason); page store, scope and read-back are production code.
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
		return { status: 'absent' }
	},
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
let mockNativeProbeError: string | null = null
/** runs right after the retained copy is stored (the window between the retention and the write) */

// jsdom has no TextEncoder and beamio.ts uses one at load time: the polyfill is set before beamio is required (in beforeAll)
const nodeUtil = require('util')
Object.assign(globalThis, { TextEncoder: nodeUtil.TextEncoder, TextDecoder: nodeUtil.TextDecoder })
let runOnboardingWriteScope: <T>(owner: string | null, run: () => Promise<T>) => Promise<T>



const PHRASE_A = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
const A = '0x9858effd232b4033e47d90003d41ec34ecaeda94' // the address of PHRASE_A (the read-back derives it)

let mod: Record<string, any>
let globals: Record<string, any>
beforeAll(() => {
	// ethers (the mnemonic derivation of the read-back) needs the Node webcrypto in this jsdom realm, set before beamio is required
	const { webcrypto } = require('crypto')
	if (!(globalThis as { crypto?: { subtle?: unknown } }).crypto?.subtle) Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true })
	globals = require('@/utils/globals')
	mod = require('./beamio')
	runOnboardingWriteScope = require('./onboardingWriteScope').runOnboardingWriteScope
}, 60_000)

beforeEach(() => {
	mockDocs.clear()
	mockNativeProbeError = null
	globals.setCoNET_Data({ mnemonicPhrase: PHRASE_A, isReady: true, profiles: [{ keyID: A }] })
})

/** the save as LoadingPage runs it: inside the restore write window (the page write gate is otherwise closed), in or out of the onboarding scope */
const verify = async (scoped: boolean) => {
	mod.allowRestoreWrite()
	try {
		return await (scoped ? runOnboardingWriteScope(A, () => mod.persistAndVerifyLocalWallet()) : mod.persistAndVerifyLocalWallet())
	} finally {
		mod.endRestoreWriteWindow()
	}
}

describe('U-4: F4 read-back with the native read unavailable', () => {
	for (const msg of ['shell_record_not_ready_bounded', 'shell_record_not_ready_persistent', 'shell_record_not_ready']) {
		it(`passable reason (${msg}) inside the onboarding scope: the own valid page copy lets the check through`, async () => {
			mockNativeProbeError = msg
			const loaded = await verify(true)
			expect(loaded.mnemonicPhrase).toBe(PHRASE_A)
			expect(loaded.profiles?.[0]?.keyID).toBe(A)
		})
	}

	it('a reason off the whitelist (native_locked) still refuses', async () => {
		mockNativeProbeError = 'shell_record_locked'
		await expect(verify(true)).rejects.toThrow('re-read failed: unavailable:native_locked')
	})

	it('the same passable reason outside the onboarding scope still refuses', async () => {
		mockNativeProbeError = 'shell_record_not_ready_bounded'
		await expect(verify(false)).rejects.toThrow('re-read failed: unavailable:native_not_ready_bounded')
	})
})
