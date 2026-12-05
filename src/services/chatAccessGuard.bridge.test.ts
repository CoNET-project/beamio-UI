/**
 * unit e runtime check: the real chatWorkerBridge and the real chat-sdk negotiation. Only the chat-sdk client factory is replaced
 * by a counting stub (the bridge transport). Every call on the client, and every host signature request, is one bridge request.
 * SYNTHETIC account values only. No network: nodes, RPC and IPFS are not reached.
 */
/**
 * Jest (CJS) cannot parse `import.meta.url` in chatWorkerBridge.ts (the worker URL in makeGossipWorker, never run here).
 * The factory loads the real bridge source: only that expression is replaced, then the file is transpiled to CJS.
 * Its imports resolve from this directory, so the real bridge code and its real dependencies run.
 */
jest.mock('./chatWorkerBridge', () => {
	const fs = jest.requireActual<typeof import('fs')>('fs')
	const path = jest.requireActual<typeof import('path')>('path')
	const ts = jest.requireActual<typeof import('typescript')>('typescript')
	const file = path.join(__dirname, 'chatWorkerBridge.ts')
	const src = fs.readFileSync(file, 'utf8').replace(/import\.meta\.url/g, JSON.stringify('file:///chat-sdk-gossip-test-only'))
	const js = ts.transpileModule(src, {
		fileName: file,
		compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
	}).outputText
	const mod = { exports: {} as Record<string, unknown> }
	new Function('require', 'module', 'exports', js)(require, mod, mod.exports)
	return mod.exports
})
jest.mock('./shellChatCapability', () => ({ shellChatBlockedNow: () => false }))

const mockCreateNativeClient = jest.fn()
const mockCreateChatSdkClient = jest.fn()
const mockAlreadyAckedHashes = new Set<string>()
jest.mock('./nativeConetChatTransport', () => ({
	createNativeConetChatClient: (...args: unknown[]) => mockCreateNativeClient(...args),
	initNativeIdentityOnly: async () => undefined,
	isCashTreesIosShell: () => !!(globalThis as unknown as { window?: { CashTreesIOS?: unknown } }).window?.CashTreesIOS,
	isNativeConetChatClient: () => true,
	preferIosNativeChatClient: () => !!(globalThis as unknown as { window?: { CashTreesIOS?: unknown } }).window?.CashTreesIOS,
}))

/** openpgp is not used on the refused path; its CJS build fails to load under Jest here, so the names chat.ts imports are stubbed. */
jest.mock('openpgp', () => ({
	generateKey: async () => undefined,
	readKey: async () => undefined,
	createMessage: async () => undefined,
	encrypt: async () => undefined,
	enums: {},
}))

/** 模块加载桩：argon2 worker bridge 含 `import.meta.url`（Jest CJS 无法加载）。不在被测聊天路径上，不提供 argon2idAsync。 */
jest.mock('@/services/argon2WorkerBridge', () => ({}))

/** The beamioTag worker client uses `import.meta.url` (Jest CJS cannot load it). Not on the chat path under test: names are no-ops. */
jest.mock('@/workers/beamioTag/client', () => {
	const noop = function () {
		return undefined
	}
	return new Proxy({ __esModule: true } as Record<string, unknown>, { get: (t, k) => (k in t ? t[k as string] : noop) })
})

/** Delivery-receipt bookkeeping is not under test; the module loads the vendored SDK (import.meta), so it is stubbed. */
jest.mock('../utils/chatDeliveryReceipt', () => ({
	isMailboxAckSent: (hash: string) => mockAlreadyAckedHashes.has(hash),
	noteMailboxAckSent: (hash: string) => { mockAlreadyAckedHashes.add(hash) },
}))

// jsdom has no TextEncoder/TextDecoder; the beamio module reads them at load.
Object.assign(globalThis, { TextEncoder: require('util').TextEncoder, TextDecoder: require('util').TextDecoder })

const mockBridgeRequests: string[] = []
let mockInvokeWorkerFactoryOnInit = false
const mockRec = <A extends unknown[], R>(name: string, impl: (...a: A) => R) => (...a: A): R => {
	mockBridgeRequests.push(name)
	return impl(...a)
}

const mockOverrides: Record<string, unknown> = {
	'history.read': mockRec('history.read', async () => [{ id: 'h1' }]),
	'history.openConversation': mockRec('history.openConversation', async () => ({ source: 'local', items: [{ id: 'm1' }], olderState: 'none' })),
	'history.loadOlder': mockRec('history.loadOlder', async () => null),
	'history.load': mockRec('history.load', async () => undefined),
	'history.append': mockRec('history.append', async () => undefined),
	sendGroupMessage: mockRec('sendGroupMessage', async () => ({ ok: true })),
	sendMessage: mockRec('sendMessage', async () => undefined),
	hello: mockRec('hello', async () => ({ protocolVersion: 1, capabilities: ['send.mailboxWrap', 'send.armorReuse.v1', 'inbound.deferAck'] })),
}

/** Any property of the stub is callable; each call is recorded. Overrides above give the answers the bridge reads. */
const mockMakeCountingClient = (path: string[] = []): unknown =>
	new Proxy(function () {}, {
		get: (_t, k) => {
			if (typeof k === 'symbol' || k === 'then') return undefined
			const p = [...path, String(k)].join('.')
			if (p in mockOverrides) return mockOverrides[p]
			return mockMakeCountingClient([...path, String(k)])
		},
		apply: (_t, _self, _args) => {
			const method = path.join('.') || 'client'
			mockBridgeRequests.push(method)
			if (method === 'init' && mockInvokeWorkerFactoryOnInit) {
				const options = mockCreateChatSdkClient.mock.calls[mockCreateChatSdkClient.mock.calls.length - 1]?.[1] as { workerFactory?: () => unknown } | undefined
				options?.workerFactory?.()
			}
			return Promise.resolve(undefined)
		},
	})

/**
 * The vendored chat-sdk uses `import.meta.url` too (Jest CJS cannot load it). Only the names the bridge calls at run time are
 * provided; the client factory is the counting stub. Unknown names are no-ops.
 */
jest.mock('@conet.project/chat-sdk', () => {
	const impl: Record<string, unknown> = {
		negotiateChatDaemon: (answer: { capabilities?: unknown[] } | null) => answer ? ({ status: 'negotiated', capabilities: answer.capabilities ?? [] }) : ({ status: 'legacy', capabilities: [] }),
		hasCapability: (features: { capabilities?: unknown[] }, capability: unknown) => !!features.capabilities?.includes(capability),
		createBeamioChatClient: (...args: unknown[]) => { mockCreateChatSdkClient(...args); return mockMakeCountingClient() },
	}
	const noop = () => undefined
	return new Proxy(impl, {
		get: (t, k) => (k === '__esModule' ? true : k in t ? t[k as string] : noop),
	})
})

const ACCT_A = '0x1111111111111111111111111111111111111111'
const ACCT_B = '0x2222222222222222222222222222222222222222'

const flush = async (ms = 20) => new Promise((r) => setTimeout(r, ms))

/** Starts the real browser listen path with the counting client; resolves when the bridge holds the client. */
async function startBridge(bridge: typeof import('./chatWorkerBridge'), signAccount: jest.Mock, eoaAddress = ACCT_A) {
	const ctl = new AbortController()
	void bridge.startWorkerGossipListen({
		ownRouteArmoredPublicKey: 'SYNTHETIC-ROUTE',
		eoaAddress,
		signAccount,
		pgpPublicKeyArmored: 'SYNTHETIC-PGP-PUB',
		pgpPrivateKeyArmored: 'SYNTHETIC-PGP-PRIV',
		nodes: [],
		rootSignal: ctl.signal,
		onLine: () => undefined,
	} as never).catch(() => false)
	for (let i = 0; i < 50 && !bridge.isWorkerGossipActive(); i++) await flush(10)
	// the start sequence ends with the daemon handshake (client.hello after init). It is startup, not a chat request: wait for it.
	for (let i = 0; i < 50 && !mockBridgeRequests.includes('hello'); i++) await flush(10)
	await flush(20)
	mockBridgeRequests.length = 0
}

beforeEach(() => {
	mockBridgeRequests.length = 0
	jest.spyOn(console, 'warn').mockImplementation(() => undefined)
	jest.spyOn(console, 'info').mockImplementation(() => undefined)
	jest.spyOn(console, 'log').mockImplementation(() => undefined)
	mockCreateNativeClient.mockReset()
	mockCreateChatSdkClient.mockReset()
	mockInvokeWorkerFactoryOnInit = false
	mockAlreadyAckedHashes.clear()
	delete (window as unknown as Record<string, unknown>).__beamioQaBrowserSendTrace
})
afterEach(() => {
	jest.restoreAllMocks()
})

describe('chat bridge access guard (real chatWorkerBridge, counting client)', () => {
	test('ordinary browser selects the real JS factory and its Worker factory without invoking a native client', async () => {
		const prevFlag = process.env.REACT_APP_QA_ACK_ORDER_HOOK
		process.env.REACT_APP_QA_ACK_ORDER_HOOK = 'true'
		jest.resetModules()
		const win = window as unknown as { CashTreesIOS?: unknown; CashTreesAndroid?: unknown }
		const oldIos = win.CashTreesIOS; const oldAndroid = win.CashTreesAndroid
		delete win.CashTreesIOS; delete win.CashTreesAndroid
		const originalWorker = globalThis.Worker
		const fakeWorker = jest.fn(function FakeWorker(this: unknown) { return this })
		;(globalThis as unknown as { Worker: unknown }).Worker = fakeWorker
		try {
			mockInvokeWorkerFactoryOnInit = true
			const guard = require('./passcode/chatAccessGuard')
			const bridge = require('./chatWorkerBridge')
			guard.unlockChatAccess(ACCT_A)
			await startBridge(bridge, jest.fn(async () => '0xsig'))
			expect(mockCreateChatSdkClient).toHaveBeenCalledTimes(1)
			expect(mockCreateNativeClient).not.toHaveBeenCalled()
			const [config, options] = mockCreateChatSdkClient.mock.calls[0]
			expect(config.identity.pgpPrivateKeyArmored).toBe('SYNTHETIC-PGP-PRIV')
			expect(typeof options.workerFactory).toBe('function')
			expect(fakeWorker).toHaveBeenCalledTimes(1)
			expect(fakeWorker.mock.instances[0]).toBeTruthy()
			expect(bridge.isNativeChatListenOwner()).toBe(false)
			const trace = require('../utils/qaAckOrder').qaSendTraceList() as Array<{ stage: string; mode?: string }>
			expect(trace.find((e) => e.stage === 'listener_selector')).toMatchObject({ mode: 'browser_js' })
			expect(trace.find((e) => e.stage === 'listener_sdk_factory')).toMatchObject({ mode: 'unknown', outcome: 'browser_js' })
			expect(trace.find((e) => e.stage === 'listener_sdk_init_call')).toMatchObject({ mode: 'unknown', outcome: 'browser_js' })
			expect(trace.find((e) => e.stage === 'listener_worker_created')).toMatchObject({ mode: 'browser_js', outcome: 'browser_js' })
		} finally {
			;(globalThis as unknown as { Worker: unknown }).Worker = originalWorker
			if (oldIos === undefined) delete win.CashTreesIOS; else win.CashTreesIOS = oldIos
			if (oldAndroid === undefined) delete win.CashTreesAndroid; else win.CashTreesAndroid = oldAndroid
			if (prevFlag === undefined) delete process.env.REACT_APP_QA_ACK_ORDER_HOOK; else process.env.REACT_APP_QA_ACK_ORDER_HOOK = prevFlag
			delete (window as unknown as Record<string, unknown>).__beamioQaAckOrder
		}
	})

	test('browser mailbox markers follow ACK filtering and each actual SDK handoff attempt', async () => {
		const prevBrowser = process.env.REACT_APP_QA_BROWSER_SEND_TRACE
		const prevLegacy = process.env.REACT_APP_QA_ACK_ORDER_HOOK
		process.env.REACT_APP_QA_BROWSER_SEND_TRACE = 'true'
		delete process.env.REACT_APP_QA_ACK_ORDER_HOOK
		jest.resetModules()
		const oldPost = mockOverrides.postOwnMailboxCommand
		const order: string[] = []
		const postOwnMailboxCommand = jest.fn(async () => { order.push('sdk'); return true })
		mockOverrides.postOwnMailboxCommand = postOwnMailboxCommand
		const validHash = `0x${'a'.repeat(64)}`
		const alreadyAckedHash = `0x${'b'.repeat(64)}`
		mockAlreadyAckedHashes.add(alreadyAckedHash)
		try {
			const guard = require('./passcode/chatAccessGuard')
			const bridge = require('./chatWorkerBridge')
			guard.unlockChatAccess(ACCT_A)
			await startBridge(bridge, jest.fn(async () => '0xsig'))
			const info = jest.spyOn(console, 'info').mockImplementation((line) => {
				if (String(line).includes('mailbox_ack_request')) { order.push('marker'); throw new Error('diagnostic sink failed') }
			})
			const target = bridge.captureInboundAckTarget()
			target.ackMailbox([])
			target.ackMailbox(['not-a-hash'])
			target.ackMailbox([alreadyAckedHash])
			target.ackMailbox([validHash, validHash, 'bad'])
			await flush(30)
			expect(order).toEqual(['marker', 'sdk'])
			expect(postOwnMailboxCommand).toHaveBeenCalledTimes(1)
			const w = window as unknown as { __beamioQaBrowserSendTrace?: { sendTrace(): Array<Record<string, unknown>> } }
			const markers = w.__beamioQaBrowserSendTrace!.sendTrace().filter((event) => event.stage === 'mailbox_ack_request')
			expect(markers).toHaveLength(1)
			expect(markers[0]).toMatchObject({ channel: 'mailbox_ack', stage: 'mailbox_ack_request', receipt_kind: 'not_applicable' })
			expect(markers[0]).not.toHaveProperty('mode')
			const exported = JSON.stringify(markers)
			for (const secret of [validHash, alreadyAckedHash, ACCT_A, 'gossip_delivery_ack']) expect(exported).not.toContain(secret)

			order.length = 0
			postOwnMailboxCommand.mockImplementationOnce(() => { order.push('sdk'); throw new Error('synthetic SDK throw') })
			postOwnMailboxCommand.mockImplementationOnce(async () => { order.push('sdk'); return true })
			target.ackMailbox([`0x${'e'.repeat(64)}`])
			await flush(1_100)
			expect(order).toEqual(['marker', 'sdk', 'marker', 'sdk'])
			expect(postOwnMailboxCommand).toHaveBeenCalledTimes(3)
			expect(w.__beamioQaBrowserSendTrace!.sendTrace().filter((event) => event.stage === 'mailbox_ack_request')).toHaveLength(3)

			await startBridge(bridge, jest.fn(async () => '0xsig'), '')
			const noOwnerTarget = bridge.captureInboundAckTarget()
			noOwnerTarget.ackMailbox([`0x${'c'.repeat(64)}`])
			await flush(30)
				expect(postOwnMailboxCommand).toHaveBeenCalledTimes(3)
			expect(w.__beamioQaBrowserSendTrace!.sendTrace().filter((event) => event.stage === 'mailbox_ack_request')).toHaveLength(3)
			bridge.stopWorkerGossip()
		} finally {
			mockOverrides.postOwnMailboxCommand = oldPost
			if (prevBrowser === undefined) delete process.env.REACT_APP_QA_BROWSER_SEND_TRACE; else process.env.REACT_APP_QA_BROWSER_SEND_TRACE = prevBrowser
			if (prevLegacy === undefined) delete process.env.REACT_APP_QA_ACK_ORDER_HOOK; else process.env.REACT_APP_QA_ACK_ORDER_HOOK = prevLegacy
			delete (window as unknown as Record<string, unknown>).__beamioQaBrowserSendTrace
		}
	})

	test('QA-off browser mailbox keeps the original SDK command and installs no browser trace exporter', async () => {
		const prevBrowser = process.env.REACT_APP_QA_BROWSER_SEND_TRACE
		const prevLegacy = process.env.REACT_APP_QA_ACK_ORDER_HOOK
		delete process.env.REACT_APP_QA_BROWSER_SEND_TRACE
		delete process.env.REACT_APP_QA_ACK_ORDER_HOOK
		jest.resetModules()
		const oldPost = mockOverrides.postOwnMailboxCommand
		const postOwnMailboxCommand = jest.fn(async () => true)
		mockOverrides.postOwnMailboxCommand = postOwnMailboxCommand
		const hash = `0x${'d'.repeat(64)}`
		try {
			const guard = require('./passcode/chatAccessGuard')
			const bridge = require('./chatWorkerBridge')
			guard.unlockChatAccess(ACCT_A)
			await startBridge(bridge, jest.fn(async () => '0xsig'))
			const target = bridge.captureInboundAckTarget()
			target.ackMailbox([hash])
			await flush(30)
			expect(postOwnMailboxCommand).toHaveBeenCalledTimes(1)
			expect(postOwnMailboxCommand).toHaveBeenCalledWith({
				command: 'gossip_delivery_ack',
				walletAddress: ACCT_A,
				armorHash: hash,
				timestamp: expect.any(Number),
			})
			expect((window as unknown as Record<string, unknown>).__beamioQaBrowserSendTrace).toBeUndefined()
			bridge.stopWorkerGossip()
		} finally {
			mockOverrides.postOwnMailboxCommand = oldPost
			if (prevBrowser === undefined) delete process.env.REACT_APP_QA_BROWSER_SEND_TRACE; else process.env.REACT_APP_QA_BROWSER_SEND_TRACE = prevBrowser
			if (prevLegacy === undefined) delete process.env.REACT_APP_QA_ACK_ORDER_HOOK; else process.env.REACT_APP_QA_ACK_ORDER_HOOK = prevLegacy
			delete (window as unknown as Record<string, unknown>).__beamioQaBrowserSendTrace
		}
	})

	test('unlocked: history read and local read reach the bridge', async () => {
		jest.resetModules()
		const guard = require('./passcode/chatAccessGuard')
		const bridge = require('./chatWorkerBridge')
		guard.unlockChatAccess(ACCT_A)
		await startBridge(bridge, jest.fn(async () => '0xsig'))
		expect(bridge.isWorkerGossipActive()).toBe(true)
		mockBridgeRequests.length = 0

		const entries = await bridge.readDecryptedChatHistory({})
		expect(entries).toEqual([{ id: 'h1' }])
		const local = await bridge.readLocalChatHistory('0xpeer', { rootFontSizePx: 16, innerWidth: 400, innerHeight: 800 })
		expect(local.kind).toBe('page')
		expect(mockBridgeRequests).toEqual(['history.read', 'history.openConversation'])
	})

	test('locked: no read, no load, no send and zero bridge requests', async () => {
		jest.resetModules()
		const guard = require('./passcode/chatAccessGuard')
		const bridge = require('./chatWorkerBridge')
		guard.unlockChatAccess(ACCT_A)
		const signAccount = jest.fn(async () => '0xsig')
		await startBridge(bridge, signAccount)
		expect(bridge.isWorkerGossipActive()).toBe(true)

		guard.lockChatAccess()
		mockBridgeRequests.length = 0
		signAccount.mockClear()

		// J72: a history read or load waits for the unlock: it sends no request and gives no null or not-ready answer while the chat is locked
		const viewport = { rootFontSizePx: 16, innerWidth: 400, innerHeight: 800 }
		const waiting = [
			bridge.readDecryptedChatHistory({}),
			bridge.searchDecryptedChatHistory('needle'),
			bridge.openLocalChatPage('0xpeer', viewport),
			bridge.readLocalChatHistory('0xpeer', viewport),
			bridge.loadOlderLocalChatPage('0xpeer', 'c', viewport),
			bridge.loadWorkerHistory({}),
		]
		let answered = 0
		for (const p of waiting) void p.then(() => (answered += 1), () => (answered += 1))
		await expect(bridge.sendWorkerGroupMessage({} as never)).rejects.toThrow('group_chat_disabled')
		expect(await bridge.sendChatViaNativeDaemon({ address: '', userPublicKeyArmored: 'x', routerArmoredPublicKey: 'y' } as never, 'hi')).toBe(false)
		await flush(30)
		expect(answered).toBe(0)

		expect(mockBridgeRequests).toEqual([])
		expect(signAccount).not.toHaveBeenCalled()
	})

	test('locked: chat sendMessage is refused before signing, zero bridge requests', async () => {
		jest.resetModules()
		const guard = require('./passcode/chatAccessGuard')
		const bridge = require('./chatWorkerBridge')
		const chat = require('./chat')
		guard.unlockChatAccess(ACCT_A)
		const signAccount = jest.fn(async () => '0xsig')
		await startBridge(bridge, signAccount)
		guard.lockChatAccess()
		mockBridgeRequests.length = 0
		const sent = await chat.sendMessage(
			'SYNTHETIC-PGP-PUB',
			'SYNTHETIC-TEXT',
			'SYNTHETIC-PRIV',
			[{ domain: 'synthetic.invalid' }] as never,
			{ recipientRouteArmored: 'SYNTHETIC-ROUTE' },
		)
		expect(sent).toBe(false)
		expect(mockBridgeRequests).toEqual([])
		expect(signAccount).not.toHaveBeenCalled()
	})

	test('after unlock: access resumes', async () => {
		jest.resetModules()
		const guard = require('./passcode/chatAccessGuard')
		const bridge = require('./chatWorkerBridge')
		guard.unlockChatAccess(ACCT_A)
		await startBridge(bridge, jest.fn(async () => '0xsig'))
		guard.lockChatAccess()
		mockBridgeRequests.length = 0
		// J72: a read while locked waits for the unlock: no request is sent, and the unlock answers it
		const waiting = bridge.readDecryptedChatHistory({})
		await flush(5)
		expect(mockBridgeRequests).toEqual([])

		guard.unlockChatAccess(ACCT_A)
		const entries = await waiting
		expect(entries).toEqual([{ id: 'h1' }])
		expect(mockBridgeRequests).toEqual(['history.read'])
	})

	test('account switch: A unlock does not open reads for B; reload starts locked-free with no record', async () => {
		jest.resetModules()
		const guard = require('./passcode/chatAccessGuard')
		const bridge = require('./chatWorkerBridge')
		guard.unlockChatAccess(ACCT_A)
		await startBridge(bridge, jest.fn(async () => '0xsig'))
		guard.clearChatAccessState(true)
		mockBridgeRequests.length = 0
		// J72: the read waits while the chat is locked; it sends nothing meanwhile
		const waiting = bridge.readDecryptedChatHistory({})
		await flush(5)
		expect(mockBridgeRequests).toEqual([])

		guard.unlockChatAccess(ACCT_B)
		expect(guard.getChatAccessState().unlockedAccount).toBe(ACCT_B)
		expect(await waiting).toEqual([{ id: 'h1' }])
	})

	test('native shell: active A has zero send bridge calls once restored B is pending', async () => {
		jest.resetModules()
		const win = window as unknown as { CashTreesIOS?: unknown; webkit?: { messageHandlers?: Record<string, unknown> } }
		const original = win.CashTreesIOS
		const originalWebkit = win.webkit
		win.CashTreesIOS = {}
		win.webkit = { messageHandlers: { CashTreesIOS: {} } }
		try {
			const guardState = require('./homeHandoffEgressGuard')
			guardState.resetHomeHandoffEgressForTests()
			guardState.setHomeHandoffEgressState('pending', ACCT_B, 1)
			jest.doMock('./nativeConetChatTransport', () => ({
				createNativeConetChatClient: (...args: unknown[]) => mockCreateNativeClient(...args),
				initNativeIdentityOnly: async () => undefined,
				isCashTreesIosShell: () => true,
				isNativeConetChatClient: () => true,
				preferIosNativeChatClient: () => true,
			}))
			const bridge = require('./chatWorkerBridge')
			mockCreateNativeClient.mockImplementation(() => mockMakeCountingClient())
			await startBridge(bridge, jest.fn(async () => '0xsig'))
			expect(bridge.isWorkerGossipActive()).toBe(true)
			expect(bridge.isNativeChatListenOwner()).toBe(true)
			expect(bridge.boundAccountOfActiveClient()).toBe(ACCT_A.toLowerCase())
			mockBridgeRequests.length = 0
			expect(await bridge.sendChatViaNativeDaemon({ address: '', userPublicKeyArmored: 'synthetic-peer', routerArmoredPublicKey: 'synthetic-route' }, 'synthetic-A-message', { senderEoa: ACCT_A })).toBe(false)
			const ackTarget = bridge.captureInboundAckTarget()
			ackTarget.ackDisplayed(['synthetic-armor-hash'])
			expect(mockBridgeRequests).toEqual([])
		} finally {
			win.CashTreesIOS = original
			win.webkit = originalWebkit
			mockCreateNativeClient.mockReset()
			jest.dontMock('./nativeConetChatTransport')
		}
	})

	test('native send readiness preserves ordinary delayed start but stops immediately for B pending', async () => {
		jest.resetModules()
		const bridge = require('./chatWorkerBridge')
		const guardState = require('./homeHandoffEgressGuard')
		guardState.resetHomeHandoffEgressForTests()
		let ready = false
		const delayed = bridge.waitForNativeSendReady(() => ready, () => guardState.homeHandoffCanWaitForClient(ACCT_A), 500, 5)
		setTimeout(() => { ready = true }, 20)
		await expect(delayed).resolves.toBe(true)
		ready = false
		guardState.setHomeHandoffEgressState('pending', ACCT_B, 1)
		await expect(bridge.waitForNativeSendReady(() => ready, () => guardState.homeHandoffCanWaitForClient(ACCT_A), 500, 5)).resolves.toBe(false)
	})

	test('group commands are denied before either browser Worker or native client dispatch', async () => {
		jest.resetModules()
		const guardState = require('./homeHandoffEgressGuard')
		guardState.resetHomeHandoffEgressForTests()
		guardState.setHomeHandoffEgressState('pending', ACCT_B, 1)
		const bridge = require('./chatWorkerBridge')
		await startBridge(bridge, jest.fn(async () => '0xsig'))
		mockBridgeRequests.length = 0
		await expect(bridge.issueWorkerGroupRoster({} as never)).rejects.toThrow('group_chat_disabled')
		await expect(bridge.sendWorkerGroupMessage({} as never)).rejects.toThrow('group_chat_disabled')
		await expect(bridge.issueWorkerGroupTombstone({} as never)).rejects.toThrow('group_chat_disabled')
		expect(mockBridgeRequests).toEqual([])
	})
})
