/**
 * @jest-environment jsdom
 */
// jsdom's Blob has no arrayBuffer in this runner; FileReader gives the same bytes. Test-only shim. A test can hold the
// reads behind blobGate to change the page while a header is being read; gateWaiters counts the held reads.
let blobGate: Promise<void> | null = null
let gateWaiters = 0
if (typeof (Blob.prototype as { arrayBuffer?: unknown }).arrayBuffer !== 'function') {
	Object.defineProperty(Blob.prototype, 'arrayBuffer', {
		configurable: true,
		value: function arrayBuffer(this: Blob): Promise<ArrayBuffer> {
			const gate = blobGate
			if (gate) gateWaiters += 1
			return (gate ?? Promise.resolve()).then(() => new Promise((resolve, reject) => {
				const reader = new FileReader()
				reader.onload = () => resolve(reader.result as ArrayBuffer)
				reader.onerror = () => reject(reader.error)
				reader.readAsArrayBuffer(this)
			}))
		},
	})
}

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

describe('Chat shell media upload, component level', () => {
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
			if (String(input).startsWith('data:')) {
				const text = String(input)
				const comma = text.indexOf(',')
				const mime = text.slice(5, comma).split(';')[0] || 'application/octet-stream'
				const bytes = NodeBuffer.from(text.slice(comma + 1), 'base64')
				return { ok: true, status: 200, blob: async () => new Blob([bytes], { type: mime }), text: async () => '' } as unknown as Response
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


	const { fireEvent } = require('@testing-library/react') as typeof import('@testing-library/react')
	const { resetSharedHelloForTest } = require('@/services/nativeChatRouteRegister') as typeof import('@/services/nativeChatRouteRegister')

	const CAPS = ['chat.imageUpload.v1', 'chat.fileUpload.v1']
	const PEER2_EOA = '0xdddd000000000000000000000000000000000004'
	const JPEG_BYTES = NodeBuffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xd9])
	const HEIC_BYTES = NodeBuffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63, 0x00, 0x00, 0x00, 0x00, 0x6d, 0x69, 0x66, 0x31, 0x68, 0x65, 0x69, 0x63, 0x00, 0x00, 0x00, 0x00])

	// The shell bridge: the only part of the native layer that is replaced. Each command is recorded and acked by a
	// 'chatModuleEvent' ack with the same reqId, as the native layer does.
	const bridge = {
		platform: 'cashtreesios' as 'cashtreesios' | 'cashtreesandroid',
		helloDelayMs: 0,
		holdNextBegin: false,
		commands: [] as Array<Record<string, any>>,
	}
	let pickSeq = 0

	const answer = (cmd: Record<string, any>, result: Record<string, unknown>, delayMs: number) => {
		const reqId = cmd.reqId
		setTimeout(() => {
			window.dispatchEvent(new CustomEvent(bridge.platform, {
				detail: { action: 'chatModuleEvent', event: { type: 'ack', ok: true, reqId, result } },
			}))
		}, delayMs)
	}

	const onCommand = (cmd: Record<string, any>) => {
		bridge.commands.push({ ...cmd, at: Date.now() })
		if (cmd.type === 'hello') return answer(cmd, { capabilities: CAPS, nativeApp: 'component-test' }, bridge.helloDelayMs)
		if (cmd.type === 'chatImageUpload') {
			if (cmd.op === 'begin') {
				if (bridge.holdNextBegin) {
					bridge.holdNextBegin = false
					return
				}
				return answer(cmd, { received: 0 }, 0)
			}
			if (cmd.op === 'chunk') return answer(cmd, { received: Number(cmd.offset) + atob(String(cmd.data)).length }, 0)
			if (cmd.op === 'finish') return answer(cmd, { received: cmd.total, fragmentHash: cmd.digest }, 0)
			return answer(cmd, {}, 0)
		}
	}

	const installBridge = (platform: 'cashtreesios' | 'cashtreesandroid') => {
		bridge.platform = platform
		bridge.commands = []
		if (platform === 'cashtreesios') {
			;(window as any).CashTreesIOS = { chatModuleCommand: (msg: any) => onCommand(msg?.command ?? msg) }
		} else {
			;(window as any).BeamioChat = { postMessage: (text: string) => onCommand(JSON.parse(text)) }
		}
	}

	const urlsCalled = (): string[] => (globalThis.fetch as unknown as jest.Mock).mock.calls.map((c: unknown[]) => String(c[0]))

	// An iPhone photo pick: the native photo picker sends start, chunk and end events.
	const iosPhoto = (bytes: Buffer, mimeType: string, filename: string) => {
		const requestId = `pick-${++pickSeq}`
		const dispatch = (detail: Record<string, unknown>) => window.dispatchEvent(new CustomEvent('cashtreesios', { detail }))
		dispatch({ action: 'photoPickerStart', requestId, mimeType, filename })
		dispatch({ action: 'photoPickerChunk', requestId, data: bytes.toString('base64') })
		dispatch({ action: 'photoPickerEnd', requestId })
	}

	const makeChatDataFor = (address: string) =>
		({
			address,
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

	const mountShell = async (platform: 'cashtreesios' | 'cashtreesandroid') => {
		harnessState.shell = true
		installBridge(platform)
		const view = renderChat(<Chat allNodes={[]} chatData={makeChatDataFor(PEER_EOA)} privateKey={PK_A} />)
		await act(async () => {
			await advanceAndFlush(50, 10)
		})
		return view
	}

	// Advances the fake clock in small steps until the page shows the state (the DOM is read outside act).
	const settleUntil = async (done: () => boolean, maxMs = 60000) => {
		for (let t = 0; t < maxMs && !done(); t += 200) {
			await act(async () => {
				await advanceAndFlush(200, 100)
			})
		}
	}

	const sendButton = () => screen.queryByRole('button', { name: 'Send' })
	const countOf = (op: string) => bridge.commands.filter(c => c.type === 'chatImageUpload' && c.op === op).length

	const expectCleanShellUpload = (count: number) => {
		expect(bridge.commands.some(c => c.type === 'hello')).toBe(true)
		expect(countOf('begin')).toBe(count)
		expect(countOf('finish')).toBe(count)
		expect(bridge.commands.filter(c => /sign/i.test(String(c.type)) || /sign/i.test(String(c.op)))).toEqual([])
		expect(urlsCalled().filter(u => /sign/i.test(u))).toEqual([])
		expect(document.body.textContent || '').not.toContain('signing key unavailable')
		expect(sendButton()).not.toBeNull()
		expect(screen.queryByRole('button', { name: 'Record voice message' })).toBeNull()
	}

	const threeJpegs = () => ['a.jpg', 'b.jpg', 'c.jpg'].map(name => new File([JPEG_BYTES], name, { type: 'image/jpeg' }))

	const androidPick = (view: { container: HTMLElement }, files: File[]) => {
		const input = view.container.querySelector('input[type="file"][multiple]:not([accept])') as HTMLInputElement | null
		if (!input) throw new Error('file input not rendered')
		fireEvent.change(input, { target: { files } })
	}

	afterEach(() => {
		blobGate = null
		gateWaiters = 0
		delete (window as any).CashTreesIOS
		delete (window as any).CashTreesAndroid
		delete (window as any).BeamioChat
		resetSharedHelloForTest()
		harnessState.shell = false
	})

	it('(a) iPhone single HEIC: a chat.imageUpload.v1 upload, no page signing, the send button appears and the microphone goes', async () => {
		await mountShell('cashtreesios')
		await act(async () => {
			iosPhoto(HEIC_BYTES, 'image/heic', 'IMG_0001.HEIC')
		})
		await settleUntil(() => countOf('finish') === 1 && sendButton() !== null)
		expectCleanShellUpload(1)
	})

	it('(b) iPhone single application/octet-stream with JPEG header bytes: the header types it, upload is shell-side, no page signing', async () => {
		await mountShell('cashtreesios')
		await act(async () => {
			iosPhoto(JPEG_BYTES, 'application/octet-stream', 'IMG_0002')
		})
		await settleUntil(() => countOf('finish') === 1 && sendButton() !== null)
		expectCleanShellUpload(1)
	})

	it('(c) iPhone single photo, hello answered 12 seconds late: the upload waits for the hello and then goes', async () => {
		bridge.helloDelayMs = 12000
		await mountShell('cashtreesios')
		const pickAt = Date.now()
		await act(async () => {
			iosPhoto(HEIC_BYTES, 'image/heic', 'IMG_0003.HEIC')
		})
		await settleUntil(() => countOf('finish') === 1 && sendButton() !== null)
		expectCleanShellUpload(1)
		const firstBegin = bridge.commands.find(c => c.type === 'chatImageUpload' && c.op === 'begin')
		expect(firstBegin).toBeDefined()
		expect((firstBegin as { at: number }).at - pickAt).toBeGreaterThanOrEqual(12000)
	})

	it('(d) Android 3 files in one pick: 3 uploads, no page signing, the send button appears and the microphone goes', async () => {
		const view = await mountShell('cashtreesandroid')
		await act(async () => {
			androidPick(view, threeJpegs())
		})
		await settleUntil(() => countOf('finish') === 3 && sendButton() !== null)
		expectCleanShellUpload(3)
	})

	it('(f) iPhone photo pick with a generic type, the chat changes session while the header is read: no attachment, and the processing notice clears', async () => {
		const view = await mountShell('cashtreesios')
		let release: () => void = () => undefined
		blobGate = new Promise<void>(resolve => {
			release = resolve
		})
		await act(async () => {
			iosPhoto(JPEG_BYTES, 'application/octet-stream', 'IMG_0004')
		})
		await settleUntil(() => gateWaiters > 0)
		expect(gateWaiters).toBeGreaterThan(0)
		expect(screen.queryByText(/Processing your camera video/)).not.toBeNull()
		await act(async () => {
			view.rerender(<Chat allNodes={[]} chatData={makeChatDataFor(PEER2_EOA)} privateKey={PK_A} />)
		})
		await act(async () => {
			blobGate = null
			release()
		})
		await settleUntil(() => screen.queryByText(/Processing your camera video/) === null, 20000)
		expect(countOf('begin')).toBe(0)
		expect(sendButton()).toBeNull()
		expect(screen.queryByText(/Processing your camera video/)).toBeNull()
	})

	it('(e) Android 3 files, file 1 unfinished when the session changes: the new session holds no attachment and files 2 and 3 never start', async () => {
		bridge.holdNextBegin = true
		const view = await mountShell('cashtreesandroid')
		await act(async () => {
			androidPick(view, threeJpegs())
		})
		await settleUntil(() => countOf('begin') === 1)
		expect(countOf('begin')).toBe(1)
		await act(async () => {
			view.rerender(<Chat allNodes={[]} chatData={makeChatDataFor(PEER2_EOA)} privateKey={PK_A} />)
		})
		// file 1's own wait ends in its 30 second step; the rest of the pick must stay unstarted
		await settleUntil(() => false, 31000)
		expect(countOf('begin')).toBe(1)
		expect(countOf('finish')).toBe(0)
		expect(sendButton()).toBeNull()
	})
})
