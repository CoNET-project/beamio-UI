/**
 * @jest-environment node
 */
jest.mock('@/services/argon2WorkerBridge', () => ({}))
jest.mock('@/workers/beamioTag/client', () => ({}))

jest.unmock('ethers')
jest.unmock('@/services/BeamioCard')
jest.unmock('@/services/infraNodeTable')

import * as ethersPkg from 'ethers'
import { ethers } from 'ethers'
import { CONET_AA_FACTORY } from '@/config/chainAddresses'
import { getAAAccount } from '@/services/BeamioCard'

const actualEthers = jest.requireActual<typeof import('ethers')>('ethers')

const EOA_A = '0x1111111111111111111111111111111111111111'
const EOA_B = '0x2222222222222222222222222222222222222222'
const AA_VALID = '0x3333333333333333333333333333333333333333'

const factoryIface = new ethers.Interface([
	'function beamioAccountOf(address) view returns (address)',
	'function primaryAccountOf(address) view returns (address)',
])
const aaIface = new ethers.Interface(['function factory() view returns (address)'])
const BEAMIO_ACCOUNT_OF_SELECTOR = factoryIface.getFunction('beamioAccountOf')!.selector.toLowerCase()
const PRIMARY_ACCOUNT_OF_SELECTOR = factoryIface.getFunction('primaryAccountOf')!.selector.toLowerCase()
const FACTORY_SELECTOR = aaIface.getFunction('factory')!.selector.toLowerCase()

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

async function settleWithFakeTimers<T>(
	promise: Promise<T>,
	maxMs = 2000,
	stepMs = 10,
): Promise<{ settled: true; value: T } | { settled: false }> {
	let settled = false
	let value!: T
	void promise.then(
		(v) => {
			settled = true
			value = v
		},
		(e) => {
			settled = true
			value = e
		},
	)
	for (let elapsed = 0; elapsed < maxMs && !settled; elapsed += stepMs) {
		jest.advanceTimersByTime(stepMs)
		for (let i = 0; i < 12; i += 1) {
			await Promise.resolve()
		}
	}
	return settled ? { settled: true, value } : { settled: false }
}

type RpcPayloadItem = { id: number; method: string; params?: unknown[] }
type RpcLogEntry = { provider: ethers.JsonRpcProvider; method: string; data?: string; to?: string }

describe('fixture self-check: un-fixed JsonRpcProvider retries eth_chainId on _send failure', () => {
	const originalFetch = globalThis.fetch
	let sendSpy: jest.SpyInstance | undefined
	let destroySpy: jest.SpyInstance | undefined
	const created: ethers.JsonRpcProvider[] = []

	beforeEach(() => {
		jest.useFakeTimers()
		created.length = 0
		globalThis.fetch = jest.fn(async (input: RequestInfo | URL) => {
			throw new Error(`unexpected_http:${String(input)}`)
		}) as typeof globalThis.fetch
	})

	afterEach(() => {
		for (const p of created) {
			if (!p.destroyed) p.destroy()
		}
		sendSpy?.mockRestore()
		destroySpy?.mockRestore()
		globalThis.fetch = originalFetch
		jest.useRealTimers()
	})

	test('verifies real ethers JsonRpcProvider class and observes eth_chainId retries before explicit destroy', async () => {
		expect(ethersPkg.JsonRpcProvider).toBe(actualEthers.JsonRpcProvider)

		const actualDestroy = actualEthers.JsonRpcProvider.prototype.destroy
		destroySpy = jest.spyOn(ethers.JsonRpcProvider.prototype, 'destroy').mockImplementation(function (this: ethers.JsonRpcProvider) {
			return actualDestroy.call(this)
		})

		let chainIdCalls = 0
		sendSpy = jest.spyOn(ethers.JsonRpcProvider.prototype, '_send').mockImplementation(async function (
			this: ethers.JsonRpcProvider,
			payload: RpcPayloadItem | RpcPayloadItem[],
		) {
			created.push(this)
			const items = Array.isArray(payload) ? payload : [payload]
			for (const item of items) {
				if (item.method === 'eth_chainId') {
					chainIdCalls += 1
					throw new Error('network probe refused in self-check')
				}
			}
			return items.map((item) => ({ id: item.id, jsonrpc: '2.0', result: '0x0' }))
		})

		const unfixed = new ethers.JsonRpcProvider('https://conet.invalid')
		const pending = unfixed.send('eth_call', []).catch((err) => err)
		await advanceFakeMs(2500)
		expect(chainIdCalls).toBeGreaterThanOrEqual(2)

		const callsAtDestroy = chainIdCalls
		unfixed.destroy()
		expect(unfixed.destroyed).toBe(true)
		await expect(pending).resolves.toBeInstanceOf(Error)
		await advanceFakeMs(3000)
		expect(chainIdCalls).toBe(callsAtDestroy)
	})
})

describe('A1 BeamioCard.getAAAccount RPC lifecycle', () => {
	const originalFetch = globalThis.fetch
	let sendSpy: jest.SpyInstance | undefined
	let destroySpy: jest.SpyInstance | undefined
	let ownedProviders: ethers.JsonRpcProvider[] = []
	let unexpectedHttpRequests: string[] = []
	let warnSpy: jest.SpyInstance | undefined
	let logSpy: jest.SpyInstance | undefined

	beforeEach(() => {
		jest.useFakeTimers()
		ownedProviders = []
		unexpectedHttpRequests = []
		warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined)
		logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined)
		globalThis.fetch = jest.fn(async (input: RequestInfo | URL) => {
			const url = String(input)
			unexpectedHttpRequests.push(url)
			throw new Error(`unexpected_http:${url}`)
		}) as typeof globalThis.fetch
	})

	afterEach(() => {
		for (const p of ownedProviders) {
			if (!p.destroyed) p.destroy()
		}
		sendSpy?.mockRestore()
		destroySpy?.mockRestore()
		warnSpy?.mockRestore()
		logSpy?.mockRestore()
		globalThis.fetch = originalFetch
		jest.useRealTimers()
	})

	function installTransport(handler: (entry: RpcLogEntry, item: RpcPayloadItem) => Promise<unknown>) {
		const actualDestroy = actualEthers.JsonRpcProvider.prototype.destroy
		destroySpy = jest.spyOn(ethers.JsonRpcProvider.prototype, 'destroy').mockImplementation(function (this: ethers.JsonRpcProvider) {
			return actualDestroy.call(this)
		})
		const rpcLogs: RpcLogEntry[] = []
		sendSpy = jest.spyOn(ethers.JsonRpcProvider.prototype, '_send').mockImplementation(async function (
			this: ethers.JsonRpcProvider,
			payload: RpcPayloadItem | RpcPayloadItem[],
		) {
			if (!ownedProviders.includes(this)) ownedProviders.push(this)
			const items = Array.isArray(payload) ? payload : [payload]
			const out = []
			for (const item of items) {
				const firstParam = Array.isArray(item.params) ? (item.params[0] as { data?: string; to?: string } | undefined) : undefined
				const entry: RpcLogEntry = { provider: this, method: item.method, data: firstParam?.data, to: firstParam?.to }
				rpcLogs.push(entry)
				const result = await handler(entry, item)
				out.push({ id: item.id, jsonrpc: '2.0', result })
			}
			return out
		})
		return rpcLogs
	}

	test('two consecutive calls under RPC failure produce zero eth_chainId retries and destroy every owned provider', async () => {
		let chainIdFailures = 0
		let chainIdCallsAfterFirstFailure = 0
		const rpcLogs = installTransport(async (entry) => {
			if (entry.method === 'eth_chainId') {
				if (chainIdFailures > 0) chainIdCallsAfterFirstFailure += 1
				chainIdFailures += 1
				throw new Error('network probe refused')
			}
			if (entry.method === 'eth_call') {
				throw new Error('network call refused')
			}
			throw new Error(`unexpected_rpc_${entry.method}`)
		})

		const p1 = getAAAccount({ keyID: EOA_A } as profile).catch((e) => e)
		const p2 = getAAAccount({ keyID: EOA_B } as profile).catch((e) => e)
		await advanceFakeMs(2500)

		expect(chainIdCallsAfterFirstFailure).toBe(0)
		expect(ownedProviders.length).toBeGreaterThanOrEqual(2)
		const r1 = await p1
		const r2 = await p2
		expect(r1).toBeInstanceOf(Error)
		expect(r2).toBeInstanceOf(Error)
		expect(rpcLogs.some((l) => l.method === 'eth_call' && l.data?.toLowerCase().startsWith(BEAMIO_ACCOUNT_OF_SELECTOR))).toBe(true)
		expect(ownedProviders.every((p) => p.destroyed)).toBe(true)
		expect(unexpectedHttpRequests).toEqual([])
	})

	test('destroys owned provider across normal AA, explicit zero address, contract revert, and hung RPC timeout', async () => {
		let mode: 'aa' | 'zero' | 'revert' | 'hang' = 'aa'
		const rpcLogs = installTransport(async (entry) => {
			if (entry.method === 'eth_chainId') return '0x36ca6'
			if (entry.method === 'eth_getCode') return '0x6001'
			if (entry.method === 'eth_call') {
				if (mode === 'hang') {
					return new Promise(() => {})
				}
				if (mode === 'revert') {
					throw new Error('execution reverted')
				}
				const sel = entry.data?.slice(0, 10).toLowerCase()
				if (sel === BEAMIO_ACCOUNT_OF_SELECTOR) {
					return factoryIface.encodeFunctionResult('beamioAccountOf', [mode === 'aa' ? AA_VALID : ethers.ZeroAddress])
				}
				if (sel === PRIMARY_ACCOUNT_OF_SELECTOR) {
					return factoryIface.encodeFunctionResult('primaryAccountOf', [ethers.ZeroAddress])
				}
				if (sel === FACTORY_SELECTOR) {
					return aaIface.encodeFunctionResult('factory', [CONET_AA_FACTORY])
				}
			}
			throw new Error(`unexpected_rpc_${entry.method}`)
		})

		mode = 'aa'
		const aaSettled = await settleWithFakeTimers(getAAAccount({ keyID: EOA_A } as profile))
		expect(aaSettled.settled).toBe(true)
		if (aaSettled.settled) expect(aaSettled.value).toBe(AA_VALID)
		expect(ownedProviders).toHaveLength(1)
		expect(ownedProviders.every((p) => p.destroyed)).toBe(true)

		mode = 'zero'
		const zeroSettled = await settleWithFakeTimers(getAAAccount({ keyID: EOA_B } as profile))
		expect(zeroSettled.settled).toBe(true)
		if (zeroSettled.settled) expect(zeroSettled.value).toBeNull()
		expect(ownedProviders).toHaveLength(2)
		expect(ownedProviders.every((p) => p.destroyed)).toBe(true)

		mode = 'revert'
		let result: { status: 'ok' | 'absent' | 'unavailable'; aa?: string | null } = { status: 'absent' }
		const revertPromise = getAAAccount({ keyID: EOA_A } as profile)
			.then((aa) => {
				result = aa ? { status: 'ok', aa } : { status: 'absent', aa }
			})
			.catch(() => {
				result = { status: 'unavailable' }
			})
		const revertSettled = await settleWithFakeTimers(revertPromise)
		expect(revertSettled.settled).toBe(true)
		expect(result.status).toBe('unavailable')
		expect(ownedProviders).toHaveLength(3)
		expect(ownedProviders.every((p) => p.destroyed)).toBe(true)

		mode = 'hang'
		const hangSettled = await settleWithFakeTimers(getAAAccount({ keyID: EOA_A } as profile).catch((e) => e), 12_500, 100)
		expect(hangSettled.settled).toBe(true)
		if (hangSettled.settled) expect(hangSettled.value).toBeInstanceOf(Error)
		expect(ownedProviders).toHaveLength(4)
		expect(ownedProviders.every((p) => p.destroyed)).toBe(true)
		expect(rpcLogs.filter((l) => l.method === 'eth_chainId')).toHaveLength(0)
		expect(unexpectedHttpRequests).toEqual([])
	})
})
