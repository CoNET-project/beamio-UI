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
		expect(bridge).toContain('runFirstOpenInWorker(makeGossipWorker, request, signAccount)')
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
		expect(send).toContain('{ armor: opts?.armor, onReceipt: opts?.onReceipt } : undefined)')
	})
	it('the sender copy goes to the durable writer and holds no test-only hook', () => {
		const page = read('src/pages/chat/chat.tsx')
		const senderCopy = page.slice(page.indexOf('const senderCopyPersisted = async'), page.indexOf('/** A write after the send already left'))
		expect(senderCopy).toContain('=>\n\t\tsenderCopyDurable(')
		expect(senderCopy).not.toMatch(/QA|qa[A-Z]/)
	})
})
