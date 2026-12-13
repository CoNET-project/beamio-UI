/**
 * @jest-environment node
 */
const mockIdbCards: Record<string, unknown> = {}
const mockIdbMeta: Record<string, unknown> = {}
jest.mock('@/workers/beamioTag/idbStore', () => ({
	idbGetMeta: async (k: string) => mockIdbMeta[k] ?? null,
	idbSetMeta: async (k: string, v: unknown) => { mockIdbMeta[k] = v },
	idbLoadMerchantCardMap: async () => ({ ...mockIdbCards }),
	idbPutMerchantCards: async (patch: Record<string, unknown>) => { Object.assign(mockIdbCards, patch) },
	merchantLegacyMigratedMetaKey: () => 'merchant_legacy_migrated',
}))

jest.unmock('ethers')
jest.unmock('@/workers/beamioTag/merchantCardServerDb')
jest.unmock('@/services/infraNodeTable')

import * as ethersPkg from 'ethers'
import { ethers } from 'ethers'
import { MerchantCardServerDb } from '@/workers/beamioTag/merchantCardServerDb'
import { BOOT_REQUEST_TIMEOUT_MS } from '@/utils/bootTimeout'

const actualEthers = jest.requireActual<typeof import('ethers')>('ethers')

const CARD_A = '0x4444444444444444444444444444444444444444'
const CARD_B = '0x5555555555555555555555555555555555555555'

const cardIface = new ethers.Interface(['function uri(uint256) view returns (string)'])
const URI_SELECTOR = cardIface.getFunction('uri')!.selector.toLowerCase()

async function advanceFakeMs(totalMs: number, stepMs = 10): Promise<void> {
	let remaining = totalMs
	while (remaining > 0) {
		const chunk = Math.min(stepMs, remaining)
		remaining -= chunk
		jest.advanceTimersByTime(chunk)
		for (let i = 0; i < 12; i += 1) {
			await Promise.resolve()
		}
	}
}

type RpcPayloadItem = { id: number; method: string; params?: unknown[] }

describe('A2 MerchantCardServerDb RPC lifecycle', () => {
	const originalFetch = globalThis.fetch
	let sendSpy: jest.SpyInstance | undefined
	let destroySpy: jest.SpyInstance | undefined
	let uriProviders: ethers.JsonRpcProvider[] = []
	let unexpectedHttpRequests: string[] = []
	let logSpy: jest.SpyInstance | undefined

	beforeEach(() => {
		jest.useFakeTimers()
		for (const k of Object.keys(mockIdbCards)) delete mockIdbCards[k]
		for (const k of Object.keys(mockIdbMeta)) delete mockIdbMeta[k]
		uriProviders = []
		unexpectedHttpRequests = []
		logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined)
	})

	afterEach(() => {
		for (const p of uriProviders) {
			if (!p.destroyed) p.destroy()
		}
		sendSpy?.mockRestore()
		destroySpy?.mockRestore()
		logSpy?.mockRestore()
		globalThis.fetch = originalFetch
		jest.useRealTimers()
	})

	function installRpcTransport(
		onRpc: (item: RpcPayloadItem, provider: ethers.JsonRpcProvider) => Promise<unknown>,
	) {
		expect(ethersPkg.JsonRpcProvider).toBe(actualEthers.JsonRpcProvider)
		const actualDestroy = actualEthers.JsonRpcProvider.prototype.destroy
		destroySpy = jest.spyOn(ethers.JsonRpcProvider.prototype, 'destroy').mockImplementation(function (this: ethers.JsonRpcProvider) {
			return actualDestroy.call(this)
		})
		sendSpy = jest.spyOn(ethers.JsonRpcProvider.prototype, '_send').mockImplementation(async function (
			this: ethers.JsonRpcProvider,
			payload: RpcPayloadItem | RpcPayloadItem[],
		) {
			if (!uriProviders.includes(this)) uriProviders.push(this)
			const items = Array.isArray(payload) ? payload : [payload]
			const res = []
			for (const item of items) {
				const result = await onRpc(item, this)
				res.push({ id: item.id, jsonrpc: '2.0', result })
			}
			return res
		})
	}

	test('parallel API success + URI eth_chainId failure: zero eth_chainId retries and URI provider destroyed', async () => {
		let apiCalls = 0
		let uriCalls = 0
		let uriChainIdRetries = 0
		let sawFirstChainIdFailure = false

		globalThis.fetch = jest.fn(async (input: RequestInfo | URL) => {
			const url = String(input)
			if (url.includes('/api/excludedUserCards')) {
				return { ok: true, json: async () => ({ ok: true, addresses: [] }) } as Response
			}
			if (url.includes('/api/cardMetadata')) {
				apiCalls += 1
				return {
					ok: true,
					json: async () => ({ metadata: { name: 'Synthetic Store' } }),
				} as Response
			}
			unexpectedHttpRequests.push(url)
			throw new Error(`unexpected_http:${url}`)
		}) as typeof globalThis.fetch

		installRpcTransport(async (item) => {
			if (item.method === 'eth_chainId') {
				if (sawFirstChainIdFailure) uriChainIdRetries += 1
				sawFirstChainIdFailure = true
				throw new Error('network probe refused')
			}
			if (item.method === 'eth_call') {
				const param0 = (item.params?.[0] as { data?: string } | undefined)?.data ?? ''
				if (param0.toLowerCase().startsWith(URI_SELECTOR)) uriCalls += 1
				throw new Error('uri rpc down')
			}
			throw new Error(`unexpected_rpc_${item.method}`)
		})

		const db = new MerchantCardServerDb(() => undefined)
		await db.init()

		let remoteSettled = false
		const remotePromise = db.fetchRemote(CARD_A).then((r) => {
			remoteSettled = true
			return r
		})
		await advanceFakeMs(2500)

		expect(apiCalls).toBe(1)
		expect(uriChainIdRetries).toBe(0)
		expect(uriProviders).toHaveLength(1)
		expect(uriProviders.every((p) => p.destroyed)).toBe(true)
		expect(remoteSettled).toBe(true)
		const rec = await remotePromise
		expect(rec?.meta?.name).toBe('Synthetic Store')
		expect(uriCalls).toBe(1)
		expect(unexpectedHttpRequests).toEqual([])
	})

	test('URI provider is destroyed before metadata HTTP completes; concurrent same-card dedupes and different cards isolate', async () => {
		let resolveMetaFetchA!: () => void
		let resolveMetaFetchB!: () => void
		let uriRpcCount = 0

		globalThis.fetch = jest.fn(async (input: RequestInfo | URL) => {
			const url = String(input)
			if (url.includes('/api/excludedUserCards')) {
				return { ok: true, json: async () => ({ ok: true, addresses: [] }) } as Response
			}
			if (url.includes('/api/cardMetadata')) {
				return { ok: false, status: 503, json: async () => ({}) } as Response
			}
			if (url === 'https://meta.invalid/card-a.json') {
				await new Promise<void>((r) => { resolveMetaFetchA = r })
				return { ok: true, json: async () => ({ name: 'Card A' }) } as Response
			}
			if (url === 'https://meta.invalid/card-b.json') {
				await new Promise<void>((r) => { resolveMetaFetchB = r })
				return { ok: true, json: async () => ({ name: 'Card B' }) } as Response
			}
			unexpectedHttpRequests.push(url)
			throw new Error(`unexpected_http:${url}`)
		}) as typeof globalThis.fetch

		installRpcTransport(async (item) => {
			if (item.method === 'eth_chainId') return '0x36ca6'
			if (item.method === 'eth_call') {
				uriRpcCount += 1
				const to = ((item.params?.[0] as { to?: string } | undefined)?.to ?? '').toLowerCase()
				const url = to === CARD_A ? 'https://meta.invalid/card-a.json' : 'https://meta.invalid/card-b.json'
				return cardIface.encodeFunctionResult('uri', [url])
			}
			throw new Error(`unexpected_rpc_${item.method}`)
		})

		const db = new MerchantCardServerDb(() => undefined)
		await db.init()

		const pA1 = db.fetchRemote(CARD_A)
		const pA2 = db.fetchRemote(CARD_A)
		const pB = db.fetchRemote(CARD_B)
		await advanceFakeMs(100)

		// While HTTP metadata fetch is still pending, both URI providers must already be destroyed.
		expect(uriRpcCount).toBe(2)
		expect(uriProviders).toHaveLength(2)
		expect(uriProviders.every((p) => p.destroyed)).toBe(true)

		resolveMetaFetchA()
		resolveMetaFetchB()
		const [recA1, recA2, recB] = await Promise.all([pA1, pA2, pB])
		expect(recA1?.meta?.name).toBe('Card A')
		expect(recA2?.meta?.name).toBe('Card A')
		expect(recB?.meta?.name).toBe('Card B')

		// Subsequent call after completion creates a new isolated provider and destroys it too.
		const pA3 = db.fetchRemote(CARD_A)
		await advanceFakeMs(100)
		resolveMetaFetchA()
		await pA3
		expect(uriProviders).toHaveLength(3)
		expect(uriProviders.every((p) => p.destroyed)).toBe(true)
		expect(unexpectedHttpRequests).toEqual([])
	})

	test('hung URI RPC settles within budget, destroys provider, and dual failure preserves previousUpdatedAt', async () => {
		let hangUri = true
		globalThis.fetch = jest.fn(async (input: RequestInfo | URL) => {
			const url = String(input)
			if (url.includes('/api/excludedUserCards')) {
				return { ok: true, json: async () => ({ ok: true, addresses: [] }) } as Response
			}
			if (url.includes('/api/cardMetadata')) {
				return { ok: false, status: 500, json: async () => ({}) } as Response
			}
			unexpectedHttpRequests.push(url)
			throw new Error(`unexpected_http:${url}`)
		}) as typeof globalThis.fetch

		installRpcTransport(async (item) => {
			if (item.method === 'eth_chainId') return '0x36ca6'
			if (item.method === 'eth_call') {
				if (hangUri) return new Promise(() => {})
				throw new Error('uri rpc failed')
			}
			throw new Error(`unexpected_rpc_${item.method}`)
		})

		const previousUpdatedAt = 1_700_000_000_000
		const db = new MerchantCardServerDb(() => undefined)
		await db.init()
		db.map[CARD_A] = {
			addressLower: CARD_A,
			meta: { name: 'Trusted Cached Store' },
			updatedAt: previousUpdatedAt,
		}

		let uriTaskSettled = false
		const hungPromise = db.fetchRemote(CARD_A).then((r) => {
			uriTaskSettled = true
			return r
		})
		await advanceFakeMs(BOOT_REQUEST_TIMEOUT_MS + 100, 250)
		expect(uriTaskSettled).toBe(true)
		expect(await hungPromise).toBeNull()
		expect(uriProviders).toHaveLength(1)
		expect(uriProviders.every((p) => p.destroyed)).toBe(true)

		hangUri = false
		const ensurePromise = db.ensureCards([CARD_A], { forceRefresh: true })
		await advanceFakeMs(100)
		const ensureRes = await ensurePromise
		expect(ensureRes.fetched).toBe(0)
		const recordUpdatedAt = db.lookup(CARD_A)?.updatedAt
		expect(recordUpdatedAt).toBe(previousUpdatedAt)
		expect(db.lookup(CARD_A)?.meta?.name).toBe('Trusted Cached Store')
		expect(unexpectedHttpRequests).toEqual([])
	})
})
