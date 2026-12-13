jest.mock('@/services/argon2WorkerBridge', () => ({}))
jest.mock('@/services/chatMediaWorkerBridge', () => ({}))
jest.mock('@/services/chatWorkerBridge', () => ({}))
jest.mock('@/workers/appDaemon/client', () => ({
	initAppDaemonWorker: jest.fn(),
	onAppDaemonCouponOpenClaim: jest.fn(() => () => undefined),
	onAppDaemonCouponSocial: jest.fn(() => () => undefined),
	onAppDaemonMyBrandsDetails: jest.fn(() => () => undefined),
	onAppDaemonMyBrandsUpdate: jest.fn(() => () => undefined),
	onAppDaemonRecentActivity: jest.fn(() => () => undefined),
	onAppDaemonTicker: jest.fn(() => () => undefined),
	setAppDaemonCouponOpenClaimTargets: jest.fn(),
	setAppDaemonProfiles: jest.fn(),
}))
jest.mock('@/workers/beamioTag/client', () => ({}))
jest.mock('@/components/scanBtn/ScanButton', () => () => null)
jest.mock('@/utils/cashTreesNativeAppStateBridge', () => ({ syncNativeFooterChatBadge: jest.fn() }))
jest.mock('@/utils/cashTreesAppLifecycle', () => ({ ensureCashTreesAppLifecycleTracking: jest.fn() }))
jest.mock('@/utils/cashTreesPushBind', () => ({ syncChatBadgeToApi: jest.fn(async () => undefined) }))
jest.mock('@/services/shellSessionSigner', () => ({ SHELL_SESSION_KEY_CLEARED_EVENT: 'beamio:shellSessionKeyCleared' }))
jest.mock('@/providers/useFirstPinSync', () => ({ useFirstPinSync: jest.fn() }))

jest.unmock('ethers')
jest.unmock('@/providers/DaemonProvider')
jest.unmock('@/services/infraNodeTable')

const nodeUtil = require('node:util')
Object.assign(globalThis, { TextEncoder: nodeUtil.TextEncoder, TextDecoder: nodeUtil.TextDecoder })

import React from 'react'
import { render } from '@testing-library/react'
import * as ethersPkg from 'ethers'
import { ethers } from 'ethers'

const { DaemonProvider } = require('@/providers/DaemonProvider') as typeof import('@/providers/DaemonProvider')
const actualEthers = jest.requireActual<typeof import('ethers')>('ethers')

async function advanceFakeMs(totalMs: number, stepMs = 50): Promise<void> {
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

describe('B1 DaemonProvider block subscription RPC lifecycle', () => {
	const originalFetch = globalThis.fetch
	let sendSpy: jest.SpyInstance | undefined
	let onSpy: jest.SpyInstance | undefined
	let destroySpy: jest.SpyInstance | undefined
	let blockProviders: ethers.JsonRpcProvider[] = []
	let unexpectedHttpRequests: string[] = []
	let logSpy: jest.SpyInstance | undefined

	beforeEach(() => {
		jest.useFakeTimers()
		blockProviders = []
		unexpectedHttpRequests = []
		logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined)
		globalThis.fetch = jest.fn(async (input: RequestInfo | URL) => {
			const url = String(input)
			if (url.includes('/api/excludedUserCards')) {
				return { ok: true, json: async () => ({ ok: true, addresses: [] }) } as Response
			}
			unexpectedHttpRequests.push(url)
			throw new Error(`unexpected_http:${url}`)
		}) as typeof globalThis.fetch
	})

	afterEach(() => {
		for (const p of blockProviders) {
			if (!p.destroyed) p.destroy()
		}
		sendSpy?.mockRestore()
		onSpy?.mockRestore()
		destroySpy?.mockRestore()
		logSpy?.mockRestore()
		globalThis.fetch = originalFetch
		jest.useRealTimers()
	})

	function installBlockTransport(
		onRpc: (item: RpcPayloadItem, provider: ethers.JsonRpcProvider) => Promise<unknown>,
		opts?: { delayOnBlock?: () => Promise<void> },
	) {
		expect(ethersPkg.JsonRpcProvider).toBe(actualEthers.JsonRpcProvider)
		const actualOn = actualEthers.JsonRpcProvider.prototype.on
		const actualDestroy = actualEthers.JsonRpcProvider.prototype.destroy
		destroySpy = jest.spyOn(ethers.JsonRpcProvider.prototype, 'destroy').mockImplementation(function (this: ethers.JsonRpcProvider) {
			return actualDestroy.call(this)
		})
		onSpy = jest.spyOn(ethers.JsonRpcProvider.prototype, 'on').mockImplementation(function (
			this: ethers.JsonRpcProvider,
			event: ethers.ProviderEvent,
			listener: ethers.Listener,
		) {
			if (event === 'block' && !blockProviders.includes(this)) {
				blockProviders.push(this)
			}
			if (event === 'block' && opts?.delayOnBlock) {
				const self = this
				return opts.delayOnBlock().then(() => actualOn.call(self, event, listener)) as unknown as ethers.JsonRpcProvider
			}
			return actualOn.call(this, event, listener)
		})
		sendSpy = jest.spyOn(ethers.JsonRpcProvider.prototype, '_send').mockImplementation(async function (
			this: ethers.JsonRpcProvider,
			payload: RpcPayloadItem | RpcPayloadItem[],
		) {
			const items = Array.isArray(payload) ? payload : [payload]
			const res = []
			for (const item of items) {
				const result = await onRpc(item, this)
				res.push({ id: item.id, jsonrpc: '2.0', result })
			}
			return res
		})
	}

	test('network probe failure while mounted produces zero eth_chainId retries; unmount destroys provider and clears listeners', async () => {
		let blockProviderChainIdRetries = 0
		let sawFirstFailure = false
		let blockNumberCalls = 0
		installBlockTransport(async (item) => {
			if (item.method === 'eth_chainId') {
				if (sawFirstFailure) blockProviderChainIdRetries += 1
				sawFirstFailure = true
				throw new Error('network probe refused')
			}
			if (item.method === 'eth_blockNumber') {
				blockNumberCalls += 1
				throw new Error('rpc down')
			}
			throw new Error(`unexpected_rpc_${item.method}`)
		})

		const view = render(
			<DaemonProvider>
				<div />
			</DaemonProvider>,
		)
		await advanceFakeMs(2500)
		expect(blockProviders).toHaveLength(1)
		const blockProvider = blockProviders[0]
		expect(blockProviderChainIdRetries).toBe(0)
		expect(blockNumberCalls).toBeGreaterThanOrEqual(1)

		view.unmount()
		await advanceFakeMs(100)
		expect(blockProvider.destroyed).toBe(true)
		expect(await blockProvider.listenerCount('block')).toBe(0)
		expect(unexpectedHttpRequests).toEqual([])
	})

	test('polls increasing blocks while mounted, stops after unmount, and creates fresh provider on remount', async () => {
		let blockNum = 100
		let blockNumberCalls = 0
		installBlockTransport(async (item) => {
			if (item.method === 'eth_chainId') return '0x36ca6'
			if (item.method === 'eth_blockNumber') {
				blockNumberCalls += 1
				return `0x${(blockNum++).toString(16)}`
			}
			throw new Error(`unexpected_rpc_${item.method}`)
		})

		const v1 = render(
			<DaemonProvider>
				<div />
			</DaemonProvider>,
		)
		await advanceFakeMs(8500, 200)
		expect(blockProviders).toHaveLength(1)
		expect(blockNumberCalls).toBeGreaterThanOrEqual(2)

		v1.unmount()
		await advanceFakeMs(100)
		const callsAtUnmount = blockNumberCalls
		expect(blockProviders[0].destroyed).toBe(true)
		expect(await blockProviders[0].listenerCount('block')).toBe(0)

		await advanceFakeMs(8500, 200)
		expect(blockNumberCalls).toBe(callsAtUnmount)

		const v2 = render(
			<DaemonProvider>
				<div />
			</DaemonProvider>,
		)
		await advanceFakeMs(200)
		expect(blockProviders).toHaveLength(2)
		expect(blockProviders[1]).not.toBe(blockProviders[0])
		expect(blockProviders[1].destroyed).toBe(false)
		expect(blockNumberCalls).toBeGreaterThan(callsAtUnmount)
		v2.unmount()
		await advanceFakeMs(100)
		expect(blockProviders[1].destroyed).toBe(true)
		expect(unexpectedHttpRequests).toEqual([])
	})

	test('unmount while async on(block) registration is pending removes late listener and destroys provider', async () => {
		let releaseOnBlock!: () => void
		let blockNumberCalls = 0
		installBlockTransport(
			async (item) => {
				if (item.method === 'eth_chainId') return '0x36ca6'
				if (item.method === 'eth_blockNumber') {
					blockNumberCalls += 1
					return '0x64'
				}
				throw new Error(`unexpected_rpc_${item.method}`)
			},
			{
				delayOnBlock: () => new Promise<void>((r) => { releaseOnBlock = r }),
			},
		)

		const view = render(
			<DaemonProvider>
				<div />
			</DaemonProvider>,
		)
		await advanceFakeMs(50)
		expect(blockProviders).toHaveLength(1)
		const p = blockProviders[0]

		view.unmount()
		await advanceFakeMs(50)
		releaseOnBlock()
		await advanceFakeMs(500)

		expect(p.destroyed).toBe(true)
		expect(await p.listenerCount('block')).toBe(0)
		const callsAfterUnmount = blockNumberCalls
		await advanceFakeMs(8500, 200)
		expect(blockNumberCalls).toBe(callsAfterUnmount)
		expect(unexpectedHttpRequests).toEqual([])
	})

	test('React.StrictMode remount destroys first provider and leaves only active second provider', async () => {
		installBlockTransport(async (item) => {
			if (item.method === 'eth_chainId') return '0x36ca6'
			if (item.method === 'eth_blockNumber') return '0x65'
			throw new Error(`unexpected_rpc_${item.method}`)
		})

		const view = render(
			<React.StrictMode>
				<DaemonProvider>
					<div />
				</DaemonProvider>
			</React.StrictMode>,
		)
		await advanceFakeMs(100)
		expect(blockProviders).toHaveLength(2)
		expect(blockProviders[0].destroyed).toBe(true)
		expect(await blockProviders[0].listenerCount('block')).toBe(0)
		expect(blockProviders[1].destroyed).toBe(false)
		expect(await blockProviders[1].listenerCount('block')).toBe(1)

		view.unmount()
		await advanceFakeMs(100)
		expect(blockProviders[1].destroyed).toBe(true)
		expect(await blockProviders[1].listenerCount('block')).toBe(0)
		expect(unexpectedHttpRequests).toEqual([])
	})
})
