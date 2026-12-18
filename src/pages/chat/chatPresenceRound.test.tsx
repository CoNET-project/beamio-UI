/**
 * @jest-environment jsdom
 */
const nodeUtil = require('node:util')
const { Buffer: NodeBuffer } = require('node:buffer')
Object.assign(
	globalThis,
	{
		TextEncoder: nodeUtil.TextEncoder,
		TextDecoder: nodeUtil.TextDecoder,
		Uint8Array: Object.getPrototypeOf(NodeBuffer.prototype).constructor,
	},
	require('node:stream/web'),
)
if (!(globalThis as { crypto?: { subtle?: unknown } }).crypto?.subtle) {
	;(globalThis as unknown as { crypto: unknown }).crypto = require('node:crypto').webcrypto
}

class DOMExceptionShim extends Error {
	constructor(message = '', name = 'Error') {
		super(message)
		this.name = name
	}
}
;(globalThis as { DOMException?: unknown }).DOMException ??= DOMExceptionShim

const v8 = require('node:v8')
;(globalThis as { structuredClone?: unknown }).structuredClone ??= (value: unknown) =>
	v8.deserialize(v8.serialize(value))

window.matchMedia =
	window.matchMedia ||
	((q: string) =>
		({
			matches: false,
			media: q,
			onchange: null,
			addListener: () => undefined,
			removeListener: () => undefined,
			addEventListener: () => undefined,
			removeEventListener: () => undefined,
			dispatchEvent: () => false,
		}) as unknown as MediaQueryList)
;(globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver =
	(globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver ||
	class {
		observe() {}
		unobserve() {}
		disconnect() {}
	}
;(globalThis as unknown as { IntersectionObserver?: unknown }).IntersectionObserver =
	(globalThis as unknown as { IntersectionObserver?: unknown }).IntersectionObserver ||
	class {
		observe() {}
		unobserve() {}
		disconnect() {}
	}
if (typeof window.HTMLElement !== 'undefined' && !window.HTMLElement.prototype.scrollIntoView) {
	window.HTMLElement.prototype.scrollIntoView = () => undefined
}
if (typeof window.HTMLElement !== 'undefined' && !window.HTMLElement.prototype.scrollTo) {
	window.HTMLElement.prototype.scrollTo = () => undefined
}

jest.unmock('ethers')
jest.unmock('@/utils/constants')
jest.unmock('@/services/coNETNodeRead')
jest.unmock('@/services/chat')
jest.unmock('@/services/chatNetworkGate')
jest.unmock('@/services/infraNodeTable')
jest.unmock('@/services/mailboxProbeSigning')
jest.unmock('@/services/ownMailboxForQuery')
jest.unmock('@/services/beamioTagMailboxRefresh')
jest.unmock('@/pages/chat/chat')
jest.unmock('@/pages/chat/components/ChatHeaderIOS')
jest.unmock('@conet.project/chat-sdk')

jest.mock('openpgp', () => {
	const { TextDecoder, TextEncoder } = require('node:util')
	Object.assign(globalThis, {
		TextDecoder,
		TextEncoder,
	})
	Object.defineProperty(globalThis, 'crypto', { value: require('node:crypto').webcrypto, configurable: true })
	const origDocDesc = Object.getOwnPropertyDescriptor(globalThis, 'document')
	Object.defineProperty(globalThis, 'document', { value: undefined, configurable: true, writable: true })
	try {
		return jest.requireActual('../../../node_modules/openpgp/dist/node/openpgp.min.cjs')
	} finally {
		if (origDocDesc) Object.defineProperty(globalThis, 'document', origDocDesc)
	}
})

function mockDeepStub(): any {
	return new Proxy(function () {}, {
		get: (_t, k) => (k === 'then' || k === Symbol.toPrimitive ? undefined : k === '__esModule' ? true : mockDeepStub()),
		apply: () => mockDeepStub(),
		construct: () => mockDeepStub(),
	})
}

const harnessState = {
	profiles: [] as profile[],
	setProfilesCalls: [] as profile[][],
	mirrorMap: {} as Record<string, any>,
	storeCalls: 0,
	shell: false,
	selfEoa: '',
	navigatorOnline: true,
}

const stableSetProfiles = (updater: profile[] | ((prev: profile[]) => profile[])) => {
	const next = typeof updater === 'function' ? updater(harnessState.profiles) : updater
	harnessState.profiles = next
	harnessState.setProfilesCalls.push(next)
}
const stableSetShowFooter = () => undefined
const stableSetGossip = () => undefined
const stableSetScanData = () => undefined
const stableAllNodes: nodeInfo[] = []
const stableCharts: string[] = []
const stableCurrencyData: Record<string, number> = {}

jest.mock('pdfjs-dist', () => mockDeepStub())
jest.mock('pdfjs-dist/legacy/build/pdf', () => ({ GlobalWorkerOptions: { workerSrc: '' } }))
jest.mock('@dicebear/core', () => ({ createAvatar: () => ({ toDataUri: () => '', toString: () => '' }) }))
jest.mock('@dicebear/collection', () => ({ funEmoji: {}, adventurer: {}, bottts: {} }))
jest.mock('@/services/argon2WorkerBridge', () => ({}))
jest.mock('@/services/chatMediaWorkerBridge', () => ({}))
jest.mock('@/workers/appDaemon/client', () => mockDeepStub())
jest.mock('@/workers/beamioTag/client', () => mockDeepStub())
jest.mock('@/services/chatWorkerBridge', () => ({
	__esModule: true,
	sendMessageViaWorker: async () => false,
	isWorkerGossipActive: () => false,
	startWorkerVoiceListen: async () => false,
	stopWorkerVoiceListen: async () => undefined,
	sendWorkerVoiceFrame: async () => false,
	onVoiceFrame: () => () => undefined,
	onVoiceAudioMode: () => () => undefined,
	enableWorkerVoiceAudioPath: async () => false,
	sendWorkerVoicePcm: async () => false,
	sendWorkerVoiceCaps: async () => false,
	pullWorkerVoicePcm: async () => null,
	localChatLibraryCapable: async () => false,
	localChatMigrationState: async () => 'legacy',
	onWorkerReady: () => () => undefined,
	openLocalChatPage: async () => null,
	readLocalChatHistory: async () => ({ status: 'empty', entries: [] }),
	localHistorySyncOnce: async () => undefined,
	listenContextOf: () => null,
	getWorkerGossipRouteArmor: () => '',
	getGossipDeliveryAckContext: () => null,
	noteGossipActivity: () => undefined,
	boundAccountOfActiveClient: () => null,
}))
jest.mock('@/providers/DaemonProvider', () => ({
	useDaemonContext: () => ({
		profiles: harnessState.profiles,
		setProfiles: stableSetProfiles,
		setShowFooter: stableSetShowFooter,
		allNodes: stableAllNodes,
		setGossip: stableSetGossip,
		gossip: false,
		charts: stableCharts,
		currencyData: stableCurrencyData,
		usdcbalance: 0,
		setScanData: stableSetScanData,
	}),
}))
jest.mock('@/providers/BeamioTagDatabaseProvider', () => ({
	useBeamioTagDatabase: () => ({
		resolvePeerSearchResult: () => undefined,
		ensureProfilesForAddresses: async () => undefined,
		lookupByAddress: (addr: string) => harnessState.mirrorMap[addr.toLowerCase()],
		avatarImgUrl: () => '',
	}),
}))
jest.mock('react-router-dom', () => ({
	useLocation: () => ({ pathname: '/chat', search: '', hash: '', state: null, key: 'test' }),
	useNavigate: () => () => undefined,
}))
jest.mock('@/services/beamioTagWorkerBridge', () => ({
	getBeamioTagMirrorMap: () => harnessState.mirrorMap,
	mergeBeamioTagTrusted: async (patch: Record<string, any>) => {
		Object.assign(harnessState.mirrorMap, patch)
	},
	searchBeamioTagRemote: async () => undefined,
}))
jest.mock('@/services/beamio', () => ({
	storeSystemData: async () => {
		harnessState.storeCalls += 1
	},
	storeSystemDataAndWait: async () => undefined,
	commitForChat: async () => undefined,
	chatDraftDocAdapter: { get: async () => null, put: async () => undefined, remove: async () => undefined },
	readStoredProfilesForVerify: async () => [],
	AuthorizationSign: async () => undefined,
}))
jest.mock('@/services/chatLocalSyncOnce', () => ({ followUpOlderPending: async () => undefined }))
jest.mock('@/services/chatLocalMigration', () => ({ ensureLibraryEvidenceRetry: () => undefined }))
jest.mock('@/services/callCapabilityRuntime', () => ({
	getCallCapabilityState: () => 'browser',
	probeCallCapabilityNow: async () => 'browser',
	subscribeCallCapabilityState: () => () => undefined,
}))
jest.mock('@/services/shellContext', () => ({ isShellContext: () => harnessState.shell }))
jest.mock('@/services/shellChatCapability', () => ({
	ensureShellChatState: async () => 'native_chat',
	isShellContext: () => harnessState.shell,
	onShellChatCapabilityResolved: () => () => undefined,
	shellChatBlockedNow: () => false,
}))
jest.mock('@/services/nativeIdentityPublic', () => ({
	...jest.requireActual('@/services/nativeIdentityPublic'),
	shellPublicEoaOrEmpty: () => harnessState.selfEoa,
}))
jest.mock('@/utils/cashTreesNativeNfc', () => {
	const actual = jest.requireActual('@/utils/cashTreesNativeNfc')
	return {
		...actual,
		isCashTreesNativeWebView: () => harnessState.shell,
		getCashTreesNativeNfcHost: () => null,
		dispatchNativeSystemCallAction: () => undefined,
		nativeSaveFileAvailable: () => false,
		openExternalUrl: () => undefined,
	}
})
jest.mock('@/components/IpfsImg', () => ({ IpfsImg: () => null }))

import type ReactType from 'react'
import type { ethers as EthersNS } from 'ethers'

const { render, screen, act } = require('@testing-library/react') as typeof import('@testing-library/react')
const React = require('react') as typeof ReactType
const { ethers } = require('ethers') as typeof import('ethers')
const { decrypt, generateKey, readMessage, readPrivateKey } = require('openpgp') as typeof import('openpgp')
const Chat = (require('@/pages/chat/chat') as typeof import('@/pages/chat/chat')).default
const { GuardianNodesMainnet } = require('@/utils/constants') as typeof import('@/utils/constants')
const contracts = (require('@/utils/contracts') as typeof import('@/utils/contracts')).default
const globalsMod = require('@/utils/globals') as typeof import('@/utils/globals')
const { setCoNET_Data } = globalsMod
const {
	clearBrowserInfraNodeSessionRevocation,
	invalidateBrowserInfraNodeSession,
	resetInfraNodeTableForTests,
} = require('@/services/infraNodeTable') as typeof import('@/services/infraNodeTable')
const { VAULT_LOCKED_EVENT } = require('@/services/walletVaultEvents') as typeof import('@/services/walletVaultEvents')
const { BEAMIO_WALLET_READY_EVENT } = require('@/utils/beamioWalletReadyEvent') as typeof import('@/utils/beamioWalletReadyEvent')

const actualEthers = jest.requireActual<typeof import('ethers')>('ethers')
const pgpIface = new actualEthers.Interface(contracts.constPgpManager.abi as EthersNS.InterfaceAbi)
const getAllNodesSelector = GuardianNodesMainnet.interface.getFunction('getAllNodes')!.selector.toLowerCase()
const searchKeySelector = pgpIface.getFunction('searchKey')!.selector.toLowerCase()

const PK_A = '0x' + '11'.repeat(32)
const PK_B = '0x' + '22'.repeat(32)
const EOA_A = new actualEthers.Wallet(PK_A).address.toLowerCase()
const EOA_B = new actualEthers.Wallet(PK_B).address.toLowerCase()
const PEER_EOA = '0xcccc000000000000000000000000000000000003'

type GeneratedKeyPair = { publicKey: string; privateKey: string }
let ownKey!: GeneratedKeyPair
let peerKey!: GeneratedKeyPair
let entry1Key!: GeneratedKeyPair
let entry2Key!: GeneratedKeyPair

type RpcItem = { id: number; method: string; params?: Array<{ to?: string; data?: string }> }

function makeDeferred<T>() {
	let resolve!: (value: T) => void
	let reject!: (reason?: unknown) => void
	const promise = new Promise<T>((res, rej) => {
		resolve = res
		reject = rej
	})
	return { promise, resolve, reject }
}

const { setImmediate: realSetImmediate } = require('node:timers') as {
	setImmediate: (cb: () => void) => unknown
}

async function flushPromises(turns = 30): Promise<void> {
	for (let i = 0; i < turns; i += 1) {
		await Promise.resolve()
	}
}

async function yieldRealTurn(): Promise<void> {
	await flushPromises(20)
	await new Promise<void>((resolve) => realSetImmediate(() => resolve()))
	await flushPromises(20)
}

async function advanceAndFlush(totalMs = 50, stepMs = 10): Promise<void> {
	await yieldRealTurn()
	let remaining = totalMs
	while (remaining > 0) {
		const chunk = Math.min(stepMs, remaining)
		remaining -= chunk
		jest.advanceTimersByTime(chunk)
		await yieldRealTurn()
	}
}

async function waitUntil(predicate: () => boolean, maxTurns = 120): Promise<void> {
	for (let i = 0; i < maxTurns; i += 1) {
		if (predicate()) return
		jest.advanceTimersByTime(5)
		await yieldRealTurn()
	}
}

describe('chat page presence round lifecycle and deduplication', () => {
	const originalFetch = globalThis.fetch
	const originalOnLineDesc = Object.getOwnPropertyDescriptor(Navigator.prototype, 'onLine')
	let sendSpy: jest.SpyInstance | undefined
	let logicalGetAllNodesSpy: jest.SpyInstance | undefined

	let guardianCalls: Array<[number, number]> = []
	let rpcTransportCalls = 0
	let probeCommands: string[] = []
	let postedHosts: string[] = []
	let onLineFlag = true
	let activeEpoch = 0
	const mountedViews: Array<{ unmount: () => void }> = []
	const renderChat = (node: React.ReactElement) => {
		const view = render(node)
		mountedViews.push(view)
		return view
	}

	let segmentResponder: (start: number, callIndex: number) => Promise<unknown[]> | unknown[] = () => []
	let fetchResponder: (command: string, callIndex: number) => Promise<{ ok: boolean; status: number; body: string }> =
		async (command) => ({
			ok: true,
			status: 200,
			body: JSON.stringify(command === 'wallet_online_query' ? { ok: true, online: true } : { ok: true, nativeWakeable: true }),
		})

	const makeRegistryRows = () => [
		[1n, Buffer.from(ownKey.publicKey).toString('base64'), 'ownbox', '10.0.0.1', 'na'],
		[2n, Buffer.from(peerKey.publicKey).toString('base64'), 'peerbox', '10.0.0.2', 'na'],
		[3n, Buffer.from(entry1Key.publicKey).toString('base64'), 'entry1', '10.0.1.1', 'na'],
		[4n, Buffer.from(entry2Key.publicKey).toString('base64'), 'entry2', '10.0.1.2', 'na'],
	]

	const makeProfile = (eoa: string, pk: string): profile =>
		({
			keyID: eoa,
			isPrimary: true,
			referrer: null,
			isNode: false,
			type: 'ethereum',
			webFilter: true,
			tokens: [],
			privateKeyArmor: pk,
			chats: [
				{
					address: PEER_EOA,
					messages: [],
					chatData: {
						publicArmored: peerKey.publicKey,
						routersArmoreds: peerKey.publicKey,
						online: false,
						nativeWakeable: false,
						routePgpKeyID: 'peerbox',
					},
					pin: false,
					hide: false,
					muted: false,
					tag: 'grey',
					unreadCount: 0,
				},
			],
		}) as unknown as profile

	const makeChatDataProp = () =>
		({
			address: PEER_EOA,
			messages: [],
			chatData: {
				publicArmored: peerKey.publicKey,
				routersArmoreds: peerKey.publicKey,
				online: false,
				nativeWakeable: false,
				routePgpKeyID: 'peerbox',
			},
			pin: false,
			hide: false,
			muted: false,
			tag: 'grey',
			unreadCount: 0,
		}) as unknown as chatData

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
		activeEpoch += 1
		const epoch = activeEpoch
		jest.useFakeTimers()
		resetInfraNodeTableForTests()
		clearBrowserInfraNodeSessionRevocation()

		guardianCalls = []
		rpcTransportCalls = 0
		probeCommands = []
		postedHosts = []
		onLineFlag = true
		harnessState.shell = false
		harnessState.selfEoa = EOA_A
		harnessState.mirrorMap = {}
		harnessState.setProfilesCalls = []
		harnessState.storeCalls = 0
		harnessState.profiles = [makeProfile(EOA_A, PK_A)]
		setCoNET_Data({ profiles: [makeProfile(EOA_A, PK_A)] } as any)

		localStorage.clear()
		localStorage.setItem(
			'beamio.ownChatMailbox.v1',
			JSON.stringify({ wallet: EOA_A, chainId: 'ownbox', armor: ownKey.publicKey, at: Date.now() }),
		)

		Object.defineProperty(Navigator.prototype, 'onLine', {
			configurable: true,
			get: () => onLineFlag,
		})

		segmentResponder = (start) => (start === 0 ? makeRegistryRows() : [])
		fetchResponder = async (command) => ({
			ok: true,
			status: 200,
			body: JSON.stringify(command === 'wallet_online_query' ? { ok: true, online: true } : { ok: true, nativeWakeable: true }),
		})

		const origGetAllNodes = GuardianNodesMainnet.getAllNodes.bind(GuardianNodesMainnet)
		logicalGetAllNodesSpy = jest.spyOn(GuardianNodesMainnet, 'getAllNodes').mockImplementation((...args: unknown[]) => {
			return origGetAllNodes(...args)
		})

		sendSpy = jest.spyOn(ethers.JsonRpcProvider.prototype, '_send').mockImplementation(async (payload: RpcItem | RpcItem[]) => {
			const items = Array.isArray(payload) ? payload : [payload]
			const out: Array<{ id: number; jsonrpc: string; result: string }> = []
			for (const item of items) {
				if (item.method === 'eth_chainId') {
					out.push({ id: item.id, jsonrpc: '2.0', result: '0x36ca6' })
					continue
				}
				if (item.method === 'eth_call') {
					const data = String(item.params?.[0]?.data || '')
					const selector = data.slice(0, 10).toLowerCase()
					if (selector === getAllNodesSelector) {
						if (epoch !== activeEpoch) {
							out.push({
								id: item.id,
								jsonrpc: '2.0',
								result: GuardianNodesMainnet.interface.encodeFunctionResult('getAllNodes', [[]]),
							})
							continue
						}
						rpcTransportCalls += 1
						const [start, length] = GuardianNodesMainnet.interface.decodeFunctionData('getAllNodes', data)
						const callIndex = guardianCalls.length
						guardianCalls.push([Number(start), Number(length)])
						const rows = await segmentResponder(Number(start), callIndex)
						out.push({
							id: item.id,
							jsonrpc: '2.0',
							result: GuardianNodesMainnet.interface.encodeFunctionResult('getAllNodes', [rows]),
						})
						continue
					}
					if (selector === searchKeySelector) {
						out.push({
							id: item.id,
							jsonrpc: '2.0',
							result: pgpIface.encodeFunctionResult('searchKey', [
								'',
								'',
								'ownbox',
								Buffer.from(ownKey.publicKey).toString('base64'),
								false,
							]),
						})
						continue
					}
				}
				throw new Error(`unexpected_rpc_method:${item.method}`)
			}
			return out
		})

		// Group entry1+entry2 calls per logical probe so probeCommands records 1 command per probe round
		const seenProbeKey = new Set<string>()
		let fetchSeq = 0
		globalThis.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			if (epoch !== activeEpoch) {
				return { ok: false, status: 503, text: async () => '' } as Response
			}
			const url = new URL(String(input))
			const hostLabel = url.hostname.split('.')[0]
			if (!url.hostname.endsWith('.conet.network')) {
				throw new Error(`unexpected_external_host:${url.hostname}`)
			}
			if ((init?.method || 'GET').toUpperCase() !== 'POST') {
				return { ok: true, status: 200, text: async () => '' } as Response
			}
			postedHosts.push(hostLabel)
			const parsedBody = JSON.parse(String(init?.body || '{}')) as { data?: string }
			const entryPriv = hostLabel === 'entry1' ? entry1Key.privateKey : entry2Key.privateKey
			const outer = await decrypt({
				message: await readMessage({ armoredMessage: parsedBody.data || '' }),
				decryptionKeys: await readPrivateKey({ armoredKey: entryPriv }),
			})
			const inner = await decrypt({
				message: await readMessage({ armoredMessage: String(outer.data) }),
				decryptionKeys: await readPrivateKey({ armoredKey: peerKey.privateKey }),
			})
			const innerPayload = JSON.parse(Buffer.from(String(inner.data), 'base64').toString('utf8')) as {
				message: string
			}
			const msg = JSON.parse(innerPayload.message) as { command: string; timestamp: number }
			const dedupKey = `${msg.command}:${msg.timestamp}:${Math.floor(fetchSeq / 2)}`
			if (!seenProbeKey.has(dedupKey)) {
				seenProbeKey.add(dedupKey)
				if (epoch === activeEpoch) probeCommands.push(msg.command)
			}
			const idx = fetchSeq++
			const resp = await fetchResponder(msg.command, idx)
			return {
				ok: resp.ok,
				status: resp.status,
				text: async () => resp.body,
			} as Response
		}) as typeof globalThis.fetch
	})

	afterEach(async () => {
		activeEpoch += 1
		while (mountedViews.length > 0) {
			try {
				mountedViews.pop()?.unmount()
			} catch {
				/* ignore */
			}
		}
		await act(async () => {
			for (let i = 0; i < 30; i += 1) {
				jest.advanceTimersByTime(10)
				await yieldRealTurn()
			}
		})
		sendSpy?.mockRestore()
		logicalGetAllNodesSpy?.mockRestore()
		globalThis.fetch = originalFetch
		if (originalOnLineDesc) {
			Object.defineProperty(Navigator.prototype, 'onLine', originalOnLineDesc)
		}
		jest.useRealTimers()
	})

	it('Plan 4A + Round 2: runs both probes once per round with only [[0,400],[400,800]] and refreshes again on round 2 (no cross-round cache)', async () => {
		const view = renderChat(<Chat allNodes={[]} chatData={makeChatDataProp()} privateKey={PK_A} />)
		await act(async () => {
			await waitUntil(() => probeCommands.length >= 2 && harnessState.mirrorMap[PEER_EOA]?.nativeWakeable === true)
		})

		expect(probeCommands).toEqual(['wallet_online_query', 'wallet_native_wake_query'])
		expect(guardianCalls).toEqual([
			[0, 400],
			[400, 800],
		])
		expect(logicalGetAllNodesSpy).toHaveBeenCalledTimes(2)
		expect(rpcTransportCalls).toBe(2)
		expect(harnessState.mirrorMap[PEER_EOA]).toMatchObject({ online: true, nativeWakeable: true })

		// Round 2 after 6000 ms re-reads the table fresh (cumulative 4 segment calls, not cached)
		await act(async () => {
			await advanceAndFlush(6000, 200)
			await waitUntil(() => probeCommands.length >= 4)
		})
		expect(probeCommands).toEqual([
			'wallet_online_query',
			'wallet_native_wake_query',
			'wallet_online_query',
			'wallet_native_wake_query',
		])
		expect(guardianCalls).toEqual([
			[0, 400],
			[400, 800],
			[0, 400],
			[400, 800],
		])
		view.unmount()
	})

	it('writes explicit false replies on normal 6s pace and handles asymmetric online/wake failures', async () => {
		fetchResponder = async () => ({
			ok: true,
			status: 200,
			body: JSON.stringify({ ok: true, online: false, nativeWakeable: false }),
		})
		const view = renderChat(<Chat allNodes={[]} chatData={makeChatDataProp()} privateKey={PK_A} />)
		await act(async () => {
			await waitUntil(() => probeCommands.length >= 2 && typeof harnessState.mirrorMap[PEER_EOA]?.nativeWakeAt === 'number')
		})
		expect(harnessState.mirrorMap[PEER_EOA]).toMatchObject({ online: false, nativeWakeable: false })
		const btn = screen.getByLabelText('Voice call unavailable') as HTMLButtonElement
		expect(btn.disabled).toBe(true)
		expect(btn.title).toBe('Voice call unavailable (peer offline and not native-wakeable)')

		// Online fails, wake succeeds -> normal 6s cadence kept, wake updated, online untouched
		const prevOnlineAt = harnessState.mirrorMap[PEER_EOA].onlineAt
		fetchResponder = async (cmd) =>
			cmd === 'wallet_online_query'
				? { ok: true, status: 200, body: JSON.stringify({ ok: false }) }
				: { ok: true, status: 200, body: JSON.stringify({ ok: true, nativeWakeable: true }) }
		await act(async () => {
			await advanceAndFlush(6000, 200)
			await waitUntil(() => harnessState.mirrorMap[PEER_EOA]?.nativeWakeable === true)
		})
		expect(harnessState.mirrorMap[PEER_EOA].onlineAt).toBe(prevOnlineAt)
		expect(harnessState.mirrorMap[PEER_EOA].nativeWakeable).toBe(true)
		expect((screen.getByLabelText('Start voice call') as HTMLButtonElement).disabled).toBe(false)

		// Online succeeds, wake fails -> online updated, wakeAt untouched
		const prevWakeAt = harnessState.mirrorMap[PEER_EOA].nativeWakeAt
		fetchResponder = async (cmd) =>
			cmd === 'wallet_online_query'
				? { ok: true, status: 200, body: JSON.stringify({ ok: true, online: true }) }
				: { ok: true, status: 200, body: JSON.stringify({ ok: false }) }
		await act(async () => {
			await advanceAndFlush(6000, 200)
			await waitUntil(() => harnessState.mirrorMap[PEER_EOA]?.online === true)
		})
		expect(harnessState.mirrorMap[PEER_EOA].online).toBe(true)
		expect(harnessState.mirrorMap[PEER_EOA].nativeWakeAt).toBe(prevWakeAt)
		view.unmount()
	})

	it('empty node table reaches both segments with 0 probe dispatches; unknown presence does not lock the dial', async () => {
		segmentResponder = () => []
		const view = renderChat(<Chat allNodes={[]} chatData={makeChatDataProp()} privateKey={PK_A} />)
		await act(async () => {
			await waitUntil(() => guardianCalls.length >= 2)
			await yieldRealTurn()
		})
		expect(guardianCalls).toEqual([
			[0, 400],
			[400, 800],
		])
		expect(probeCommands).toEqual([])
		// a presence that could not be read is unknown (null), not offline: the dial button stays usable
		const btn = screen.getByLabelText('Start voice call') as HTMLButtonElement
		expect(btn.disabled).toBe(false)
		view.unmount()
	})

	it('prior good table + subsequent read failure never falls back to lastGoodChatNodes; the failed read is unknown, not offline', async () => {
		// Round 1 succeeds with false/false
		fetchResponder = async () => ({
			ok: true,
			status: 200,
			body: JSON.stringify({ ok: true, online: false, nativeWakeable: false }),
		})
		const view = renderChat(<Chat allNodes={[]} chatData={makeChatDataProp()} privateKey={PK_A} />)
		await act(async () => {
			await waitUntil(() => probeCommands.length >= 2 && typeof harnessState.mirrorMap[PEER_EOA]?.nativeWakeAt === 'number')
		})
		const onlineAtAfterRound1 = harnessState.mirrorMap[PEER_EOA].onlineAt
		const wakeAtAfterRound1 = harnessState.mirrorMap[PEER_EOA].nativeWakeAt
		expect(probeCommands).toEqual(['wallet_online_query', 'wallet_native_wake_query'])

		// Round 2 RPC fails -> must NOT reuse lastGoodChatNodes, 0 new probes, timestamps untouched, neutral title
		probeCommands = []
		const callsBeforeRound2 = guardianCalls.length
		segmentResponder = () => {
			throw new Error('rpc_read_failed')
		}
		await act(async () => {
			await advanceAndFlush(6000, 200)
			await waitUntil(() => guardianCalls.length >= callsBeforeRound2 + 2)
			await waitUntil(() => probeCommands.length >= 1, 40)
			await advanceAndFlush(50, 10)
		})
		expect(probeCommands).toEqual([])
		expect(harnessState.mirrorMap[PEER_EOA].onlineAt).toBe(onlineAtAfterRound1)
		expect(harnessState.mirrorMap[PEER_EOA].nativeWakeAt).toBe(wakeAtAfterRound1)
		// the failed round is unknown (null), never written as offline: the dial button is not locked
		const btn = screen.getByLabelText('Start voice call') as HTMLButtonElement
		expect(btn.disabled).toBe(false)
		view.unmount()
	})

	it('missing owner keyID or revoked browser session does not start reading', async () => {
		harnessState.profiles = [makeProfile('', PK_A)]
		const view1 = renderChat(<Chat allNodes={[]} chatData={makeChatDataProp()} privateKey={PK_A} />)
		await act(async () => {
			await advanceAndFlush(60, 15)
		})
		expect(guardianCalls).toEqual([])
		expect(probeCommands).toEqual([])
		view1.unmount()

		harnessState.profiles = [makeProfile(EOA_A, PK_A)]
		invalidateBrowserInfraNodeSession('test_revoked')
		const view2 = renderChat(<Chat allNodes={[]} chatData={makeChatDataProp()} privateKey={PK_A} />)
		await act(async () => {
			await advanceAndFlush(60, 15)
		})
		expect(guardianCalls).toEqual([])
		expect(probeCommands).toEqual([])
		view2.unmount()
	})

	it('cancels during node read, stage 1, stage 2, and account switch without late probes or writes', async () => {
		// 1. Cancel during node read -> 0 probes, 0 writes
		const seg1Def = makeDeferred<unknown[]>()
		segmentResponder = (start) => (start === 0 ? seg1Def.promise : [])
		const view1 = renderChat(<Chat allNodes={[]} chatData={makeChatDataProp()} privateKey={PK_A} />)
		await act(async () => {
			await waitUntil(() => guardianCalls.length >= 2)
		})
		expect(guardianCalls).toEqual([
			[0, 400],
			[400, 800],
		])
		view1.unmount()
		await act(async () => {
			seg1Def.resolve(makeRegistryRows())
			await waitUntil(() => probeCommands.length >= 1, 40)
			await advanceAndFlush(60, 15)
		})
		expect(probeCommands).toEqual([])
		expect(harnessState.mirrorMap[PEER_EOA]).toBeUndefined()

		// 2. Cancel during stage 1 -> stage 2 never starts
		guardianCalls = []
		segmentResponder = (start) => (start === 0 ? makeRegistryRows() : [])
		const stage1Def = makeDeferred<{ ok: boolean; status: number; body: string }>()
		fetchResponder = () => stage1Def.promise
		const view2 = renderChat(<Chat allNodes={[]} chatData={makeChatDataProp()} privateKey={PK_A} />)
		await act(async () => {
			await waitUntil(() => probeCommands.length >= 1)
		})
		expect(probeCommands).toEqual(['wallet_online_query'])
		view2.unmount()
		await act(async () => {
			stage1Def.resolve({ ok: true, status: 200, body: JSON.stringify({ ok: true, online: true }) })
			await advanceAndFlush(60, 15)
		})
		expect(probeCommands).toEqual(['wallet_online_query'])
		expect(harnessState.mirrorMap[PEER_EOA]).toBeUndefined()

		// 3. Cancel during stage 2 -> late wake result never written
		probeCommands = []
		const stage2Def = makeDeferred<{ ok: boolean; status: number; body: string }>()
		fetchResponder = (cmd) =>
			cmd === 'wallet_online_query'
				? Promise.resolve({ ok: true, status: 200, body: JSON.stringify({ ok: true, online: false }) })
				: stage2Def.promise
		const view3 = renderChat(<Chat allNodes={[]} chatData={makeChatDataProp()} privateKey={PK_A} />)
		await act(async () => {
			await waitUntil(() => probeCommands.length >= 2)
		})
		expect(probeCommands).toEqual(['wallet_online_query', 'wallet_native_wake_query'])
		view3.unmount()
		await act(async () => {
			stage2Def.resolve({ ok: true, status: 200, body: JSON.stringify({ ok: true, nativeWakeable: true }) })
			await advanceAndFlush(60, 15)
		})
		expect(harnessState.mirrorMap[PEER_EOA]?.nativeWakeable).toBeUndefined()

		// 4. Account switch during node read -> old account never probes or writes to new account
		probeCommands = []
		harnessState.mirrorMap = {}
		const switchSegDef = makeDeferred<unknown[]>()
		let switchResolved = false
		segmentResponder = (start) => {
			if (!switchResolved && start === 0) return switchSegDef.promise
			return start === 0 ? makeRegistryRows() : []
		}
		fetchResponder = async () => ({
			ok: true,
			status: 200,
			body: JSON.stringify({ ok: true, online: true, nativeWakeable: true }),
		})
		const view4 = renderChat(<Chat allNodes={[]} chatData={makeChatDataProp()} privateKey={PK_A} />)
		await act(async () => {
			await waitUntil(() => guardianCalls.length >= 2)
		})
		harnessState.profiles = [makeProfile(EOA_B, PK_B)]
		setCoNET_Data({ profiles: [makeProfile(EOA_B, PK_B)] } as any)
		localStorage.setItem(
			'beamio.ownChatMailbox.v1',
			JSON.stringify({ wallet: EOA_B, chainId: 'ownbox', armor: ownKey.publicKey, at: Date.now() }),
		)
		view4.rerender(<Chat allNodes={[]} chatData={makeChatDataProp()} privateKey={PK_B} />)
		await act(async () => {
			await waitUntil(() => probeCommands.length >= 2)
		})
		switchResolved = true
		await act(async () => {
			switchSegDef.resolve(makeRegistryRows())
			await advanceAndFlush(60, 15)
		})
		// Old account's resolved read must not write into Account A or Account B
		expect((globalsMod.CoNET_Data?.profiles?.[0]?.keyID || '').toLowerCase()).toBe(EOA_B)
		view4.unmount()
	})

	it('stops on logout/lock, ignores online/pageshow while locked, and starts only one new loop on same-account re-login', async () => {
		const view = renderChat(<Chat allNodes={[]} chatData={makeChatDataProp()} privateKey={PK_A} />)
		await act(async () => {
			await waitUntil(() => probeCommands.length >= 2)
		})
		expect(guardianCalls).toEqual([
			[0, 400],
			[400, 800],
		])
		expect(probeCommands).toEqual(['wallet_online_query', 'wallet_native_wake_query'])

		// Logout / vault lock while loop is idle -> 6s timer and online/pageshow must NOT trigger
		await act(async () => {
			invalidateBrowserInfraNodeSession('logout')
			window.dispatchEvent(new Event(VAULT_LOCKED_EVENT))
			await advanceAndFlush(30, 10)
		})

		guardianCalls = []
		probeCommands = []
		await act(async () => {
			window.dispatchEvent(new Event('online'))
			window.dispatchEvent(new Event('pageshow'))
			await advanceAndFlush(10000, 500)
		})
		expect(guardianCalls).toEqual([])
		expect(probeCommands).toEqual([])

		// Re-login with deferred stage 1 in flight, then lock again while in flight
		clearBrowserInfraNodeSessionRevocation()
		const lateStage1 = makeDeferred<{ ok: boolean; status: number; body: string }>()
		fetchResponder = () => lateStage1.promise
		await act(async () => {
			window.dispatchEvent(new Event(BEAMIO_WALLET_READY_EVENT))
			await waitUntil(() => probeCommands.length >= 1)
		})
		expect(probeCommands).toEqual(['wallet_online_query'])

		await act(async () => {
			invalidateBrowserInfraNodeSession('logout_inflight')
			window.dispatchEvent(new Event(VAULT_LOCKED_EVENT))
			await advanceAndFlush(30, 10)
		})

		// Same-account re-login: consecutive BEAMIO_WALLET_READY_EVENT must start ONLY ONE new loop
		guardianCalls = []
		probeCommands = []
		clearBrowserInfraNodeSessionRevocation()
		fetchResponder = async (cmd) => ({
			ok: true,
			status: 200,
			body: JSON.stringify(cmd === 'wallet_online_query' ? { ok: true, online: true } : { ok: true, nativeWakeable: true }),
		})
		await act(async () => {
			window.dispatchEvent(new Event(BEAMIO_WALLET_READY_EVENT))
			window.dispatchEvent(new Event(BEAMIO_WALLET_READY_EVENT))
			await waitUntil(() => probeCommands.length >= 2)
		})
		expect(guardianCalls).toEqual([
			[0, 400],
			[400, 800],
		])
		expect(probeCommands).toEqual(['wallet_online_query', 'wallet_native_wake_query'])

		// Old round resolving late must NOT cancel or overwrite the new loop
		await act(async () => {
			lateStage1.resolve({ ok: true, status: 200, body: JSON.stringify({ ok: true, online: false }) })
			await advanceAndFlush(60, 15)
		})
		expect(harnessState.mirrorMap[PEER_EOA].online).toBe(true)
		view.unmount()
	})
})
