/**
 * @jest-environment jsdom
 */
const nodeUtil = require('node:util')
Object.assign(globalThis, { TextEncoder: nodeUtil.TextEncoder, TextDecoder: nodeUtil.TextDecoder })

const mockFlush = jest.fn(async () => true)
jest.mock('@/services/beamio', () => ({ flushStoreSystemData: () => mockFlush() }))

jest.unmock('ethers')
jest.unmock('@/utils/ensureConetAa')
jest.unmock('@/utils/resolveBeamioAaFromCardFactory')
jest.unmock('@/utils/globals')
jest.unmock('@/services/infraNodeTable')

import * as ethersPkg from 'ethers'
import { ethers } from 'ethers'
import { ensureConetAaForEoa, ensureConetAaForProfileAndPersist } from '@/utils/ensureConetAa'
import * as globals from '@/utils/globals'
import { BOOT_REQUEST_TIMEOUT_MS } from '@/utils/bootTimeout'
import { SHELL_ENTRY_RESET_EVENT } from '@/services/shellEntryReset'

const actualEthers = jest.requireActual<typeof import('ethers')>('ethers')

const EOA_A = '0x1111111111111111111111111111111111111111'
const EOA_B = '0x2222222222222222222222222222222222222222'
const EOA_PROBE = '0x9999999999999999999999999999999999999999'
const EOA_EXISTING = '0x5555555555555555555555555555555555555555'
const EOA_CREATE = '0x6666666666666666666666666666666666666666'
const EOA_GETCODE_FAIL = '0x7777777777777777777777777777777777777777'
const EOA_TIMEOUT = '0x8888888888888888888888888888888888888888'
const AA_A = '0x3333333333333333333333333333333333333333'
const AA_B = '0x4444444444444444444444444444444444444444'

const factoryIface = new ethers.Interface([
	'function beamioAccountOf(address) view returns (address)',
	'function primaryAccountOf(address) view returns (address)',
])
const BEAMIO_ACCOUNT_OF_SELECTOR = factoryIface.getFunction('beamioAccountOf')!.selector.toLowerCase()
const PRIMARY_ACCOUNT_OF_SELECTOR = factoryIface.getFunction('primaryAccountOf')!.selector.toLowerCase()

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

describe('B2 ensureConetAa RPC lifecycle and fault semantics', () => {
	const originalFetch = globalThis.fetch
	let sendSpy: jest.SpyInstance | undefined
	let destroySpy: jest.SpyInstance | undefined
	let ensureProviders: ethers.JsonRpcProvider[] = []
	let unexpectedHttpRequests: string[] = []
	let createApiCallsOnUnknown = 0
	let logSpy: jest.SpyInstance | undefined

	let allowChainIdRecovery = false
	const allTrackedProviders: ethers.JsonRpcProvider[] = []

	beforeEach(() => {
		jest.useFakeTimers()
		allowChainIdRecovery = false
		ensureProviders = []
		unexpectedHttpRequests = []
		createApiCallsOnUnknown = 0
		mockFlush.mockClear()
		globals.setCoNET_Data(null)
		logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined)
	})

	afterEach(async () => {
		if (ensureProviders.some((p) => !p.destroyed)) {
			allowChainIdRecovery = true
			await advanceFakeMs(1200, 100)
		}
		for (const p of ensureProviders) {
			if (!allTrackedProviders.includes(p)) allTrackedProviders.push(p)
		}
		sendSpy?.mockRestore()
		destroySpy?.mockRestore()
		logSpy?.mockRestore()
		globalThis.fetch = originalFetch
		jest.useRealTimers()
	})

	afterAll(() => {
		for (const p of allTrackedProviders) {
			if (!p.destroyed) p.destroy()
		}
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
			if (!ensureProviders.includes(this)) ensureProviders.push(this)
			const items = Array.isArray(payload) ? payload : [payload]
			return Promise.all(
				items.map(async (item) => ({
					id: item.id,
					jsonrpc: '2.0',
					result: await onRpc(item, this),
				})),
			)
		})
	}

	test('network probe failure / factory revert produces zero eth_chainId retries, destroys providers, and makes zero create API calls', async () => {
		let ensureChainIdRetries = 0
		let sawChainIdFailure = false
		let mode: 'chainId_fail' | 'revert' = 'chainId_fail'

		globalThis.fetch = jest.fn(async (input: RequestInfo | URL) => {
			const url = String(input)
			if (url.includes('/api/ensureAAForEOAOnConet')) {
				createApiCallsOnUnknown += 1
				return { ok: true, json: async () => ({ aa: AA_A }) } as Response
			}
			unexpectedHttpRequests.push(url)
			throw new Error(`unexpected_http:${url}`)
		}) as typeof globalThis.fetch

		installRpcTransport(async (item) => {
			if (item.method === 'eth_chainId') {
				if (allowChainIdRecovery) return '0x36ca6'
				if (mode === 'chainId_fail') {
					if (sawChainIdFailure) ensureChainIdRetries += 1
					sawChainIdFailure = true
					throw new Error('network probe refused')
				}
				return '0x36ca6'
			}
			if (item.method === 'eth_call') {
				if (allowChainIdRecovery) return factoryIface.encodeFunctionResult('beamioAccountOf', [ethers.ZeroAddress])
				throw new Error('factory execution reverted')
			}
			throw new Error(`unexpected_rpc_${item.method}`)
		})

		mode = 'chainId_fail'
		const p1 = ensureConetAaForEoa(EOA_PROBE)
		await advanceFakeMs(2500)
		expect(ensureChainIdRetries).toBe(0)
		expect(await p1).toBeNull()
		expect(createApiCallsOnUnknown).toBe(0)
		expect(ensureProviders).toHaveLength(1)
		expect(ensureProviders.every((p) => p.destroyed)).toBe(true)

		mode = 'revert'
		const p2 = ensureConetAaForEoa(EOA_PROBE)
		await advanceFakeMs(100)
		expect(await p2).toBeNull()
		expect(createApiCallsOnUnknown).toBe(0)
		expect(ensureProviders).toHaveLength(2)
		expect(ensureProviders.every((p) => p.destroyed)).toBe(true)
		expect(unexpectedHttpRequests).toEqual([])
	})

	test('handles existing AA, confirmed absent -> create API + getCode check, and getCode failure after create', async () => {
		let apiCalls = 0
		let scenario: 'existing' | 'create_ok' | 'create_getcode_fail' = 'existing'

		globalThis.fetch = jest.fn(async (input: RequestInfo | URL) => {
			const url = String(input)
			if (url.includes('/api/ensureAAForEOAOnConet')) {
				apiCalls += 1
				const createdAa = scenario === 'create_getcode_fail' ? AA_B : AA_A
				return { ok: true, json: async () => ({ aa: createdAa }) } as Response
			}
			unexpectedHttpRequests.push(url)
			throw new Error(`unexpected_http:${url}`)
		}) as typeof globalThis.fetch

		installRpcTransport(async (item) => {
			if (item.method === 'eth_chainId') return '0x36ca6'
			if (item.method === 'eth_getCode') {
				if (scenario === 'create_getcode_fail') throw new Error('getCode failed')
				return '0x6001'
			}
			if (item.method === 'eth_call') {
				const sel = ((item.params?.[0] as { data?: string } | undefined)?.data ?? '').slice(0, 10).toLowerCase()
				if (sel === BEAMIO_ACCOUNT_OF_SELECTOR) {
					return factoryIface.encodeFunctionResult('beamioAccountOf', [scenario === 'existing' ? AA_A : ethers.ZeroAddress])
				}
				if (sel === PRIMARY_ACCOUNT_OF_SELECTOR) {
					return factoryIface.encodeFunctionResult('primaryAccountOf', [ethers.ZeroAddress])
				}
			}
			throw new Error(`unexpected_rpc_${item.method}`)
		})

		scenario = 'existing'
		const r1 = ensureConetAaForEoa(EOA_EXISTING)
		await advanceFakeMs(200)
		expect(await r1).toBe(AA_A)
		expect(apiCalls).toBe(0)

		scenario = 'create_ok'
		const r2 = ensureConetAaForEoa(EOA_CREATE)
		await advanceFakeMs(200)
		expect(await r2).toBe(AA_A)
		expect(apiCalls).toBe(1)

		scenario = 'create_getcode_fail'
		const r3 = ensureConetAaForEoa(EOA_GETCODE_FAIL)
		await advanceFakeMs(200)
		expect(await r3).toBeNull()
		expect(apiCalls).toBe(2)

		expect(ensureProviders).toHaveLength(3)
		expect(ensureProviders.every((p) => p.destroyed)).toBe(true)
		expect(unexpectedHttpRequests).toEqual([])
	})

	test('respects 12s single-step budget (not 8s), destroys on timeout, and ignores late resolve', async () => {
		let resolveLateRpc!: (v: string) => void
		let apiCalls = 0
		let settled = false

		globalThis.fetch = jest.fn(async (input: RequestInfo | URL) => {
			const url = String(input)
			if (url.includes('/api/ensureAAForEOAOnConet')) {
				apiCalls += 1
				const createdAa = scenario === 'create_getcode_fail' ? AA_B : AA_A
				return { ok: true, json: async () => ({ aa: createdAa }) } as Response
			}
			unexpectedHttpRequests.push(url)
			throw new Error(`unexpected_http:${url}`)
		}) as typeof globalThis.fetch

		installRpcTransport(async (item) => {
			if (item.method === 'eth_chainId') return '0x36ca6'
			if (item.method === 'eth_call') {
				return new Promise<string>((r) => { resolveLateRpc = r })
			}
			throw new Error(`unexpected_rpc_${item.method}`)
		})

		const p = ensureConetAaForEoa(EOA_TIMEOUT).then((v) => {
			settled = true
			return v
		})
		await advanceFakeMs(7999, 250)
		expect(settled).toBe(false)
		await advanceFakeMs(1, 1)
		expect(settled).toBe(false)
		await advanceFakeMs(11_999 - 8000, 250)
		expect(settled).toBe(false)

		await advanceFakeMs(1, 1)
		await advanceFakeMs(50, 10)
		expect(settled).toBe(true)
		expect(await p).toBeNull()
		expect(ensureProviders).toHaveLength(1)
		expect(ensureProviders[0].destroyed).toBe(true)

		// Even if the hung promise later resolves as ZeroAddress, no create API may be triggered.
		resolveLateRpc(factoryIface.encodeFunctionResult('beamioAccountOf', [ethers.ZeroAddress]))
		await advanceFakeMs(100)
		expect(apiCalls).toBe(0)
		expect(unexpectedHttpRequests).toEqual([])
	})

	test('dedupes same-account concurrent tasks, isolates different accounts, and blocks stale-session profile write', async () => {
		let resolveRpcA!: (v: string) => void
		let resolveRpcB!: (v: string) => void
		let rpcCountA = 0
		let rpcCountB = 0

		globalThis.fetch = jest.fn(async (input: RequestInfo | URL) => {
			unexpectedHttpRequests.push(String(input))
			throw new Error(`unexpected_http:${String(input)}`)
		}) as typeof globalThis.fetch

		installRpcTransport(async (item) => {
			if (item.method === 'eth_chainId') return '0x36ca6'
			if (item.method === 'eth_getCode') return '0x6001'
			if (item.method === 'eth_call') {
				const data = ((item.params?.[0] as { data?: string } | undefined)?.data ?? '').toLowerCase()
				if (data.includes(EOA_A.slice(2).toLowerCase())) {
					rpcCountA += 1
					return new Promise<string>((r) => { resolveRpcA = r })
				}
				if (data.includes(EOA_B.slice(2).toLowerCase())) {
					rpcCountB += 1
					return new Promise<string>((r) => { resolveRpcB = r })
				}
			}
			throw new Error(`unexpected_rpc_${item.method}`)
		})

		const pA1 = ensureConetAaForEoa(EOA_A)
		const pA2 = ensureConetAaForEoa(EOA_A)
		const pB = ensureConetAaForEoa(EOA_B)
		await advanceFakeMs(100)

		expect(rpcCountA).toBe(1)
		expect(rpcCountB).toBe(1)
		expect(ensureProviders).toHaveLength(2)

		// Complete B first; A's provider must remain alive until A completes.
		resolveRpcB(factoryIface.encodeFunctionResult('beamioAccountOf', [AA_B]))
		await advanceFakeMs(100)
		expect(await pB).toBe(AA_B)
		expect(ensureProviders[1].destroyed).toBe(true)
		expect(ensureProviders[0].destroyed).toBe(false)

		resolveRpcA(factoryIface.encodeFunctionResult('beamioAccountOf', [AA_A]))
		await advanceFakeMs(100)
		expect(await pA1).toBe(AA_A)
		expect(await pA2).toBe(AA_A)
		expect(ensureProviders.every((p) => p.destroyed)).toBe(true)

		// Now test stale-session persist guard on account switch / sign-out.
		let profileWritesForPreviousSession = 0
		const profileA = { keyID: EOA_A } as profile
		const profileB = { keyID: EOA_B } as profile
		globals.setCoNET_Data({ profiles: [profileA] } as unknown as encrypt_keys_object)
		const persistPromise = ensureConetAaForProfileAndPersist(profileA, () => {
			profileWritesForPreviousSession += 1
		})
		await advanceFakeMs(100)

		// Switch active session to EOA_B and dispatch reset before A resolves.
		globals.setCoNET_Data({ profiles: [profileB] } as unknown as encrypt_keys_object)
		window.dispatchEvent(new Event(SHELL_ENTRY_RESET_EVENT))
		resolveRpcA(factoryIface.encodeFunctionResult('beamioAccountOf', [AA_A]))
		await advanceFakeMs(100)

		expect(await persistPromise).toBeNull()
		expect(profileWritesForPreviousSession).toBe(0)
		expect((globals.CoNET_Data?.profiles?.[0] as profile | undefined)?.aaAccount).toBeUndefined()
		expect(mockFlush).not.toHaveBeenCalled()
		expect(ensureProviders.every((p) => p.destroyed)).toBe(true)
		expect(unexpectedHttpRequests).toEqual([])
	})
})
