/**
 * @jest-environment node
 */
import { readNativeHistoryForWarmup, SHELL_LOCAL_HISTORY_READ_TIMEOUT_MS, type NativeChatBridge } from './nativeConetChatTransport'

const entry = { seq: 1, ts: 1, peer: '0xpeer', dir: 'in', body: 'message' }
let sent: Array<Record<string, unknown>>
let bridge: NativeChatBridge
const target = new EventTarget()
;(globalThis as unknown as { window: EventTarget & { setTimeout: typeof setTimeout; clearTimeout: typeof clearTimeout } }).window = Object.assign(target, { setTimeout, clearTimeout })
class TestCustomEvent extends Event {
	readonly detail: unknown
	constructor(type: string, init?: { detail?: unknown }) { super(type); this.detail = init?.detail }
}
;(globalThis as unknown as { CustomEvent: typeof TestCustomEvent }).CustomEvent = TestCustomEvent

function ack(reqId: number, result: unknown, ok = true) {
	target.dispatchEvent(new CustomEvent('cashtreesios', {
		detail: { action: 'chatModuleEvent', event: { type: 'ack', reqId, ok, result } },
	}))
}

beforeEach(() => {
	sent = []
	bridge = {
		label: 'ios test bridge',
		eventName: 'cashtreesios',
		postCommand(command) {
			sent.push(command)
		},
		signResponse() {},
	}
})

afterEach(() => {
	target.dispatchEvent(new Event('cashtreesios'))
})

describe('readNativeHistoryForWarmup', () => {
	it('sends one local-first historyRead and accepts rows without waiting for historyLoad', async () => {
		const resultPromise = readNativeHistoryForWarmup(bridge, () => true)
		const read = sent[0]
		expect(read.type).toBe('historyRead')
		ack(Number(read.reqId), [entry])
		await expect(resultPromise).resolves.toEqual({ kind: 'data', entries: [entry] })
		expect(sent).toHaveLength(1)
		expect(read).toEqual({ type: 'historyRead', reqId: expect.any(Number) })
	})

	it('accepts only an explicit empty array as an empty history', async () => {
		const resultPromise = readNativeHistoryForWarmup(bridge, () => true)
		ack(Number(sent[0].reqId), [])
		await expect(resultPromise).resolves.toEqual({ kind: 'data', entries: [] })
	})

	it('waits after an acceptance-only ack, then accepts the valid business result in the same round', async () => {
		const resultPromise = readNativeHistoryForWarmup(bridge, () => true)
		ack(Number(sent[0].reqId), undefined)
		expect(sent).toHaveLength(1)
		ack(Number(sent[0].reqId), [entry])
		await expect(resultPromise).resolves.toEqual({ kind: 'data', entries: [entry] })
	})

	it('rejects a partially undecodable history array instead of treating it as complete', async () => {
		const resultPromise = readNativeHistoryForWarmup(bridge, () => true)
		ack(Number(sent[0].reqId), [entry, { seq: 2 }])
		await expect(resultPromise).rejects.toThrow('history_read_incomplete')
	})

	it('uses one 30-second round and treats malformed/not_ready as no business result', async () => {
		jest.useFakeTimers()
		const nativeWindow = (globalThis as unknown as { window: { setTimeout: typeof setTimeout } }).window
		const originalSetTimeout = nativeWindow.setTimeout
		nativeWindow.setTimeout = setTimeout
		const resultPromise = readNativeHistoryForWarmup(bridge, () => true)
		ack(Number(sent[0].reqId), { source: 'not_ready' })
		jest.advanceTimersByTime(SHELL_LOCAL_HISTORY_READ_TIMEOUT_MS)
		await expect(resultPromise).rejects.toThrow('timeout (historyRead)')
		expect(sent).toHaveLength(1)
		nativeWindow.setTimeout = originalSetTimeout
		jest.useRealTimers()
	})

	it('discards a late answer after the owner changes', async () => {
		let current = true
		const resultPromise = readNativeHistoryForWarmup(bridge, () => current)
		const reqId = Number(sent[0].reqId)
		current = false
		ack(reqId, null)
		await expect(resultPromise).rejects.toThrow('history_owner_changed')
	})
})
