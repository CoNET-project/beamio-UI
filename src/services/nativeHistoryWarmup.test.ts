/**
 * @jest-environment node
 */
import { readNativeHistoryForWarmup, type NativeChatBridge } from './nativeConetChatTransport'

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
	it('loads then reads rows before a live client exists', async () => {
		const resultPromise = readNativeHistoryForWarmup(bridge, () => true)
		const load = sent[0]
		ack(Number(load.reqId), null)
		await Promise.resolve()
		const read = sent[1]
		expect(read.type).toBe('historyRead')
		ack(Number(read.reqId), [entry])
		await expect(resultPromise).resolves.toEqual({ kind: 'data', entries: [entry] })
		expect(sent.map((item) => item.type)).toEqual(['historyLoad', 'historyRead'])
	})

	it('accepts only an explicit empty array as an empty history', async () => {
		const resultPromise = readNativeHistoryForWarmup(bridge, () => true)
		ack(Number(sent[0].reqId), null)
		await Promise.resolve()
		ack(Number(sent[1].reqId), [])
		await expect(resultPromise).resolves.toEqual({ kind: 'data', entries: [] })
	})

	it('rejects a partially undecodable history array instead of treating it as complete', async () => {
		const resultPromise = readNativeHistoryForWarmup(bridge, () => true)
		ack(Number(sent[0].reqId), null)
		await Promise.resolve()
		ack(Number(sent[1].reqId), [entry, { seq: 2 }])
		await expect(resultPromise).rejects.toThrow('history_read_incomplete')
	})

	it('rejects a partially undecodable history array instead of treating it as complete', async () => {
		const resultPromise = readNativeHistoryForWarmup(bridge, () => true)
		ack(Number(sent[0].reqId), null)
		await Promise.resolve()
		ack(Number(sent[1].reqId), [entry, { seq: 2 }])
		await expect(resultPromise).rejects.toThrow('history_read_incomplete')
	})

	it('keeps native not_ready distinct from empty', async () => {
		const resultPromise = readNativeHistoryForWarmup(bridge, () => true)
		ack(Number(sent[0].reqId), null)
		await Promise.resolve()
		ack(Number(sent[1].reqId), { source: 'not_ready' })
		await expect(resultPromise).resolves.toEqual({ kind: 'not_ready' })
		expect(sent.map((item) => item.type)).toEqual(['historyLoad', 'historyRead'])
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
