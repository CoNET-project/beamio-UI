/**
 * @jest-environment node
 */
const nodeUtil = require('node:util')
Object.assign(
	globalThis,
	{ TextEncoder: nodeUtil.TextEncoder, TextDecoder: nodeUtil.TextDecoder },
	require('node:stream/web'),
)
if (!(globalThis as { crypto?: { subtle?: unknown } }).crypto?.subtle) {
	;(globalThis as unknown as { crypto: unknown }).crypto = require('node:crypto').webcrypto
}

jest.unmock('ethers')
jest.unmock('@/utils/constants')
jest.unmock('@/services/coNETNodeRead')
jest.unmock('@/services/chat')
jest.unmock('@/services/chatNetworkGate')
jest.unmock('@/services/mailboxProbeSigning')
jest.unmock('@/services/ownMailboxForQuery')
jest.unmock('@conet.project/chat-sdk')

const deepStub = () => new Proxy({}, { get: (_t, k) => (k === '__esModule' ? true : jest.fn()) })
jest.mock('@/services/chatWorkerBridge', () => deepStub())
jest.mock('@/services/chatMediaWorkerBridge', () => deepStub())
jest.mock('@/services/argon2WorkerBridge', () => deepStub())
jest.mock('@/workers/beamioTag/client', () => deepStub())
jest.mock('@/workers/appDaemon/client', () => deepStub())
jest.mock('pdfjs-dist', () => deepStub())
jest.mock('@/services/passcode/chatAccessGuard', () => ({ chatAccessRefused: () => false }))

const shellState = {
	active: false,
	nativeSignCalls: [] as Array<{ command: string; targetWallet: string }>,
	nativePosts: [] as Array<{ excludeIps: string[] }>,
}

jest.mock('@/services/shellChatCapability', () => ({
	ensureShellChatState: async () => 'native_chat',
	isShellContext: () => shellState.active,
	onShellChatCapabilityResolved: () => () => undefined,
	shellChatBlockedNow: () => false,
}))
jest.mock('@/services/shellContext', () => ({
	isShellContext: () => shellState.active,
}))
jest.mock('@/services/nativeMailboxProbe', () => ({
	nativeMailboxProbeSign: async (args: { command: string; targetWallet: string; timestamp: number }) => {
		shellState.nativeSignCalls.push({ command: args.command, targetWallet: args.targetWallet })
		return { ok: true, message: JSON.stringify(args), signature: '0x' + 'ab'.repeat(65) }
	},
}))

const mockSelfEoa = { value: '' }
jest.mock('@/services/nativeIdentityPublic', () => ({
	...jest.requireActual('@/services/nativeIdentityPublic'),
	shellPublicEoaOrEmpty: () => mockSelfEoa.value,
}))

jest.mock('@/utils/cashTreesNativeNfc', () => {
	const actual = jest.requireActual('@/utils/cashTreesNativeNfc')
	return {
		...actual,
		isCashTreesNativeWebView: () => shellState.active,
		postNativePgpCiphertext: async (_armor: string, excludeIps: string[]) => {
			shellState.nativePosts.push({ excludeIps: [...excludeIps].sort() })
			return { ok: true, status: 200, body: JSON.stringify({ ok: true, online: true, nativeWakeable: true }) }
		},
	}
})

import { ethers } from 'ethers'
import * as ethersPkg from 'ethers'
import { createMessage, decrypt, encrypt, generateKey, readKey, readPrivateKey } from 'openpgp'
import { GuardianNodesMainnet } from '@/utils/constants'
import contracts from '@/utils/contracts'
import { loadCoNETNodesOutcome } from '@/services/coNETNodeRead'
import {
	getCoNETNodesForChat,
	queryMailboxNativeWakeable,
	queryMailboxWalletOnline,
	refreshChatMailboxPresence,
	refreshPeerNativeWakeable,
} from '@/services/chat'
import { presenceDelayMs, recoveryJitterMs, startNetworkAwareLoop, type NetworkSource } from '@/services/chatNetworkGate'

const actualEthers = jest.requireActual<typeof import('ethers')>('ethers')

const SELF_PK = '0x' + '11'.repeat(32)
const SELF_EOA = new actualEthers.Wallet(SELF_PK).address.toLowerCase()
const PEER_EOA = '0xcccc000000000000000000000000000000000003'
const pgpIface = new actualEthers.Interface(contracts.constPgpManager.abi as ethers.InterfaceAbi)
const getAllNodesSelector = GuardianNodesMainnet.interface.getFunction('getAllNodes')!.selector.toLowerCase()
const searchKeySelector = pgpIface.getFunction('searchKey')!.selector.toLowerCase()

type GeneratedKeyPair = { publicKey: string; privateKey: string }
let ownKey!: GeneratedKeyPair
let peerKey!: GeneratedKeyPair
let entry1Key!: GeneratedKeyPair
let entry2Key!: GeneratedKeyPair

type RpcItem = { id: number; method: string; params?: Array<{ to?: string; data?: string }> }

describe('chat presence nodes, strict boolean validation, shell signing, and backoff', () => {
	const originalFetch = globalThis.fetch
	const originalLocalStorage = (globalThis as { localStorage?: Storage }).localStorage
	let sendSpy: jest.SpyInstance | undefined
	let logicalGetAllNodesSpy: jest.SpyInstance | undefined

	let guardianCalls: Array<[number, number]> = []
	let rpcTransportCalls = 0
	let segmentResponses: Array<unknown[] | Error | string> = [[], []]
	let postedRequests: Array<{ host: string; command: string }> = []
	let nextFetchResponse: () => { ok: boolean; status: number; body: string } = () => ({
		ok: true,
		status: 200,
		body: JSON.stringify({ ok: true, online: true, nativeWakeable: true }),
	})

	const makeRegistryRows = () => [
		[1n, Buffer.from(ownKey.publicKey).toString('base64'), 'ownbox', '10.0.0.1', 'na'],
		[2n, Buffer.from(peerKey.publicKey).toString('base64'), 'peerbox', '10.0.0.2', 'na'],
		[3n, Buffer.from(entry1Key.publicKey).toString('base64'), 'entry1', '10.0.1.1', 'na'],
		[4n, Buffer.from(entry2Key.publicKey).toString('base64'), 'entry2', '10.0.1.2', 'na'],
	]

	const makeEntryNodes = () => [
		{ domain: 'ownbox', ip_addr: '10.0.0.1', region: 'na', armoredPublicKey: ownKey.publicKey, nftNumber: 1 },
		{ domain: 'peerbox', ip_addr: '10.0.0.2', region: 'na', armoredPublicKey: peerKey.publicKey, nftNumber: 2 },
		{ domain: 'entry1', ip_addr: '10.0.1.1', region: 'na', armoredPublicKey: entry1Key.publicKey, nftNumber: 3 },
		{ domain: 'entry2', ip_addr: '10.0.1.2', region: 'na', armoredPublicKey: entry2Key.publicKey, nftNumber: 4 },
	] as unknown as nodeInfo[]

	beforeAll(async () => {
		const gen = async (name: string): Promise<GeneratedKeyPair> => {
			const pair = await generateKey({ type: 'ecc', curve: 'curve25519', userIDs: [{ name }] })
			return {
				publicKey: pair.publicKey.replace(/\r/g, '').trim(),
				privateKey: pair.privateKey.replace(/\r/g, '').trim(),
			}
		}
		;[ownKey, peerKey, entry1Key, entry2Key] = await Promise.all([
			gen('own'),
			gen('peer'),
			gen('entry1'),
			gen('entry2'),
		])
	})

	beforeEach(() => {
		expect(ethers.JsonRpcProvider).toBe(actualEthers.JsonRpcProvider)
		guardianCalls = []
		rpcTransportCalls = 0
		postedRequests = []
		shellState.active = false
		shellState.nativeSignCalls = []
		shellState.nativePosts = []
		mockSelfEoa.value = SELF_EOA

		segmentResponses = [makeRegistryRows(), []]
		nextFetchResponse = () => ({
			ok: true,
			status: 200,
			body: JSON.stringify({ ok: true, online: true, nativeWakeable: true }),
		})

		const store = new Map<string, string>()
		store.set(
			'beamio.ownChatMailbox.v1',
			JSON.stringify({ wallet: SELF_EOA, chainId: 'ownbox', armor: ownKey.publicKey, at: Date.now() }),
		)
		;(globalThis as unknown as { localStorage: unknown }).localStorage = {
			getItem: (k: string) => store.get(k) ?? null,
			setItem: (k: string, v: string) => void store.set(k, v),
			removeItem: (k: string) => void store.delete(k),
			clear: () => store.clear(),
		}

		const origGetAllNodes = GuardianNodesMainnet.getAllNodes.bind(GuardianNodesMainnet)
		logicalGetAllNodesSpy = jest.spyOn(GuardianNodesMainnet, 'getAllNodes').mockImplementation((...args: unknown[]) => {
			return origGetAllNodes(...args)
		})

		sendSpy = jest.spyOn(ethers.JsonRpcProvider.prototype, '_send').mockImplementation(async (payload: RpcItem | RpcItem[]) => {
			const items = Array.isArray(payload) ? payload : [payload]
			const out: Array<{ id: number; jsonrpc: string; result: string }> = []
			for (const item of items) {
				if (item.method === 'eth_call') {
					const callParam = item.params?.[0]
					const data = String(callParam?.data || '')
					const selector = data.slice(0, 10).toLowerCase()
					if (selector === getAllNodesSelector) {
						rpcTransportCalls += 1
						const [start, length] = GuardianNodesMainnet.interface.decodeFunctionData('getAllNodes', data)
						const callIndex = guardianCalls.length
						guardianCalls.push([Number(start), Number(length)])
						const seg = segmentResponses[callIndex % Math.max(1, segmentResponses.length)]
						if (seg instanceof Error) throw seg
						const encoded =
							typeof seg === 'string'
								? seg
								: GuardianNodesMainnet.interface.encodeFunctionResult('getAllNodes', [seg])
						out.push({ id: item.id, jsonrpc: '2.0', result: encoded })
						continue
					}
					if (selector === searchKeySelector) {
						const encoded = pgpIface.encodeFunctionResult('searchKey', [
							'',
							'',
							'ownbox',
							Buffer.from(ownKey.publicKey).toString('base64'),
							false,
						])
						out.push({ id: item.id, jsonrpc: '2.0', result: encoded })
						continue
					}
				}
				throw new Error(`unexpected_rpc_method:${item.method}`)
			}
			return out
		})

		globalThis.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = new URL(String(input))
			const hostLabel = url.hostname.split('.')[0]
			if (!url.hostname.endsWith('.conet.network')) {
				throw new Error(`unexpected_external_host:${url.hostname}`)
			}
			const parsedBody = JSON.parse(String(init?.body || '{}')) as { data?: string }
			const entryPriv =
				hostLabel === 'entry1'
					? entry1Key.privateKey
					: hostLabel === 'entry2'
						? entry2Key.privateKey
						: hostLabel === 'peerbox'
							? peerKey.privateKey
							: ownKey.privateKey
			const outer = await decrypt({
				message: await readMessageSafe(parsedBody.data || ''),
				decryptionKeys: await readPrivateKey({ armoredKey: entryPriv }),
			})
			const inner = await decrypt({
				message: await readMessageSafe(String(outer.data)),
				decryptionKeys: await readPrivateKey({ armoredKey: peerKey.privateKey }),
			})
			const innerPayload = JSON.parse(Buffer.from(String(inner.data), 'base64').toString('utf8')) as {
				message: string
			}
			const msg = JSON.parse(innerPayload.message) as { command: string }
			postedRequests.push({ host: hostLabel, command: msg.command })
			const resp = nextFetchResponse()
			return {
				ok: resp.ok,
				status: resp.status,
				text: async () => resp.body,
			} as Response
		}) as typeof globalThis.fetch
	})

	afterEach(() => {
		sendSpy?.mockRestore()
		logicalGetAllNodesSpy?.mockRestore()
		globalThis.fetch = originalFetch
		;(globalThis as unknown as { localStorage: Storage | undefined }).localStorage = originalLocalStorage
		jest.useRealTimers()
	})

	it('loadCoNETNodesOutcome distinguishes valid rows, empty roster, segment RPC error, and bad ABI', async () => {
		expect(ethersPkg.JsonRpcProvider).toBe(actualEthers.JsonRpcProvider)

		const ok = await loadCoNETNodesOutcome()
		expect(ok.ok).toBe(true)
		if (ok.ok) expect(ok.nodes).toHaveLength(4)
		expect(guardianCalls).toEqual([[0, 400], [400, 800]])
		expect(logicalGetAllNodesSpy).toHaveBeenCalledTimes(2)
		expect(rpcTransportCalls).toBe(2)

		guardianCalls = []
		rpcTransportCalls = 0
		segmentResponses = [[], []]
		expect(await loadCoNETNodesOutcome()).toEqual({ ok: true, nodes: [] })
		expect(guardianCalls).toEqual([[0, 400], [400, 800]])

		segmentResponses = [makeRegistryRows(), new Error('segment_2_rpc_failure')]
		expect(await loadCoNETNodesOutcome()).toEqual({ ok: false })

		segmentResponses = ['0x1234', []]
		expect(await loadCoNETNodesOutcome()).toEqual({ ok: false })
	})

	it('accepts strict boolean true/false replies on both probes', async () => {
		const entryNodes = makeEntryNodes()
		const mailboxDomains = new Set(['peerbox'])

		nextFetchResponse = () => ({ ok: true, status: 200, body: JSON.stringify({ ok: true, online: false }) })
		await expect(
			queryMailboxWalletOnline({
				targetWallet: PEER_EOA,
				routerArmoredPublicKey: peerKey.publicKey,
				privateKeyArmor: SELF_PK,
				entryNodes,
				mailboxDomains,
			}),
		).resolves.toEqual({ ok: true, online: false })

		nextFetchResponse = () => ({ ok: true, status: 200, body: JSON.stringify({ ok: true, nativeWakeable: false }) })
		await expect(
			queryMailboxNativeWakeable({
				targetWallet: PEER_EOA,
				routerArmoredPublicKey: peerKey.publicKey,
				privateKeyArmor: SELF_PK,
				entryNodes,
				mailboxDomains,
			}),
		).resolves.toEqual({ ok: true, nativeWakeable: false })
	})

	it('rejects ok:true replies with missing business fields', async () => {
		const entryNodes = makeEntryNodes()
		const mailboxDomains = new Set(['peerbox'])
		nextFetchResponse = () => ({ ok: true, status: 200, body: JSON.stringify({ ok: true }) })
		await expect(
			queryMailboxWalletOnline({
				targetWallet: PEER_EOA,
				routerArmoredPublicKey: peerKey.publicKey,
				privateKeyArmor: SELF_PK,
				entryNodes,
				mailboxDomains,
			}),
		).resolves.toBeNull()
		await expect(
			queryMailboxNativeWakeable({
				targetWallet: PEER_EOA,
				routerArmoredPublicKey: peerKey.publicKey,
				privateKeyArmor: SELF_PK,
				entryNodes,
				mailboxDomains,
			}),
		).resolves.toBeNull()
	})

	it('rejects ok:true replies with non-boolean string business fields', async () => {
		const entryNodes = makeEntryNodes()
		const mailboxDomains = new Set(['peerbox'])
		nextFetchResponse = () => ({
			ok: true,
			status: 200,
			body: JSON.stringify({ ok: true, online: 'false', nativeWakeable: 'true' }),
		})
		await expect(
			queryMailboxWalletOnline({
				targetWallet: PEER_EOA,
				routerArmoredPublicKey: peerKey.publicKey,
				privateKeyArmor: SELF_PK,
				entryNodes,
				mailboxDomains,
			}),
		).resolves.toBeNull()
		await expect(
			queryMailboxNativeWakeable({
				targetWallet: PEER_EOA,
				routerArmoredPublicKey: peerKey.publicKey,
				privateKeyArmor: SELF_PK,
				entryNodes,
				mailboxDomains,
			}),
		).resolves.toBeNull()
	})

	it('rejects HTTP failure even when response body spoofs ok:true', async () => {
		const entryNodes = makeEntryNodes()
		const mailboxDomains = new Set(['peerbox'])
		nextFetchResponse = () => ({
			ok: false,
			status: 500,
			body: JSON.stringify({ ok: true, online: true, nativeWakeable: true }),
		})
		await expect(
			queryMailboxWalletOnline({
				targetWallet: PEER_EOA,
				routerArmoredPublicKey: peerKey.publicKey,
				privateKeyArmor: SELF_PK,
				entryNodes,
				mailboxDomains,
			}),
		).resolves.toBeNull()
		await expect(
			queryMailboxNativeWakeable({
				targetWallet: PEER_EOA,
				routerArmoredPublicKey: peerKey.publicKey,
				privateKeyArmor: SELF_PK,
				entryNodes,
				mailboxDomains,
			}),
		).resolves.toBeNull()
	})

	it('excludes both own and peer mailbox nodes on both probes and reaches native shell signing without page key', async () => {
		const entryNodes = makeEntryNodes()
		const mailboxDomains = new Set(['peerbox'])

		for (let i = 0; i < 6; i += 1) {
			await queryMailboxWalletOnline({
				targetWallet: PEER_EOA,
				routerArmoredPublicKey: peerKey.publicKey,
				privateKeyArmor: SELF_PK,
				entryNodes,
				mailboxDomains,
			})
			await queryMailboxNativeWakeable({
				targetWallet: PEER_EOA,
				routerArmoredPublicKey: peerKey.publicKey,
				privateKeyArmor: SELF_PK,
				entryNodes,
				mailboxDomains,
			})
		}
		expect(postedRequests.length).toBe(24)
		expect(postedRequests.every(r => r.host === 'entry1' || r.host === 'entry2')).toBe(true)

		shellState.active = true
		const shellOnline = await queryMailboxWalletOnline({
			targetWallet: PEER_EOA,
			routerArmoredPublicKey: peerKey.publicKey,
			privateKeyArmor: '',
			entryNodes,
			mailboxDomains,
		})
		const shellWake = await queryMailboxNativeWakeable({
			targetWallet: PEER_EOA,
			routerArmoredPublicKey: peerKey.publicKey,
			privateKeyArmor: '',
			entryNodes,
			mailboxDomains,
		})
		expect(shellOnline).toEqual({ ok: true, online: true })
		expect(shellWake).toEqual({ ok: true, nativeWakeable: true })
		expect(shellState.nativeSignCalls.map(c => c.command)).toEqual([
			'wallet_online_query',
			'wallet_native_wake_query',
		])
		expect(shellState.nativePosts.every(p => p.excludeIps.includes('10.0.0.1') && p.excludeIps.includes('10.0.0.2'))).toBe(true)
	})

	it('preserves legacy BeamioTag callers fallback to lastGoodChatNodes when no round table is passed', async () => {
		const good = await getCoNETNodesForChat()
		expect(good).toHaveLength(4)

		segmentResponses = [new Error('rpc_down'), new Error('rpc_down')]
		const presenceMap = await refreshChatMailboxPresence(
			[{ address: PEER_EOA, chatData: { routersArmoreds: peerKey.publicKey } } as chatData],
			SELF_PK,
		)
		expect(presenceMap.get(PEER_EOA)).toBe(true)
		const wakeRes = await refreshPeerNativeWakeable(PEER_EOA, peerKey.publicKey, SELF_PK)
		expect(wakeRes).toEqual({ ok: true, nativeWakeable: true })
	})

	it('verifies chatNetworkGate offline zero requests, [500,3000) recovery jitter, and 6/12/24/48/60s backoff', async () => {
		expect(presenceDelayMs(1, 6000, 60000)).toBe(6000)
		expect(presenceDelayMs(2, 6000, 60000)).toBe(12000)
		expect(presenceDelayMs(3, 6000, 60000)).toBe(24000)
		expect(presenceDelayMs(4, 6000, 60000)).toBe(48000)
		expect(presenceDelayMs(5, 6000, 60000)).toBe(60000)
		expect(recoveryJitterMs(500, 3000, () => 0)).toBe(500)
		expect(recoveryJitterMs(500, 3000, () => 0.9999)).toBe(2999)

		jest.useFakeTimers()
		let online = false
		const listeners = new Set<() => void>()
		const net: NetworkSource = {
			isOnline: () => online,
			onOnline: cb => {
				listeners.add(cb)
				return () => listeners.delete(cb)
			},
		}
		const probe = jest.fn(async () => false)
		const stop = startNetworkAwareLoop({
			probe,
			intervalMs: 6000,
			maxBackoffMs: 60000,
			recoveryMinMs: 500,
			recoveryMaxMs: 3000,
			net,
			random: () => 0.5,
		})
		await Promise.resolve()
		expect(probe).toHaveBeenCalledTimes(0)

		online = true
		listeners.forEach(cb => cb())
		jest.advanceTimersByTime(1749)
		await Promise.resolve()
		expect(probe).toHaveBeenCalledTimes(0)
		jest.advanceTimersByTime(1)
		for (let i = 0; i < 6; i += 1) await Promise.resolve()
		expect(probe).toHaveBeenCalledTimes(1)

		for (const expectedDelay of [6000, 12000, 24000, 48000, 60000]) {
			jest.advanceTimersByTime(expectedDelay - 1)
			for (let i = 0; i < 6; i += 1) await Promise.resolve()
			const countBefore = probe.mock.calls.length
			jest.advanceTimersByTime(1)
			for (let i = 0; i < 6; i += 1) await Promise.resolve()
			expect(probe).toHaveBeenCalledTimes(countBefore + 1)
		}
		stop()
	})

	it('loadPresenceNodeTable returns invalid when all returned nodes have invalid domain (not masked by hasEntryPgpKey)', async () => {
		const { loadPresenceNodeTable } = require('@/services/chat') as typeof import('@/services/chat')
		const coNETNodeRead = require('@/services/coNETNodeRead') as typeof import('@/services/coNETNodeRead')
		const readSpy = jest.spyOn(coNETNodeRead, 'loadCoNETNodesForPresence').mockResolvedValueOnce({
			status: 'ok',
			nodes: [
				{
					domain: 'invalid domain!',
					ip_addr: '10.0.1.1',
					region: 'na',
					armoredPublicKey: entry1Key.publicKey,
					nftNumber: 3,
				},
			],
		})
		try {
			const outcome = await loadPresenceNodeTable()
			expect(outcome).toEqual({ status: 'invalid' })
		} finally {
			readSpy.mockRestore()
		}
	})

	it('loadPresenceNodeTable returns invalid when all returned nodes have empty armoredPublicKey in shell context', async () => {
		const { loadPresenceNodeTable } = require('@/services/chat') as typeof import('@/services/chat')
		shellState.active = true
		segmentResponses = [[[3n, '', 'entry1', '10.0.1.1', 'na']], []]
		const outcome = await loadPresenceNodeTable()
		expect(outcome).toEqual({ status: 'invalid' })
	})
})

async function readMessageSafe(armored: string) {
	const openpgp = await import('openpgp')
	return openpgp.readMessage({ armoredMessage: armored })
}
