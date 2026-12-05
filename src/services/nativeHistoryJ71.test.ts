/**
 * @jest-environment node
 *
 * J71-1..5 (PWA side, native interface unchanged): the history answer is read in one way; a success array is the data and the completion;
 * failures are the fixed codes; the page puts no clock on historyRead/historyLoad (the module parks them while locked); the repeat of the
 * first load is gone. SYNTHETIC values.
 */
import { createNativeConetChatClient } from './nativeConetChatTransport'
import { forgetNativeSessionReady } from './nativeSessionReady'

type Cmd = { type?: string; reqId?: number }
type Win = EventTarget & { CashTreesIOS?: unknown }
const w = new EventTarget() as Win
;(globalThis as unknown as { window: Win }).window = w
class ShellCustomEvent extends Event {
	readonly detail: unknown
	constructor(type: string, init?: { detail?: unknown }) {
		super(type)
		this.detail = init?.detail
	}
}
;(globalThis as unknown as { CustomEvent: typeof ShellCustomEvent }).CustomEvent = ShellCustomEvent

const EOA = '0x39581c72b8c7d0de85ff22cf3ae178ae813957aa'
const PEER = '0x3333333333333333333333333333333333333333'
let sent: Cmd[] = []
/** what the shell answers a command with (undefined: no answer at all) */
let answerFor: (cmd: Cmd) => Record<string, unknown> | undefined = () => ({ type: 'ack', ok: true, result: {} })

function emit(event: Record<string, unknown>): void {
	setTimeout(() => window.dispatchEvent(new CustomEvent('cashtreesios', { detail: { action: 'chatModuleEvent', event } })), 0)
}
function installShell(): void {
	sent = []
	w.CashTreesIOS = {
		chatModuleCommand: (p: { command: Cmd }) => {
			const cmd = p.command
			sent.push(cmd)
			if (cmd.type === 'hello') emit({ type: 'ready', reqId: cmd.reqId, result: { protocolVersion: 1, capabilities: ['identity.native-keys.v1', 'history.v2'] } })
			else if (cmd.type === 'init') {
				emit({ type: 'ready', reqId: cmd.reqId, result: { historyApi: 2 } })
				emit({ type: 'event:log', level: 'info', message: '[history] ready genesis=abc' })
			} else {
				const a = answerFor(cmd)
				if (a) emit({ ...a, reqId: cmd.reqId })
			}
		},
	}
}
function config() {
	return {
		identity: { eoaAddress: EOA, pgpPublicKeyArmored: '', ownRouteArmoredPublicKey: '' },
		conetRpcUrl: 'https://rpc.invalid',
		addressPgpContractAddress: '0x0000000000000000000000000000000000000001',
		getNodes: async () => [{ domain: 'synthetic.node', armoredPublicKey: 'synthetic' }] as never,
		ipfsBaseUrl: 'https://ipfs.invalid',
		apiBaseUrl: 'https://api.invalid',
		chatIndexRegistryAddress: '0x1511Caa71081C84d8a591490D1b83879088EED72',
	} as unknown as Parameters<typeof createNativeConetChatClient>[0]
}
async function advance(ms: number, step = 250): Promise<void> {
	for (let done = 0; done < ms; done += step) {
		jest.advanceTimersByTime(step)
		for (let i = 0; i < 30; i++) await Promise.resolve()
	}
}
const row = (n: number) => ({ seq: n, ts: 1762000000000 + n, peer: PEER, dir: 'in', body: `synthetic-${n}` })
const count = (type: string): number => sent.filter((c) => c.type === type).length
const settle = <T,>(p: Promise<T>) => p.then((value) => ({ value, error: undefined as string | undefined }), (e: Error) => ({ value: undefined as T | undefined, error: e.message }))

async function startedClient() {
	installShell()
	const client = createNativeConetChatClient(config())
	const init = client.init()
	await advance(500)
	await init
	await advance(500)
	return client
}

beforeEach(() => {
	forgetNativeSessionReady()
	answerFor = () => ({ type: 'ack', ok: true, result: {} })
	jest.useFakeTimers('modern')
})
afterEach(() => {
	jest.useRealTimers()
})

describe('J71-1: a success array is the data and the completion signal', () => {
	it('historyLoad answered with the list: one tail batch reaches the listeners and the outcome is complete, with no historyBuffer event from the module', async () => {
		const client = await startedClient()
		answerFor = (c) => (c.type === 'historyLoad' ? { type: 'ack', ok: true, result: [row(1), row(2)] } : undefined)
		const batches: Array<{ entries: unknown[]; isTail?: boolean }> = []
		client.history.onBuffer((b) => void batches.push(b as never))
		const load = settle(client.history.load())
		await advance(500)
		expect((await load).error).toBeUndefined()
		expect(batches).toHaveLength(1)
		expect(batches[0].entries).toHaveLength(2)
		expect(batches[0].isTail).toBe(true)
		expect(client.history.loadOutcome()).toBe('complete')
	})

	it('an {entries} answer (iOS shape) is read the same way', async () => {
		const client = await startedClient()
		answerFor = (c) => (c.type === 'historyLoad' ? { type: 'ack', ok: true, result: { entries: [row(1)] } } : undefined)
		const batches: unknown[] = []
		client.history.onBuffer((b) => void batches.push(b))
		const loaded = settle(client.history.load())
		await advance(500)
		await loaded
		expect(batches).toHaveLength(1)
		expect(client.history.loadOutcome()).toBe('complete')
	})

	it('R4-02: an empty array is a complete load and yields ONE internal empty tail batch (tail waiters do not wait 90 s for a batch that never comes)', async () => {
		const client = await startedClient()
		answerFor = (c) => (c.type === 'historyLoad' ? { type: 'ack', ok: true, result: [] } : undefined)
		const batches: Array<{ entries: unknown[]; isTail?: boolean }> = []
		client.history.onBuffer((b) => void batches.push(b as never))
		const loaded = settle(client.history.load())
		await advance(500)
		await loaded
		expect(batches).toHaveLength(1)
		expect(batches[0].entries).toHaveLength(0)
		expect(batches[0].isTail).toBe(true)
		expect(client.history.loadOutcome()).toBe('complete')
	})

	it('rows none of which can be read: history_load_incomplete, outcome incomplete', async () => {
		const client = await startedClient()
		answerFor = (c) => (c.type === 'historyLoad' ? { type: 'ack', ok: true, result: [{ seq: 1 }, null] } : undefined)
		const endedP = settle(client.history.load())
		await advance(500)
		const ended = await endedP
		expect(ended.error).toBe('history_load_incomplete')
		expect(client.history.loadOutcome()).toBe('incomplete')
	})

	it('an answer without a list ({}) keeps the batch path: not complete until a tail batch comes', async () => {
		const client = await startedClient()
		answerFor = (c) => (c.type === 'historyLoad' ? { type: 'ack', ok: true, result: {} } : undefined)
		const loaded = settle(client.history.load())
		await advance(500)
		await loaded
		expect(client.history.loadOutcome()).not.toBe('complete')
		emit({ type: 'event:historyBuffer', payload: { peer: 'all', entries: [row(1)], isTail: true } })
		await advance(500)
		expect(client.history.loadOutcome()).toBe('complete')
	})
})

describe('J71-3: failures are the fixed codes', () => {
	const readWith = async (answer: Record<string, unknown>) => {
		const client = await startedClient()
		answerFor = (c) => (c.type === 'historyRead' ? answer : undefined)
		const ended = settle(client.history.read())
		await advance(500)
		return ended
	}
	it('an unknown native error text on a read becomes history_read_failed', async () => {
		expect((await readWith({ type: 'ack', ok: false, error: 'something_else' })).error).toBe('history_read_failed')
	})
	it('the fixed codes the module answers pass through unchanged', async () => {
		for (const code of ['history_read_failed', 'history_owner_changed', 'history_load_incomplete', 'bad_request']) {
			expect((await readWith({ type: 'ack', ok: false, error: code })).error).toBe(code)
		}
	})
	it('a load that fails with an unknown text becomes history_load_incomplete', async () => {
		const client = await startedClient()
		answerFor = (c) => (c.type === 'historyLoad' ? { type: 'ack', ok: false, error: 'boom' } : undefined)
		const ended = settle(client.history.load())
		await advance(500)
		expect((await ended).error).toBe('history_load_incomplete')
	})
})

describe('J71-4: the page puts no clock on historyRead and historyLoad', () => {
	it('a read with no answer is still pending after 10 minutes; teardown then ends it with history_owner_changed', async () => {
		const client = await startedClient()
		answerFor = () => undefined
		const read = settle(client.history.read())
		let done = false
		void read.then(() => (done = true))
		await advance(600_000, 5_000)
		expect(done).toBe(false)
		client.destroy()
		await advance(500)
		expect((await read).error).toBe('history_owner_changed')
	})
	it('a load with no answer is still pending after 10 minutes (it was a 300 s timeout error before)', async () => {
		const client = await startedClient()
		answerFor = () => undefined
		const load = settle(client.history.load())
		let done = false
		void load.then(() => (done = true))
		await advance(600_000, 5_000)
		expect(done).toBe(false)
		client.destroy()
		await advance(500)
		expect((await load).error).toBe('history_owner_changed')
	})
})

describe('J71-5: no repeat of the first load', () => {
	it('one historyLoad stays one, however long the page waits', async () => {
		const client = await startedClient()
		void settle(client.history.load())
		await advance(120_000, 1_000)
		expect(count('historyLoad')).toBe(1)
	})
})
