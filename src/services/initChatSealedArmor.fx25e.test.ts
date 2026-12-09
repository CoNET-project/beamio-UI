/**
 * @jest-environment node
 */
/**
 * D432 fx25e（#28）：initChat 守卫与其下游的签名钥经纯取值函数 getSigningPrivateKeyArmor 取得。
 * C1：对象槽（口令封装）账户，keyID 相符且派生缓存在 → 守卫放行，链上读取以派生钥的地址发出（继续）。
 * C2：同一对象槽，缓存缺失 → 守卫中止：不读链、不调工作线程、不发交易（不外发）。
 * C3：缓存为另一账户（keyID 不符）→ 同 C2，中止且不外发。
 * 合成数据：合成账户钥、合成包裹形对象、桩 RPC；替身模式沿用 initChatOwnKey.e2e.test.ts。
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
	boundAccountOfActiveClient: () => null,
}))
jest.mock('./coNETNodeRead', () => ({ ...jest.requireActual('./coNETNodeRead'), loadCoNETNodesOutcome: async () => ({ ok: true, nodes: mockNodeList }) }))

const KEY_HEX = '22'.repeat(32)
const PRIVATE_KEY_ARMOR = '0x' + KEY_HEX
const EOA = new ethers.Wallet(PRIVATE_KEY_ARMOR).address
const OTHER_EOA = '0x' + '5'.repeat(40)
const PUB_ARMOR = '-----BEGIN PGP PUBLIC KEY BLOCK-----\nPUBSYNTH2\n-----END PGP PUBLIC KEY BLOCK-----'
const ROUTE_ARMOR = '-----BEGIN PGP PUBLIC KEY BLOCK-----\nROUTESYNTH2\n-----END PGP PUBLIC KEY BLOCK-----'
const ABI = [
	'function searchKey(address to) view returns (string userPgpKeyID, string userPublicKeyArmored, string routePgpKeyID, string routePublicKeyArmored, bool routeOnline)',
	'function getEncryptedPrivateKey() view returns (string)',
]
const iface = new ethers.Interface(ABI)
const SEARCH_SELECTOR = iface.getFunction('searchKey')!.selector
const BLOB_SELECTOR = iface.getFunction('getEncryptedPrivateKey')!.selector

/** A synthetic wrap-shaped slot (the passcode record of the key): an object, never a key string. */
const sealedSlot = (eoa: string): Record<string, unknown> => ({ mode: 'passcode', v: 3, eoa, ct: 'SYNTH', iv: 'SYNTH', salt: 'SYNTH', kdf: 'SYNTH' })

/** A stub CONET RPC: it records every read by account and every write, and sends nothing. */
function makeProvider(calls: string[]) {
	return {
		provider: null,
		resolveName: async (name: string) => name,
		_getConnection: () => ({ url: 'https://rpc-synth.invalid' }),
		send: async (method: string) => {
			if (method === 'eth_chainId') return '0x36ca6' // 224422
			calls.push('send:' + method)
			throw new Error('unexpected ' + method)
		},
		call: async (tx: { data?: string }) => {
			const selector = String(tx.data ?? '').slice(0, 10)
			if (selector === SEARCH_SELECTOR) {
				const [addr] = iface.decodeFunctionData('searchKey', String(tx.data))
				calls.push('searchKey:' + String(addr).toLowerCase())
				return iface.encodeFunctionResult('searchKey', ['uid', Buffer.from(PUB_ARMOR).toString('base64'), 'rid', Buffer.from(ROUTE_ARMOR).toString('base64'), true])
			}
			if (selector === BLOB_SELECTOR) {
				calls.push('blob')
				return iface.encodeFunctionResult('getEncryptedPrivateKey', [''])
			}
			calls.push('call:' + selector)
			throw new Error('unexpected call ' + selector)
		},
	}
}

type ChatModule = typeof import('./chat')
type GlobalsModule = typeof import('@/utils/globals')
type DerivedModule = typeof import('./derivedSigningArmor')

/** Starts the chat once (browser path) on the given profile, with the derived cache as given. */
async function startChat(profile: Record<string, unknown>, cache: 'none' | 'for-eoa') {
	const calls: string[] = []
	const provider = makeProvider(calls)
	let chat: ChatModule | undefined
	let globals: GlobalsModule | undefined
	let derived: DerivedModule | undefined
	jest.isolateModules(() => {
		jest.doMock('@/utils/constants', () => ({ ...jest.requireActual('@/utils/constants'), conetDepinProvider: provider }))
		globals = require('@/utils/globals')
		chat = require('./chat')
		derived = require('./derivedSigningArmor')
	})
	if (cache === 'for-eoa') derived!.rememberDerivedSigningArmor(EOA, PRIVATE_KEY_ARMOR)
	globals!.setCoNET_Data({ profiles: [profile] } as unknown as Parameters<GlobalsModule['setCoNET_Data']>[0])
	const setGossip = jest.fn()
	await chat!.initChat(jest.fn(), jest.fn(), setGossip, false, jest.fn())
	return { calls, setGossip }
}

describe('initChat: the signing armor of a sealed slot comes from the pure getter (fx25e #28)', () => {
	const realFetch = (globalThis as { fetch?: unknown }).fetch
	let fetchMock: jest.Mock
	let timerSpy: jest.SpyInstance | undefined

	beforeEach(() => {
		mockRunPageFirstOpen.mockClear()
		mockRunPageFirstOpen.mockResolvedValue({ status: 'registering', keyID: 'K-NEW' })
		fetchMock = jest.fn(async () => ({ ok: false, status: 500, json: async () => ({}) }))
		;(globalThis as { fetch?: unknown }).fetch = fetchMock
		// a retry of a failed start is a long timer: swallowed here, so nothing runs after the test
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

	it('C1: sealed slot, keyID matches and the derived armor is held: the guard passes and the chain is read for the derived account (continues)', async () => {
		const { calls } = await startChat({ privateKeyArmor: sealedSlot(EOA), keyID: EOA, chatManager: undefined }, 'for-eoa')
		const readAccounts = calls.filter(c => c.startsWith('searchKey:')).map(c => c.slice('searchKey:'.length))
		expect(readAccounts).toContain(EOA.toLowerCase())
		expect(calls.filter(c => c.startsWith('send:'))).toEqual([])
	})

	it('C2: sealed slot, no derived armor held: the guard aborts; no chain read, no worker call, no transaction, no fetch (nothing is sent)', async () => {
		const { calls, setGossip } = await startChat({ privateKeyArmor: sealedSlot(EOA), keyID: EOA, chatManager: undefined }, 'none')
		expect(calls).toEqual([])
		expect(mockRunPageFirstOpen).not.toHaveBeenCalled()
		expect(fetchMock).not.toHaveBeenCalled()
		expect(setGossip).toHaveBeenLastCalledWith(false)
	})

	it('C4 (first open, fx25e #28): sealed slot, keyID matches, derived armor held, the chain holds no usable private key: the derived account is handed to the worker, nothing is sent', async () => {
		const { calls } = await startChat({ privateKeyArmor: sealedSlot(EOA), keyID: EOA, chatManager: undefined }, 'for-eoa')
		expect(mockRunPageFirstOpen).toHaveBeenCalled()
		const request = mockRunPageFirstOpen.mock.calls[0]?.[0] as { eoa?: string } | undefined
		expect(request?.eoa).toBe(EOA)
		expect(calls.filter(c => c.startsWith('send:'))).toEqual([])
	})

	it('C3: the held derived armor is for another account (keyID differs): the guard aborts and nothing is sent', async () => {
		const { calls, setGossip } = await startChat({ privateKeyArmor: sealedSlot(OTHER_EOA), keyID: OTHER_EOA, chatManager: undefined }, 'for-eoa')
		expect(calls).toEqual([])
		expect(mockRunPageFirstOpen).not.toHaveBeenCalled()
		expect(fetchMock).not.toHaveBeenCalled()
		expect(setGossip).toHaveBeenLastCalledWith(false)
	})
})
