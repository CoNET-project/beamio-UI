/**
 * @jest-environment node
 */
/**
 * Product source pins that the strip removed from the wiring tests and that the product code still keeps: the worker-ready
 * listener is the bridge's own set and is released with its subscriber; the page's first open starts the gossip worker factory, and a
 * shell returns null before it; the send hands the caller's receipt to the transport untouched, and the sender copy goes to the durable
 * writer. Source and behavior pins.
 */
const readyEvents: string[] = []
const winTarget = new EventTarget()
const originalDispatch = winTarget.dispatchEvent.bind(winTarget)
const docTarget = new EventTarget()

;(globalThis as unknown as { document?: unknown }).document = {
	visibilityState: 'visible' as DocumentVisibilityState,
	addEventListener: docTarget.addEventListener.bind(docTarget),
	removeEventListener: docTarget.removeEventListener.bind(docTarget),
	dispatchEvent: docTarget.dispatchEvent.bind(docTarget),
}
;(globalThis as unknown as { window?: unknown }).window = {
	addEventListener: winTarget.addEventListener.bind(winTarget),
	removeEventListener: winTarget.removeEventListener.bind(winTarget),
	dispatchEvent: (ev: Event) => {
		readyEvents.push(ev.type)
		return originalDispatch(ev)
	},
}

class DOMExceptionShim extends Error {
	constructor(message = '', name = 'Error') {
		super(message)
		this.name = name
	}
}
;(globalThis as { DOMException?: unknown }).DOMException ??= DOMExceptionShim
// eslint-disable-next-line @typescript-eslint/no-var-requires
const v8 = require('node:v8')
;(globalThis as { structuredClone?: unknown }).structuredClone ??= (value: unknown) => v8.deserialize(v8.serialize(value))
// eslint-disable-next-line @typescript-eslint/no-var-requires
require('fake-indexeddb/auto')

jest.unmock('ethers')
jest.unmock('@/services/infraNodeTable')

let mockControlledInitPromise: Promise<void> | null = null
let mockOnCreateClientHook: (() => void) | null = null
let mockCreatedClientDestroyCount = 0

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
jest.mock('./nativeConetChatTransport', () => ({
	createNativeConetChatClient: () => {
		throw new Error('unexpected native iOS client in browser worker pin test')
	},
	initNativeIdentityOnly: async () => undefined,
	isCashTreesIosShell: () => false,
	isNativeConetChatClient: () => false,
	preferIosNativeChatClient: () => false,
}))
jest.mock('./androidNativeChatClient', () => ({
	createAndroidNativeChatClient: () => {
		throw new Error('unexpected native Android client in browser worker pin test')
	},
	preferAndroidNativeChatClient: () => false,
	initAndroidIdentityOnly: async () => undefined,
}))
jest.mock('./nativeChatRouteRegister', () => ({
	clearNativeRouteState: () => undefined,
	postAndroidChatCommand: () => undefined,
}))
jest.mock('./argon2WorkerBridge', () => ({}))
jest.mock('@/workers/beamioTag/client', () => ({}))

jest.mock('@conet.project/chat-sdk', () => ({
	negotiateChatDaemon: (answer: { capabilities?: unknown[] } | null) =>
		answer ? { status: 'negotiated', capabilities: answer.capabilities ?? [] } : { status: 'legacy', capabilities: [] },
	hasCapability: () => false,
	createBeamioChatClient: () => {
		mockOnCreateClientHook?.()
		return {
			startStep: 'ready',
			init: () => mockControlledInitPromise ?? Promise.resolve(),
			hello: async () => ({ protocolVersion: 1, capabilities: [] }),
			on: () => () => undefined,
			destroy: () => {
				mockCreatedClientDestroyCount += 1
			},
			pause: () => undefined,
			resume: () => undefined,
			history: {
				onBuffer: () => () => undefined,
				onLoadOutcome: () => () => undefined,
				load: async () => undefined,
				unlockLocal: async () => undefined,
			},
		}
	},
}), { virtual: true })

import { readFileSync } from 'fs'
import { join } from 'path'
import { startWorkerGossipListen, stopWorkerGossip, type StartWorkerGossipParams } from './chatWorkerBridge'
import {
	invalidateBrowserInfraNodeSession,
	resetInfraNodeTableForTests,
	stopInfraNodeRoster,
} from './infraNodeTable'

const read = (path: string) => readFileSync(join(__dirname, '../..', path), 'utf8')

const deferred = () => {
	let resolve!: () => void
	let reject!: (err?: unknown) => void
	const promise = new Promise<void>((res, rej) => {
		resolve = res
		reject = rej
	})
	return { promise, resolve, reject }
}

const makeListenParams = (rootSignal: AbortSignal): StartWorkerGossipParams => ({
	ownRouteArmoredPublicKey: '-----BEGIN PGP PUBLIC KEY BLOCK-----\nstub\n-----END PGP PUBLIC KEY BLOCK-----',
	eoaAddress: '0x00000000000000000000000000000000000000aa',
	signAccount: async () => '0xsig',
	pgpPublicKeyArmored: '-----BEGIN PGP PUBLIC KEY BLOCK-----\nstub\n-----END PGP PUBLIC KEY BLOCK-----',
	pgpPrivateKeyArmored: '-----BEGIN PGP PRIVATE KEY BLOCK-----\nstub\n-----END PGP PRIVATE KEY BLOCK-----',
	nodes: [],
	rootSignal,
	onLine: () => undefined,
	onActivity: () => undefined,
})

const resetTestInfraTable = () => {
	let stored: unknown = null
	resetInfraNodeTableForTests({
		readers: {
			primary: { getBlock: async () => null, send: async () => null },
			secondary: { getBlock: async () => null, send: async () => null },
		},
		store: {
			load: async () => stored as never,
			save: async (state) => {
				stored = state
			},
		},
		now: () => 1_700_000_000_000,
	})
}

describe('worker-ready subscription', () => {
	it('the bridge keeps its own listener set, and the subscription releases its entry', () => {
		const b = read('src/services/chatWorkerBridge.ts')
		expect(b).toMatch(/export const onWorkerReady = \(cb: \(\) => void\): \(\(\) => void\) => \{\s*workerReadyListeners\.add\(cb\)\s*return \(\) => \{\s*workerReadyListeners\.delete\(cb\)/)
	})
})

describe('first open', () => {
	it('the page starts the gossip worker factory for the first open', () => {
		const bridge = read('src/services/chatWorkerBridge.ts')
		const firstOpen = bridge.slice(bridge.indexOf('export const runPageFirstOpen'))
		expect(firstOpen).toContain('makeGossipWorker, request, signAccount)')
	})
	it('a shell returns null before the first open is started', () => {
		const chat = read('src/services/chat.ts')
		const firstOpenAt = chat.indexOf('const firstOpenInWorker = async')
		const firstOpenEnd = chat.indexOf('/** Our own encrypted PGP private key', firstOpenAt)
		const firstOpenWorker = chat.slice(firstOpenAt, firstOpenEnd)
		expect(firstOpenWorker.indexOf('if (isShellContext()) return null')).toBeGreaterThan(-1)
		expect(firstOpenWorker.indexOf('if (isShellContext()) return null')).toBeLessThan(firstOpenWorker.indexOf('return runPageFirstOpen('))
	})
})

describe('send and sender copy', () => {
	it('the caller receipt is passed to the transport, not wrapped', () => {
		const page = read('src/pages/chat/chat.tsx')
		const send = page.slice(page.indexOf('async function sendChatToRecipient'), page.indexOf('//every send fetches the recipient'))
		expect(send).not.toContain('const onReceipt =')
		expect(send).toContain('onReceipt: opts?.onReceipt')
		expect(send).toContain('{ armor: opts?.armor, onReceipt: opts?.onReceipt')
	})
	it('the sender copy goes to the durable writer and holds no test-only hook', () => {
		const page = read('src/pages/chat/chat.tsx')
		const senderCopy = page.slice(page.indexOf('const senderCopyPersisted = async'), page.indexOf('/** A write after the send already left'))
		expect(senderCopy).toContain('=>\n\t\tsenderCopyDurable(')
		expect(senderCopy).not.toMatch(/QA|qa[A-Z]/)
	})
})

describe('worker start: one real Worker, and ready is declared after the SDK init handshake', () => {
	beforeEach(() => {
		readyEvents.length = 0
		mockCreatedClientDestroyCount = 0
		mockControlledInitPromise = null
		mockOnCreateClientHook = null
		stopWorkerGossip()
		resetTestInfraTable()
	})

	afterEach(() => {
		mockOnCreateClientHook = null
		stopWorkerGossip()
		stopInfraNodeRoster()
	})

	it('the gossip worker factory creates the Worker, and the start awaits the init before ready is declared', async () => {
		const bridge = read('src/services/chatWorkerBridge.ts')
		const workerFactory = bridge.slice(bridge.indexOf('function makeGossipWorker'), bridge.indexOf('export interface StartWorkerGossipParams'))
		expect(workerFactory.indexOf('new Worker(')).toBeGreaterThan(-1)

		const initGate = deferred()
		mockControlledInitPromise = initGate.promise
		const controller = new AbortController()
		const startPromise = startWorkerGossipListen(makeListenParams(controller.signal))

		for (let i = 0; i < 6; i += 1) {
			await Promise.resolve()
		}
		expect(readyEvents.filter((t) => t === 'beamio:chat-worker-ready')).toHaveLength(0)

		initGate.resolve()
		const started = await startPromise
		expect(started).toBe(true)
		expect(readyEvents.filter((t) => t === 'beamio:chat-worker-ready')).toHaveLength(1)
	})

	it('does not declare ready when rootSignal is aborted before the post-init guard', async () => {
		const initGate = deferred()
		mockControlledInitPromise = initGate.promise
		const controller = new AbortController()
		mockOnCreateClientHook = () => {
			controller.abort()
		}
		const startPromise = startWorkerGossipListen(makeListenParams(controller.signal))

		for (let i = 0; i < 6; i += 1) {
			await Promise.resolve()
		}
		initGate.resolve()

		const started = await startPromise
		expect(started).toBe(false)
		expect(readyEvents.filter((t) => t === 'beamio:chat-worker-ready')).toHaveLength(0)
		expect(mockCreatedClientDestroyCount).toBeGreaterThanOrEqual(1)
	})

	it('does not declare ready when activeClient is replaced or cleared during init', async () => {
		const initGate = deferred()
		mockControlledInitPromise = initGate.promise
		const controller = new AbortController()
		const startPromise = startWorkerGossipListen(makeListenParams(controller.signal))

		for (let i = 0; i < 6; i += 1) {
			await Promise.resolve()
		}
		stopWorkerGossip()
		initGate.resolve()

		const started = await startPromise
		expect(started).toBe(false)
		expect(readyEvents.filter((t) => t === 'beamio:chat-worker-ready')).toHaveLength(0)
	})

	it('does not declare ready when the owned infra session epoch is invalidated during init', async () => {
		const initGate = deferred()
		mockControlledInitPromise = initGate.promise
		const controller = new AbortController()
		const startPromise = startWorkerGossipListen(makeListenParams(controller.signal))

		for (let i = 0; i < 6; i += 1) {
			await Promise.resolve()
		}
		invalidateBrowserInfraNodeSession('test_stale_epoch')
		initGate.resolve()

		const started = await startPromise
		expect(started).toBe(false)
		expect(readyEvents.filter((t) => t === 'beamio:chat-worker-ready')).toHaveLength(0)
		expect(mockCreatedClientDestroyCount).toBeGreaterThanOrEqual(1)
	})
	it('the SDK sends its init request, and the worker entry answers ready', () => {
		const sdk = read('vendor/conet-chat-sdk/src/client.ts')
		const sdkInit = sdk.indexOf('async init(): Promise<void>')
		const requestInit = sdk.indexOf("await this.request<void>({ type: 'init', reqId: 0, payload }, 180_000)", sdkInit)
		expect(sdkInit).toBeGreaterThan(-1)
		expect(requestInit).toBeGreaterThan(sdkInit)
		expect(read('vendor/conet-chat-sdk/src/worker/entry.ts')).toContain("post({ type: 'ready', reqId: cmd.reqId })")
	})
})

describe('send: the POST is made on the JS path after the native branch returns, and the outcome comes from one parser result', () => {
	it('the HTTP attempt sits after the nearest native branch, which returns the native daemon send', () => {
		const chat = read('src/services/chat.ts')
		const post = chat.indexOf('const res = await postWithTimeout(url, {')
		const nativeReturn = chat.lastIndexOf('if (isCashTreesNativeWebView())', post)
		expect(post).toBeGreaterThan(-1)
		expect(nativeReturn).toBeGreaterThan(-1)
		expect(chat.slice(nativeReturn, post)).toContain('return sendChatViaNativeDaemon(')
	})
	it('the attempt outcome is classified after the POST, by one JS parser call', () => {
		const chat = read('src/services/chat.ts')
		const post = chat.indexOf('const res = await postWithTimeout(url, {')
		const parser = chat.indexOf('const classification = classifySendAnswerDetailed(answer, postDigest)', post)
		expect(parser).toBeGreaterThan(post)
		expect(chat.match(/classifySendAnswerDetailed\(answer, postDigest\)/g)).toHaveLength(1)
	})
})
