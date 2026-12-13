/**
 * @jest-environment node
 */
jest.unmock('ethers')
jest.unmock('@/utils/membershipKyc')
jest.unmock('@/services/infraNodeTable')

import * as ethersPkg from 'ethers'
import { ethers, Wallet, ZeroHash } from 'ethers'
import { generateKey } from 'openpgp'
import { webcrypto } from 'node:crypto'

if (!(globalThis as { crypto?: unknown }).crypto) {
	;(globalThis as { crypto?: unknown }).crypto = webcrypto
}
import {
	membershipIssueNeedsKyc,
	membershipJoinShouldShowKyc,
	membershipKycAlreadyLinked,
	saveMembershipKycAndLink,
} from '@/utils/membershipKyc'

const actualEthers = jest.requireActual<typeof import('ethers')>('ethers')

const CARD_ADDR = '0x6666666666666666666666666666666666666666'
const WALLET_ADDR = '0x7777777777777777777777777777777777777777'
const ADMIN_1 = '0x8888888888888888888888888888888888888888'
const ADMIN_2 = '0x9999999999999999999999999999999999999999'
const FACTORY_GW = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'

const cardIface = new ethers.Interface([
	'function kycIpfsHashOf(address) view returns (bytes32)',
	'function activeMembershipId(address) view returns (uint256)',
	'function getAdminListWithMetadata() view returns (address[] admins, string[] metadatas, address[] parents)',
	'function factoryGateway() view returns (address)',
])
const pgpIface = new ethers.Interface([
	'function searchKey(address) view returns (string userPgpKeyID, string userPublicKeyArmored, string routePgpKeyID, string routePublicKeyArmored, bool routeOnline)',
])

const SEL_ACTIVE_MEMBERSHIP = cardIface.getFunction('activeMembershipId')!.selector.toLowerCase()
const SEL_KYC_HASH = cardIface.getFunction('kycIpfsHashOf')!.selector.toLowerCase()
const SEL_ADMINS = cardIface.getFunction('getAdminListWithMetadata')!.selector.toLowerCase()
const SEL_FACTORY_GW = cardIface.getFunction('factoryGateway')!.selector.toLowerCase()
const SEL_SEARCH_KEY = pgpIface.getFunction('searchKey')!.selector.toLowerCase()

const POLICY_BODY = {
	metadata: {
		name: 'Synthetic Club',
		shareTokenMetadata: {
			kyc: {
				fields: { name: 'required', phone: 'off', email: 'off' },
			},
		},
	},
}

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

describe('B3 membershipKyc RPC lifecycle and fault semantics', () => {
	const originalFetch = globalThis.fetch
	let sendSpy: jest.SpyInstance | undefined
	let destroySpy: jest.SpyInstance | undefined
	let kycProviders: ethers.JsonRpcProvider[] = []
	let unexpectedHttpRequests: string[] = []
	let logSpy: jest.SpyInstance | undefined

	let allowChainIdRecovery = false
	let usingFakeTimers = true
	const allTrackedProviders: ethers.JsonRpcProvider[] = []
	let adminPublicKeyArmor = ''

	beforeAll(async () => {
		const { publicKey } = await generateKey({ type: 'ecc', curve: 'curve25519Legacy', userIDs: [{ name: 'admin' }] })
		adminPublicKeyArmor = publicKey
	})

	beforeEach(() => {
		jest.useFakeTimers()
		usingFakeTimers = true
		allowChainIdRecovery = false
		kycProviders = []
		unexpectedHttpRequests = []
		logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined)
	})

	afterEach(async () => {
		if (usingFakeTimers && kycProviders.some((p) => !p.destroyed)) {
			allowChainIdRecovery = true
			await advanceFakeMs(1200, 100)
		}
		for (const p of kycProviders) {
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
			if (!kycProviders.includes(this)) kycProviders.push(this)
			const items = Array.isArray(payload) ? payload : [payload]
			const res = []
			for (const item of items) {
				const result = await onRpc(item, this)
				res.push({ id: item.id, jsonrpc: '2.0', result })
			}
			return res
		})
	}

	test('controlled RPC failure yields zero eth_chainId retries, destroys providers, returns unavailable, and submits nothing', async () => {
		let kycChainIdRetries = 0
		let sawFirstFailure = false
		let externalSubmitCalls = 0
		let mode: 'chainId_fail' | 'rpc_fail' = 'chainId_fail'

		globalThis.fetch = jest.fn(async (input: RequestInfo | URL) => {
			const url = String(input)
			if (url.includes('/api/cardMetadata')) {
				return { ok: true, json: async () => POLICY_BODY } as Response
			}
			if (url.includes('/api/linkMembershipKyc') || url.includes('/api/storageFragment')) {
				externalSubmitCalls += 1
				return { ok: true, json: async () => ({ success: true }) } as Response
			}
			unexpectedHttpRequests.push(url)
			throw new Error(`unexpected_http:${url}`)
		}) as typeof globalThis.fetch

		installRpcTransport(async (item) => {
			if (item.method === 'eth_chainId') {
				if (allowChainIdRecovery) return '0x36ca6'
				if (mode === 'chainId_fail') {
					if (sawFirstFailure) kycChainIdRetries += 1
					sawFirstFailure = true
					throw new Error('network probe refused')
				}
				return '0x36ca6'
			}
			if (item.method === 'eth_call') {
				if (allowChainIdRecovery) return cardIface.encodeFunctionResult('activeMembershipId', [0n])
				const sel = ((item.params?.[0] as { data?: string } | undefined)?.data ?? '').slice(0, 10).toLowerCase()
				if (sel === SEL_ACTIVE_MEMBERSHIP) throw new Error('activeMembershipId rpc failed')
				if (sel === SEL_KYC_HASH) throw new Error('kycIpfsHashOf rpc failed')
			}
			throw new Error(`unexpected_rpc_${item.method}`)
		})

		const runCheck = async (fn: () => Promise<boolean>): Promise<'needs_kyc' | 'not_needed' | 'unavailable'> => {
			try {
				return (await fn()) ? 'needs_kyc' : 'not_needed'
			} catch {
				return 'unavailable'
			}
		}

		mode = 'chainId_fail'
		let kycCheckOutcome: 'needs_kyc' | 'not_needed' | 'unavailable' = 'not_needed'
		const p1 = runCheck(() => membershipJoinShouldShowKyc(CARD_ADDR, [WALLET_ADDR])).then((o) => {
			kycCheckOutcome = o
		})
		await advanceFakeMs(2500)
		await p1
		expect(kycChainIdRetries).toBe(0)
		expect(kycProviders).toHaveLength(1)
		expect(kycProviders.every((p) => p.destroyed)).toBe(true)
		expect(kycCheckOutcome).toBe('unavailable')
		expect(externalSubmitCalls).toBe(0)

		mode = 'rpc_fail'
		let kycCheckOutcome2: 'needs_kyc' | 'not_needed' | 'unavailable' = 'not_needed'
		const p2 = runCheck(() => membershipIssueNeedsKyc(CARD_ADDR, WALLET_ADDR)).then((o) => {
			kycCheckOutcome2 = o
		})
		await advanceFakeMs(100)
		await p2
		expect(kycCheckOutcome2).toBe('unavailable')
		expect(kycProviders.every((p) => p.destroyed)).toBe(true)
		expect(externalSubmitCalls).toBe(0)
		expect(unexpectedHttpRequests).toEqual([])
	})

	test('covers no policy, active member, confirmed zero unlinked, and already linked with full provider cleanup', async () => {
		let hasPolicy = false
		let activeMembership = 0n
		let kycHash: string = ZeroHash

		globalThis.fetch = jest.fn(async (input: RequestInfo | URL) => {
			const url = String(input)
			if (url.includes('/api/cardMetadata')) {
				return {
					ok: true,
					json: async () => (hasPolicy ? POLICY_BODY : { metadata: { name: 'No KYC' } }),
				} as Response
			}
			unexpectedHttpRequests.push(url)
			throw new Error(`unexpected_http:${url}`)
		}) as typeof globalThis.fetch

		installRpcTransport(async (item) => {
			if (item.method === 'eth_chainId') return '0x36ca6'
			if (item.method === 'eth_call') {
				const sel = ((item.params?.[0] as { data?: string } | undefined)?.data ?? '').slice(0, 10).toLowerCase()
				if (sel === SEL_ACTIVE_MEMBERSHIP) return cardIface.encodeFunctionResult('activeMembershipId', [activeMembership])
				if (sel === SEL_KYC_HASH) return cardIface.encodeFunctionResult('kycIpfsHashOf', [kycHash])
			}
			throw new Error(`unexpected_rpc_${item.method}`)
		})

		// No policy -> 0 providers created.
		hasPolicy = false
		expect(await membershipIssueNeedsKyc(CARD_ADDR, WALLET_ADDR)).toBe(false)
		expect(kycProviders).toHaveLength(0)

		// Active membership >= 100 -> false, provider destroyed.
		hasPolicy = true
		activeMembership = 100n
		const rMember = membershipIssueNeedsKyc(CARD_ADDR, WALLET_ADDR)
		await advanceFakeMs(100)
		expect(await rMember).toBe(false)
		expect(kycProviders).toHaveLength(1)
		expect(kycProviders.every((p) => p.destroyed)).toBe(true)

		// Confirmed zero membership + unlinked KYC -> true, providers destroyed.
		activeMembership = 0n
		kycHash = ZeroHash
		const rNeed = membershipIssueNeedsKyc(CARD_ADDR, WALLET_ADDR)
		await advanceFakeMs(100)
		expect(await rNeed).toBe(true)
		expect(kycProviders.every((p) => p.destroyed)).toBe(true)

		// Already linked -> membershipKycAlreadyLinked true, membershipIssueNeedsKyc false.
		kycHash = `0x${'ab'.repeat(32)}`
		const rLinked = membershipKycAlreadyLinked(CARD_ADDR, WALLET_ADDR)
		await advanceFakeMs(100)
		expect(await rLinked).toBe(true)
		const rNoNeed = membershipIssueNeedsKyc(CARD_ADDR, WALLET_ADDR)
		await advanceFakeMs(100)
		expect(await rNoNeed).toBe(false)
		expect(kycProviders.every((p) => p.destroyed)).toBe(true)
		expect(unexpectedHttpRequests).toEqual([])
	})

	test('saveMembershipKycAndLink releases admin batch provider before upload, releases factory provider, and rejects admin read failure', async () => {
		jest.useRealTimers()
		usingFakeTimers = false
		const publicKey = adminPublicKeyArmor
		const signerWallet = Wallet.createRandom()
		let providersDestroyedAtIpfsUpload = false
		let linkCalls = 0
		let searchFailureMode = false
		let factoryFailureMode = false

		globalThis.fetch = jest.fn(async (input: RequestInfo | URL) => {
			const url = String(input)
			if (url.includes('/api/storageFragment')) {
				providersDestroyedAtIpfsUpload = kycProviders.length > 0 && kycProviders.every((p) => p.destroyed)
				return { ok: true, json: async () => ({ ok: true }) } as Response
			}
			if (url.includes('/api/linkMembershipKyc')) {
				linkCalls += 1
				return { ok: true, json: async () => ({ success: true }) } as Response
			}
			unexpectedHttpRequests.push(url)
			throw new Error(`unexpected_http:${url}`)
		}) as typeof globalThis.fetch

		installRpcTransport(async (item) => {
			if (item.method === 'eth_chainId') return '0x36ca6'
			if (item.method === 'eth_call') {
				const sel = ((item.params?.[0] as { data?: string } | undefined)?.data ?? '').slice(0, 10).toLowerCase()
				if (sel === SEL_ADMINS) {
					return cardIface.encodeFunctionResult('getAdminListWithMetadata', [[ADMIN_1, ADMIN_2], ['', ''], [ethers.ZeroAddress, ethers.ZeroAddress]])
				}
				if (sel === SEL_SEARCH_KEY) {
					if (searchFailureMode) throw new Error('searchKey rpc unavailable')
					return pgpIface.encodeFunctionResult('searchKey', ['k1', publicKey, '', '', false])
				}
				if (sel === SEL_FACTORY_GW) {
					if (factoryFailureMode) throw new Error('factoryGateway rpc unavailable')
					return cardIface.encodeFunctionResult('factoryGateway', [FACTORY_GW])
				}
			}
			throw new Error(`unexpected_rpc_${item.method}`)
		})

		const baseParams = {
			cardAddress: CARD_ADDR,
			privateKey: signerWallet.privateKey,
			fullName: 'Test Member',
			phone: '',
			email: '',
			privacyConsent: true,
			emailOffers: false,
			smsOffers: false,
			signerKind: 'wallet' as const,
			subjectWallet: signerWallet.address,
		}

		await saveMembershipKycAndLink(baseParams)
		expect(providersDestroyedAtIpfsUpload).toBe(true)
		expect(linkCalls).toBe(1)
		// Admin batch uses 1 provider + factoryGateway uses 1 provider = 2 total.
		expect(kycProviders).toHaveLength(2)
		expect(kycProviders.every((p) => p.destroyed)).toBe(true)

		// Admin searchKey RPC failure must not be misreported as "No merchant admin has a registered encryption key".
		searchFailureMode = true
		const adminErr = await saveMembershipKycAndLink(baseParams).catch((e) => e as Error)
		expect(adminErr).toBeInstanceOf(Error)
		expect(adminErr.message).not.toContain('No merchant admin has a registered encryption key')
		expect(kycProviders.every((p) => p.destroyed)).toBe(true)

		// factoryGateway RPC failure destroys provider and skips linkMembershipKyc.
		searchFailureMode = false
		factoryFailureMode = true
		const factoryErr = await saveMembershipKycAndLink(baseParams).catch((e) => e)
		expect(factoryErr).toBeInstanceOf(Error)
		expect(linkCalls).toBe(1)
		expect(kycProviders.every((p) => p.destroyed)).toBe(true)
		expect(unexpectedHttpRequests).toEqual([])
	})
})
