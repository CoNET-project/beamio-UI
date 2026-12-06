/**
 * @jest-environment node
 */
/**
 * Product source pins that the strip removed from the wiring tests and that the product code still keeps: the worker-ready
 * listener is the bridge's own set and is released with its subscriber; the page's first open starts the gossip worker factory, and a
 * shell returns null before it; the send hands the caller's receipt to the transport untouched, and the sender copy goes to the durable
 * writer. Source pins.
 */
import { readFileSync } from 'fs'
import { join } from 'path'

const read = (path: string) => readFileSync(join(__dirname, '../..', path), 'utf8')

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
	it('the gossip worker factory creates the Worker, and the start awaits the init before ready is declared', () => {
		const bridge = read('src/services/chatWorkerBridge.ts')
		const workerFactory = bridge.slice(bridge.indexOf('function makeGossipWorker'), bridge.indexOf('export interface StartWorkerGossipParams'))
		expect(workerFactory.indexOf('new Worker(')).toBeGreaterThan(-1)
		const start = bridge.slice(bridge.indexOf('const startWorkerGossipListenInternal'), bridge.indexOf('export const startWorkerGossipListen'))
		const init = start.indexOf('await (client.startStep !== undefined ? withWorkerReadyWatchdog(client.init()')
		const abortGuard = start.indexOf('if (p.rootSignal.aborted)', init)
		const ready = start.indexOf("window.dispatchEvent(new Event('beamio:chat-worker-ready'))", init)
		expect(init).toBeGreaterThan(-1)
		expect(abortGuard).toBeGreaterThan(init)
		expect(ready).toBeGreaterThan(abortGuard)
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
