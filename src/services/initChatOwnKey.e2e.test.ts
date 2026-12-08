/**
 * @jest-environment node
 */
/**
 * D305 p3d (J854 三): the end-to-end path of the own PGP key, initChat -> initBeamioPGPKeys (browser path), with the real blob read
 * (ownPgpBlob.ts, walletCore.ts, pgpBlob.ts), the real strict text decode and the real OpenPGP check. Only the RPC is a stub,
 * the node list is fixed, the worker is a spy.
 * Case 1: a backup that is not valid UTF-8 is an unknown read: nothing is written, no key is made, no rotation.
 * Case 2: valid UTF-8 that is not a private key is invalid_private and rotates silently (rotateOwnPgp === true).
 * Case 3: a chain armor that is not valid UTF-8 is an undecodable answer (unknown): nothing is written, no rotation.
 * SYNTHETIC values only: a synthetic account key, a synthetic EOA, synthetic armor and a stub RPC.
 */
import { ethers } from 'ethers'

if (!(globalThis as { crypto?: unknown }).crypto) Object.defineProperty(globalThis, 'crypto', { value: require('crypto').webcrypto, configurable: true })

const mockRunPageFirstOpen = jest.fn(async (_request: unknown, _sign: unknown) => ({ status: 'registering', keyID: 'K-NEW' }))
const mockNodeList = [{ domain: 'node-1.synth', armoredPublicKey: 'ARM-1' }]

jest.mock('@/workers/appDaemon/client', () => ({}))
jest.mock('@/workers/beamioTag/client', () => ({}))
jest.mock('@/services/chatMediaWorkerBridge', () => ({}))
jest.mock('@/services/argon2WorkerBridge', () => ({}))
jest.mock('@/services/chatWorkerBridge', () => ({
	runPageFirstOpen: (request: unknown, sign: unknown) => mockRunPageFirstOpen(request, sign),
	boundAccountOfActiveClient: () => null, // no live client bound to any account: the start is not a re-start
}))
jest.mock('./coNETNodeRead', () => ({ ...jest.requireActual('./coNETNodeRead'), loadCoNETNodesOutcome: async () => ({ ok: true, nodes: mockNodeList }) }))

const KEY_HEX = '11'.repeat(32)
const PRIVATE_KEY_ARMOR = '0x' + KEY_HEX
const PASSWORD = '0x' + KEY_HEX // the canonical legacy password form (walletCore legacyPasswordForms)
const EOA = new ethers.Wallet(PRIVATE_KEY_ARMOR).address
const PUB_ARMOR = '-----BEGIN PGP PUBLIC KEY BLOCK-----\nPUBSYNTH\n-----END PGP PUBLIC KEY BLOCK-----'
const ROUTE_ARMOR = '-----BEGIN PGP PUBLIC KEY BLOCK-----\nROUTESYNTH\n-----END PGP PUBLIC KEY BLOCK-----'
const ABI = [
	'function searchKey(address to) view returns (string userPgpKeyID, string userPublicKeyArmored, string routePgpKeyID, string routePublicKeyArmored, bool routeOnline)',
	'function getEncryptedPrivateKey() view returns (string)',
]
const iface = new ethers.Interface(ABI)
const SEARCH_SELECTOR = iface.getFunction('searchKey')!.selector
const BLOB_SELECTOR = iface.getFunction('getEncryptedPrivateKey')!.selector

/** A legacy backup (base64 of IV || AES-GCM, key SHA-256(password)) over raw bytes, so a non-text plaintext can be sealed. */
async function sealLegacy(bytes: Uint8Array): Promise<string> {
	const keyBytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(Buffer.from(PASSWORD, 'utf8'))))
	const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'AES-GCM' }, false, ['encrypt'])
	const iv = crypto.getRandomValues(new Uint8Array(12))
	const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes))
	const raw = new Uint8Array(12 + ct.length)
	raw.set(iv, 0)
	raw.set(ct, 12)
	return Buffer.from(raw).toString('base64')
}

/**
 * A stub CONET RPC: a record for the account (its public armor as given, base64), and the given backup.
 * Every write path is recorded, and nothing is sent.
 */
function makeProvider(blob: string, publicArmorB64: string = Buffer.from(PUB_ARMOR).toString('base64')) {
	const writes: string[] = []
	const provider = {
		provider: null,
		resolveName: async (name: string) => name,
		_getConnection: () => ({ url: 'https://rpc-synth.invalid' }),
		send: async (method: string) => {
			if (method === 'eth_chainId') return '0x36ca6' // 224422
			writes.push(method)
			throw new Error('unexpected ' + method)
		},
		call: async (tx: { data?: string }) => {
			const selector = String(tx.data ?? '').slice(0, 10)
			if (selector === SEARCH_SELECTOR) {
				return iface.encodeFunctionResult('searchKey', [
					'uid',
					publicArmorB64,
					'rid',
					Buffer.from(ROUTE_ARMOR).toString('base64'),
					true,
				])
			}
			if (selector === BLOB_SELECTOR) return iface.encodeFunctionResult('getEncryptedPrivateKey', [blob])
			throw new Error('unexpected call ' + selector)
		},
	}
	return { provider, writes }
}

type ChatModule = typeof import('./chat')
type GlobalsModule = typeof import('@/utils/globals')

/** Loads chat.ts and the globals in one isolated registry, with the stub RPC, and starts the chat once (the browser path). */
async function startChat(blob: string, publicArmorB64?: string) {
	const { provider, writes } = makeProvider(blob, publicArmorB64)
	let chat: ChatModule | undefined
	let globals: GlobalsModule | undefined
	jest.isolateModules(() => {
		jest.doMock('@/utils/constants', () => ({ ...jest.requireActual('@/utils/constants'), conetDepinProvider: provider }))
		globals = require('@/utils/globals')
		chat = require('./chat')
	})
	const profile = { privateKeyArmor: PRIVATE_KEY_ARMOR, keyID: '', chatManager: undefined }
	globals!.setCoNET_Data({ profiles: [profile] } as unknown as Parameters<GlobalsModule['setCoNET_Data']>[0])
	const setGossip = jest.fn()
	const setProfiles = jest.fn()
	const setAllNodes = jest.fn()
	const newMessage = jest.fn()
	await chat!.initChat(setProfiles, setAllNodes, setGossip, false, newMessage)
	return { writes, setGossip, setAllNodes }
}

describe('initChat -> initBeamioPGPKeys: the own PGP backup, end to end (J854 三, J840)', () => {
	const realFetch = (globalThis as { fetch?: unknown }).fetch
	let fetchMock: jest.Mock
	let timerSpy: jest.SpyInstance | undefined

	beforeEach(() => {
		mockRunPageFirstOpen.mockClear()
		// CRA resets mock implementations before each test (resetMocks), so the answer is set here, not in the mock's definition.
		mockRunPageFirstOpen.mockResolvedValue({ status: 'registering', keyID: 'K-NEW' })
		fetchMock = jest.fn(async () => ({ ok: false, status: 500, json: async () => ({}) }))
		;(globalThis as { fetch?: unknown }).fetch = fetchMock
		// The retry of a failed start is a long timer: it is swallowed here, so nothing runs after the test. The retry is not what is judged.
		const realSetTimeout = globalThis.setTimeout
		timerSpy = jest.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number, ...rest: unknown[]) => {
			if ((ms ?? 0) >= 1000) return 0 as unknown as ReturnType<typeof setTimeout>
			return realSetTimeout(fn, ms, ...rest)
		}) as unknown as typeof setTimeout)
	})

	afterEach(() => {
		timerSpy?.mockRestore()
		;(globalThis as { fetch?: unknown }).fetch = realFetch
	})

	it('case 1: a backup that is not valid UTF-8 is an unknown read: nothing is written, no key is made, no rotation', async () => {
		const blob = await sealLegacy(new Uint8Array([0xc3, 0x28]))
		const { writes, setGossip } = await startChat(blob)
		// The page never asks the worker (no key made, no rotation), never sends a transaction, and never posts the registration.
		expect(mockRunPageFirstOpen).not.toHaveBeenCalled()
		expect(writes).toEqual([])
		expect(fetchMock.mock.calls.filter((c) => String(c[0]).includes('regiestChatRoute'))).toHaveLength(0)
		expect(setGossip).toHaveBeenLastCalledWith(false)
	})

	it('case 2: valid UTF-8 that is not a private key is invalid_private and rotates silently (rotateOwnPgp is true)', async () => {
		const blob = await sealLegacy(new Uint8Array(Buffer.from('not a key', 'utf8')))
		const { writes } = await startChat(blob)
		expect(mockRunPageFirstOpen).toHaveBeenCalledTimes(1)
		const request = mockRunPageFirstOpen.mock.calls[0][0] as { rotateOwnPgp?: unknown; eoa?: string }
		expect(request.rotateOwnPgp).toBe(true)
		expect(request.eoa).toBe(EOA)
		expect(writes).toEqual([])
		expect(fetchMock.mock.calls.filter((c) => String(c[0]).includes('regiestChatRoute'))).toHaveLength(0)
	})

	it('case 3: a chain armor that is not valid UTF-8 is an undecodable answer (unknown): nothing is written, no rotation, even with a valid backup', async () => {
		// The backup itself is valid (case 2 would rotate on it). Only the chain armor is bad, so the strict lookup is the only thing that stops the start.
		const blob = await sealLegacy(new Uint8Array(Buffer.from('not a key', 'utf8')))
		const { writes, setGossip } = await startChat(blob, Buffer.from([0xc3, 0x28]).toString('base64'))
		expect(mockRunPageFirstOpen).not.toHaveBeenCalled()
		expect(writes).toEqual([])
		expect(fetchMock.mock.calls.filter((c) => String(c[0]).includes('regiestChatRoute'))).toHaveLength(0)
		expect(setGossip).toHaveBeenLastCalledWith(false)
	})
})
