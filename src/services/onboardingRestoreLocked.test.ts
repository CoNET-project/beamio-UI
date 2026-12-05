/**
 * @jest-environment node
 */
/**
 * F-1 (PWA review R3 §二 F-1, J62, J73, J74): the browser's "forgot passcode → restore the same account" path.
 *
 * The explicit restore (persistAndVerifyLocalWallet with explicitRecoveryOwnerOnly, inside the onboarding scope) finds this owner's
 * passcode-locked record stored. Before F-1 the write used that record as its base and threw vault_locked. Now the locked bytes are kept
 * first in a wallet-retained-<owner>-<UTC> document (byte-equal), the record is then written with an empty base, and nothing throws.
 *
 * Integration path: the real persistence code against an in-memory PouchDB stand-in. Only the lock state of a fixture record is stubbed
 * (openWalletForStartup reads the `__testLocked` marker), because a real passcode wrap needs the passcode session.
 * SYNTHETIC values only: the phrase is the well-known BIP-39 test vector.
 */
import { encodeInitRaw, parseInitRaw } from './initRecordCodec'
import { groupDocId } from './walletRecordGroups'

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
			if ((cur && doc._rev !== cur.rev) || (!cur && doc._rev)) throw Object.assign(new Error('conflict'), { status: 409, name: 'conflict' })
			const rev = `${(Number(cur?.rev.split('-')[0]) || 0) + 1}-x`
			mockDocs.set(doc._id, { title: doc.title, rev })
			return { ok: true, rev }
		},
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
jest.mock('./shellContext', () => ({ isShellContext: () => false }))
// a fixture record carrying the marker reads as locked (a passcode-wrapped copy with no session); every other record is read as before
jest.mock('./passcode/walletVault', () => {
	const actual = jest.requireActual('./passcode/walletVault')
	return {
		...actual,
		openWalletForStartup: async (stores: unknown, data: { __testLocked?: boolean }) =>
			data?.__testLocked ? { status: 'locked' } : actual.openWalletForStartup(stores, data),
	}
})

const mockDocs = new Map<string, { title: string; rev: string }>()
let mockFailListing = false

const nodeUtil = require('util')
Object.assign(globalThis, { TextEncoder: nodeUtil.TextEncoder, TextDecoder: nodeUtil.TextDecoder })

const PHRASE_A = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
// the EOA of PHRASE_A at m/44'/60'/0'/0/0 (the well-known test vector); the restore checks it against the phrase
const A = { keyID: '0x9858effd232b4033e47d90003d41ec34ecaeda94' }
const LOCKED_RAW = encodeInitRaw({ profiles: [{ keyID: A.keyID }], __testLocked: true })
const CANONICAL = groupDocId(A.keyID)

let mod: Record<string, any>
let globals: Record<string, any>
let runOnboardingWriteScope: <T>(owner: string | null, run: () => Promise<T>) => Promise<T>

beforeAll(() => {
	// ethers (the mnemonic's EOA, validMnemonicEoa) needs the Node webcrypto in this jsdom realm, as the chain suite sets it up
	const { webcrypto } = require('crypto')
	if (!(globalThis as { crypto?: { subtle?: unknown } }).crypto?.subtle) Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true })
	globals = require('@/utils/globals')
	mod = require('./beamio')
	runOnboardingWriteScope = require('./onboardingWriteScope').runOnboardingWriteScope
}, 60_000)

beforeEach(() => {
	mockDocs.clear()
	mockDocs.set(CANONICAL, { title: LOCKED_RAW, rev: '3-a' })
	globals.setCoNET_Data({ mnemonicPhrase: PHRASE_A, isReady: true, profiles: [{ ...A }] })
})

/** the explicit browser restore, as LoadingPage runs it: inside the restore write window and the onboarding scope of the owner */
const explicitRestore = async () => {
	mod.allowRestoreWrite()
	try {
		return await runOnboardingWriteScope(A.keyID, () => mod.persistAndVerifyLocalWallet(undefined, { explicitRecoveryOwnerOnly: true }))
	} finally {
		mod.endRestoreWriteWindow()
	}
}

describe('F-1: the browser explicit restore of the same account', () => {
	it('keeps the locked record byte for byte, then writes the restored record (no vault_locked)', async () => {
		await expect(explicitRestore()).resolves.toBeDefined()
		const retained = [...mockDocs.keys()].filter((k) => k.startsWith(`wallet-retained-${A.keyID}-`))
		expect(retained).toHaveLength(1)
		expect(mockDocs.get(retained[0])?.title).toBe(LOCKED_RAW)
		const written = parseInitRaw(mockDocs.get(CANONICAL)!.title) as Record<string, any>
		expect(written.__testLocked).toBeUndefined()
		expect(written.mnemonicPhrase).toBe(PHRASE_A)
		expect(written.profiles?.[0]?.keyID).toBe(A.keyID)
	})

	it('a second restore of the same account with the same locked bytes reuses the copy and saves no second copy', async () => {
		await explicitRestore()
		mockDocs.set(CANONICAL, { title: LOCKED_RAW, rev: '9-b' })
		await explicitRestore()
		const retained = [...mockDocs.keys()].filter((k) => k.startsWith(`wallet-retained-${A.keyID}-`))
		expect(retained).toHaveLength(1)
	})

	it('a failed retention aborts the restore: the locked record is left as it was', async () => {
		mockFailListing = true
		try {
			await expect(explicitRestore()).rejects.toThrow('page_idb_retain_failed') // R4-06: the retention itself fails, not some later vault_locked
		} finally {
			mockFailListing = false
		}
		expect(mockDocs.get(CANONICAL)).toEqual({ title: LOCKED_RAW, rev: '3-a' })
		expect([...mockDocs.keys()].filter((k) => k.startsWith('wallet-retained-'))).toHaveLength(0)
	})
})
