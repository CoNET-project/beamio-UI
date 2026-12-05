/**
 * @jest-environment node
 *
 * 0.53.47: (1) a native init that finishes with the `ready` event is a success (a store account's first ready path), and an init whose
 * ready never comes ends as a failure after the init window, with no success claimed; (2) a history load answered with `sync_failed` is
 * retried, bounded, and is never read as synced or as an empty history. SYNTHETIC values.
 */
import { createNativeConetChatClient, initNativeIdentityOnly } from './nativeConetChatTransport'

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
let sent: Cmd[] = []
type Answer = { type: 'ready' | 'ack'; ok?: boolean; error?: string; result?: unknown } | null
let answerFor: (cmd: Cmd) => Answer = () => null
const V2_CAPABILITIES = ['identity.native-keys.v1', 'history.v2']
let helloCapabilities = V2_CAPABILITIES

function installShell(): void {
	sent = []
	w.CashTreesIOS = {
		chatModuleCommand: (p: { command: Cmd }) => {
			const cmd = p.command
			sent.push(cmd)
			const a = cmd.type === 'hello' ? ({ type: 'ready', result: { protocolVersion: 1, capabilities: helloCapabilities } } as Answer) : answerFor(cmd)
			if (!a) return
			setTimeout(() => window.dispatchEvent(new CustomEvent('cashtreesios', { detail: { action: 'chatModuleEvent', event: { ...a, reqId: cmd.reqId } } })), 0)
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

/** advances until the condition holds (or the budget is spent); a load waits up to 90 s for the history key before it is sent. */
async function until(cond: () => boolean, budgetMs: number): Promise<void> {
	for (let done = 0; done < budgetMs && !cond(); done += 1000) await advance(1000)
}

const READY_WAIT_MS = 16_000 // longer than the iOS history-key wait (15 s)

afterEach(() => {
	jest.useRealTimers()
})

/** jest 27 has no advanceTimersByTimeAsync: advance in steps and let the promise chains run between them. */
async function advance(ms: number, step = 1000): Promise<void> {
	for (let done = 0; done < ms; done += step) {
		jest.advanceTimersByTime(step)
		for (let i = 0; i < 30; i++) await Promise.resolve()
	}
}

describe('identity-only init (a store account)', () => {
	it('the ready event of init is a success', async () => {
		installShell()
		answerFor = (cmd) => (cmd.type === 'init' ? { type: 'ready', result: {} } : null)
		await expect(initNativeIdentityOnly(config())).resolves.toEqual({ ok: true })
		expect(sent.filter((c) => c.type === 'init')).toHaveLength(1)
	})

	it('an init refused with an ack error is a failure with its code (unchanged)', async () => {
		installShell()
		answerFor = (cmd) => (cmd.type === 'init' ? { type: 'ack', ok: false, error: 'no_key' } : null)
		await expect(initNativeIdentityOnly(config())).resolves.toEqual({ ok: false, reason: 'no_key' })
	})

	it('no ready and no ack: the init window ends it as a failure, never a success', async () => {
		jest.useFakeTimers('modern')
		installShell()
		answerFor = () => null
		const p = initNativeIdentityOnly(config())
		await advance(181_000)
		const r = await p
		expect(r.ok).toBe(false)
	})
})

describe('history load answered with sync_failed', () => {
	async function native() {
		installShell()
		answerFor = (cmd) => (cmd.type === 'init' ? { type: 'ready', result: { historyApi: 2 } } : null)
		const client = createNativeConetChatClient(config())
		await client.init()
		// the module announces the history key (its own log), so these cases keep exercising the load itself (an unannounced key gets one repeat of the first load)
		window.dispatchEvent(new CustomEvent('cashtreesios', { detail: { action: 'chatModuleEvent', event: { type: 'event:log', level: 'info', message: '[history] ready genesis=abc' } } }))
		return client
	}

	it('is retried after 30 s, again on the next failure, and keeps a successful ack unknown until data arrives', async () => {
		const client = await native()
		jest.useFakeTimers('modern')
		let loads = 0
		answerFor = (cmd) => {
			if (cmd.type !== 'historyLoad') return null
			loads += 1
			return loads < 3 ? { type: 'ack', ok: false, error: 'sync_failed' } : { type: 'ack', ok: true, result: {} }
		}
		const outcomes: string[] = []
		;(client.history as any).onLoadOutcome((o: string) => outcomes.push(o))
		expect((client.history as any).loadOutcome()).toBe('unknown')
		const first = client.history.load()
		const firstFailed = expect(first).rejects.toThrow('history_load_incomplete') // J71-3: the fixed code (the sync_failed retry still runs from the native text)
		await advance(READY_WAIT_MS)
		await firstFailed
		expect(loads).toBe(1)
		await until(() => loads >= 2, 300_000)
		expect(loads).toBe(2)
		await until(() => loads >= 3, 300_000)
		expect(loads).toBe(3)
		await advance(600_000)
		expect(loads).toBe(3)
		expect(outcomes).toEqual(['unknown', 'incomplete', 'unknown', 'incomplete', 'unknown'])
		expect((client.history as any).loadOutcome()).toBe('unknown')
	})

	it('is bounded: after the limit no further load is scheduled', async () => {
		const client = await native()
		jest.useFakeTimers('modern')
		let loads = 0
		answerFor = (cmd) => {
			if (cmd.type !== 'historyLoad') return null
			loads += 1
			return { type: 'ack', ok: false, error: 'sync_failed' }
		}
		const failed = expect(client.history.load()).rejects.toThrow('history_load_incomplete') // J71-3: the fixed code (the sync_failed retry still runs from the native text)
		await advance(READY_WAIT_MS)
		await failed
		await until(() => loads >= 11, 4_000_000)
		await advance(600_000)
		expect(loads).toBe(11)
	})

	it('reverse: another load failure is not retried by this rule', async () => {
		const client = await native()
		jest.useFakeTimers('modern')
		let loads = 0
		answerFor = (cmd) => {
			if (cmd.type !== 'historyLoad') return null
			loads += 1
			return { type: 'ack', ok: false, error: 'bad_request' }
		}
		const failed = expect(client.history.load()).rejects.toThrow('bad_request')
		await advance(READY_WAIT_MS)
		await failed
		await advance(600_000)
		expect(loads).toBe(1)
	})
})

const log = (message: string) => window.dispatchEvent(new CustomEvent('cashtreesios', { detail: { action: 'chatModuleEvent', event: { type: 'event:log', level: 'info', message } } }))
const row = (i: number) => ({ seq: i, ts: 1_790_000_000_000 + i, peer: '0x' + 'ab'.repeat(20), dir: 'in', sendId: `syn-${i}`, body: JSON.stringify({ id: String(i), text: 'synthetic' }) })

async function startedClient() {
	installShell()
	answerFor = (cmd) => (cmd.type === 'init' ? { type: 'ready', result: { historyApi: helloCapabilities.includes('history.v2') ? 2 : 0 } } : null)
	const client = createNativeConetChatClient(config())
	await client.init()
	return client
}

/** Runs one call to its end under fake timers and says how it ended. */
async function settle<T>(call: Promise<T>): Promise<{ value?: T; error?: string }> {
	let out: { value?: T; error?: string } | null = null
	call.then((value) => { out = { value } }, (e: Error) => { out = { error: e.message } })
	await until(() => out !== null, 120_000)
	return out ?? {}
}

describe('a history key that fails', () => {
	it('a load the module still answers is not a whole history', async () => {
		const client = await startedClient()
		const history = client.history as any
		log('[history] prepare failed')
		const seen: string[] = []
		history.onLoadOutcome((o: string) => seen.push(o))
		jest.useFakeTimers('modern')
		answerFor = (cmd) => (cmd.type === 'historyLoad' ? { type: 'ack', ok: true, result: {} } : null)
		await settle(history.load())
		expect(history.loadOutcome()).toBe('incomplete')
		expect(seen).not.toContain('complete')
	})
})

describe('what a history read answers', () => {
	async function reading(result: unknown, options?: unknown) {
		const client = await startedClient()
		log('[history] ready genesis=abc')
		jest.useFakeTimers('modern')
		answerFor = (cmd) => (cmd.type === 'historyRead' ? { type: 'ack', ok: true, ...(result === undefined ? {} : { result }) } : { type: 'ack', ok: true, result: {} })
		const history = client.history as any
		await settle(history.load())
		const ended = await settle<unknown[]>(history.read(options))
		return { ended, outcome: history.loadOutcome() as string }
	}
	for (const [name, result] of [['nothing', undefined], ['an object without entries', {}], ['a text', 'none'], ['only rows that cannot be read', [{ seq: 1 }, null]]] as const) {
		it(`${name}: a failed read, not an empty history`, async () => {
			const { ended } = await reading(result)
			expect(ended.error).toBe('history_read_failed') // J71-3: the fixed code (was history_read_unreadable)
		})
	}
	it('a successful historyLoad ack alone is accepted, not complete; an explicit historyRead array confirms it', async () => {
		const client = await startedClient()
		log('[history] ready genesis=abc')
		jest.useFakeTimers('modern')
		answerFor = (cmd) => cmd.type === 'historyLoad'
			? { type: 'ack', ok: true, result: null }
			: cmd.type === 'historyRead'
				? { type: 'ack', ok: true, result: [] }
				: { type: 'ack', ok: true, result: {} }
		const history = client.history as any
		await settle(history.load())
		expect(history.loadOutcome()).toBe('unknown')
		await expect(settle(history.read())).resolves.toMatchObject({ value: [] })
		expect(history.loadOutcome()).toBe('complete')
	})
	it('an empty list is an empty history', async () => {
		const { ended, outcome } = await reading([])
		expect(ended.value).toEqual([])
		expect(outcome).toBe('complete')
	})
	it('some rows that cannot be read: the others are returned and the history is not whole', async () => {
		const { ended, outcome } = await reading([row(1), { seq: 2 }])
		expect(ended.value).toHaveLength(1)
		expect(outcome).toBe('incomplete')
	})
})

describe('a module without history.v2', () => {
	beforeEach(() => { helloCapabilities = ['identity.native-keys.v1'] })
	afterEach(() => { helloCapabilities = V2_CAPABILITIES })

	async function loaded(answer: unknown, pointer: number | null | 'unreadable') {
		const client = await startedClient()
		log('[history] ready genesis=abc')
		jest.spyOn(client as any, 'readPointerSeq').mockImplementation(async () => {
			if (pointer === 'unreadable') throw new Error('unreadable')
			return pointer
		})
		jest.useFakeTimers('modern')
		answerFor = (cmd) => (cmd.type === 'historyLoad' ? { type: 'ack', ok: true, result: answer } : null)
		const history = client.history as any
		await settle(history.load())
		return history
	}

	for (const [name, answer, pointer, outcome] of [
		['an empty answer while the chain has a pointer', { entries: [] }, 5, 'incomplete'],
		['an empty answer while the pointer cannot be read', { entries: [] }, null, 'incomplete'],
		['an empty answer while reading the pointer fails', { entries: [] }, 'unreadable', 'incomplete'],
		['an empty answer and no pointer on the chain', { entries: [] }, 0, 'complete'],
		['an answer with no list', {}, 0, 'incomplete'],
		['rows', { entries: [row(1)] }, 5, 'complete'],
		['rows, one of which cannot be read', { entries: [row(1), { seq: 2 }] }, 5, 'incomplete'],
	] as const) {
		it(`${name}: ${outcome}`, async () => {
			const history = await loaded(answer, pointer)
			expect(history.loadOutcome()).toBe(outcome)
		})
	}
	it('an empty answer after an earlier whole load is judged again', async () => {
		const history = await loaded({ entries: [row(1)] }, 5)
		answerFor = (cmd) => (cmd.type === 'historyLoad' ? { type: 'ack', ok: true, result: { entries: [] } } : null)
		await settle(history.load())
		expect(history.loadOutcome()).toBe('incomplete')
	})
})

/**
 * 89c7665 (chat-sdk-android) answers, consumed by the PWA (receipt: AUDIT-chat-sdk-android-89c7665-response-shapes-20261205-r1.md, J65 item 2):
 * - historyRead ok:false (history_read_unavailable / history_read_failed / history_owner_changed) is ONE failed request: the read rejects with
 *   the module code and nothing re-requests it on its own (no high-frequency resend);
 * - historyLoad ok:true {source:'not_ready'} is accepted without a failure: the outcome stays unknown, the load resolves, no sync_failed retry;
 * - historyLoad ok:false history_load_incomplete is an incomplete load, not a sync_failed: no automatic re-send.
 */
describe('89c7665 answers: a refused history read is one request, never re-sent on its own', () => {
	for (const code of ['history_read_unavailable', 'history_read_failed', 'history_owner_changed'] as const) {
		it(`historyRead ok:false ${code}: one request, the read rejects with the code, nothing is re-requested in 10 min`, async () => {
			const client = await startedClient()
			log('[history] ready genesis=abc')
			jest.useFakeTimers('modern')
			let reads = 0
			answerFor = (cmd) => {
				if (cmd.type === 'historyLoad') return { type: 'ack', ok: true, result: {} }
				if (cmd.type === 'historyRead') {
					reads += 1
					return { type: 'ack', ok: false, error: code }
				}
				return null
			}
			const history = client.history as any
			await settle(history.load())
			const ended = await settle(history.read())
			expect(ended.error).toBe(code === 'history_read_unavailable' ? 'history_read_failed' : code) // J71-3: the retired code is the fixed one
			await advance(600_000)
			expect(reads).toBe(1)
		})
	}
})

describe('89c7665 answers: historyLoad not_ready and history_load_incomplete', () => {
	it('historyLoad ok:true source not_ready: accepted, not a failure; the outcome stays unknown, the load resolves, no sync_failed retry', async () => {
		const client = await startedClient()
		log('[history] ready genesis=abc')
		jest.useFakeTimers('modern')
		let loads = 0
		answerFor = (cmd) => {
			if (cmd.type === 'historyLoad') {
				loads += 1
				return { type: 'ack', ok: true, result: { source: 'not_ready' } }
			}
			return null
		}
		const history = client.history as any
		const seen: string[] = []
		history.onLoadOutcome((o: string) => seen.push(o))
		const ended = await settle(history.load())
		expect(ended.error).toBeUndefined()
		expect(history.loadOutcome()).toBe('unknown')
		expect(seen).not.toContain('complete')
		expect(seen).not.toContain('incomplete')
		await advance(600_000)
		expect(loads).toBe(1)
	})

	it('historyLoad ok:false history_load_incomplete: the load rejects with the code, the outcome is incomplete, and nothing re-sends it on its own', async () => {
		const client = await startedClient()
		log('[history] ready genesis=abc')
		jest.useFakeTimers('modern')
		let loads = 0
		answerFor = (cmd) => {
			if (cmd.type === 'historyLoad') {
				loads += 1
				return { type: 'ack', ok: false, error: 'history_load_incomplete' }
			}
			return null
		}
		const history = client.history as any
		const ended = await settle(history.load())
		expect(ended.error).toBe('history_load_incomplete')
		expect(history.loadOutcome()).toBe('incomplete')
		await advance(600_000)
		expect(loads).toBe(1)
	})
})
