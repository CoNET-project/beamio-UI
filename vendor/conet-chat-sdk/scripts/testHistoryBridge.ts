/**
 * The page side of the history commands (TABLE-history-return-format-j71-20261205-r2): the fixed codes, the load outcome, and the wait
 * before `init`. A fake worker answers the commands; no network, no IndexedDB. Run: npx tsx scripts/testHistoryBridge.ts
 */
import { createBeamioChatClient } from '../src/client.js'

let failures = 0
let passes = 0
const check = (name: string, ok: boolean): void => {
	if (ok) passes++
	else failures++
	console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`)
}
const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

type Msg = { type: string; reqId: number; [key: string]: unknown }
type Answer = (msg: Msg, worker: FakeWorker) => void

/** A worker stand-in: it records the commands and answers them through `answer`. */
class FakeWorker {
	readonly sent: Msg[] = []
	private readonly listeners: Array<(ev: { data: unknown }) => void> = []
	answer: Answer = () => undefined
	addEventListener(type: string, cb: (ev: { data: unknown }) => void): void {
		if (type === 'message') this.listeners.push(cb)
	}
	postMessage(msg: Msg): void {
		this.sent.push(msg)
		queueMicrotask(() => this.answer(msg, this))
	}
	emit(data: unknown): void {
		for (const cb of this.listeners) cb({ data })
	}
	terminate(): void {
		/* nothing to stop */
	}
}

// synthetic identity: the worker is a fake, so no key material is used
const config = {
	identity: { eoaAddress: '0x0000000000000000000000000000000000000001', pgpPrivateKeyArmored: 'x', pgpPassphrase: 'x', pgpPublicKeyArmored: 'x', ownRouteArmoredPublicKey: 'x' },
	getNodes: async () => [],
} as unknown as Parameters<typeof createBeamioChatClient>[0]
const readyOn = (msg: Msg, w: FakeWorker): boolean => {
	if (msg.type !== 'init') return false
	w.emit({ type: 'ready', reqId: msg.reqId })
	return true
}
const ackOk = (w: FakeWorker, msg: Msg, result?: unknown): void => w.emit({ type: 'ack', reqId: msg.reqId, ok: true, result })
const ackErr = (w: FakeWorker, msg: Msg, error: string): void => w.emit({ type: 'ack', reqId: msg.reqId, ok: false, error })
const fail = async (p: Promise<unknown>): Promise<string> =>
	p.then(
		() => 'resolved',
		(e: unknown) => (e instanceof Error ? e.message : String(e)),
	)

async function main(): Promise<void> {
	// --- a command before init waits for the worker, then answers once ----------
	{
		const w = new FakeWorker()
		w.answer = (msg, fw) => {
			if (readyOn(msg, fw)) return
			if (msg.type === 'historyRead') ackOk(fw, msg, [])
		}
		const client = createBeamioChatClient(config, { workerFactory: () => w as unknown as Worker })
		let settled = false
		const p = client.history.read({}).then((v) => {
			settled = true
			return v
		})
		await tick()
		check('a read before init waits (no command is sent, nothing is answered)', !settled && w.sent.length === 0)
		await client.init()
		const rows = await p
		check('the read sent after init answers the rows (an empty list is a success)', Array.isArray(rows) && rows.length === 0)
		check('the read reached the worker once', w.sent.filter((m) => m.type === 'historyRead').length === 1)
		client.destroy()
	}

	// --- destroy ends a wait before init with history_owner_changed -------------
	{
		const w = new FakeWorker()
		const client = createBeamioChatClient(config, { workerFactory: () => w as unknown as Worker })
		const p = fail(client.history.openConversation('conv', {} as never))
		client.destroy()
		check('destroy ends a wait before init with history_owner_changed', (await p) === 'history_owner_changed')
	}

	// --- full load: tail batch → complete; ack alone is not enough ---------------
	{
		const w = new FakeWorker()
		w.answer = (msg, fw) => {
			if (readyOn(msg, fw)) return
			if (msg.type === 'historyLoad') {
				fw.emit({ type: 'event:historyBuffer', payload: { peer: 'all', entries: [], isTail: true } })
				ackOk(fw, msg, null)
			}
		}
		const client = createBeamioChatClient(config, { workerFactory: () => w as unknown as Worker })
		await client.init()
		const seen: string[] = []
		client.history.onLoadOutcome?.((o) => seen.push(o))
		check('the outcome is unknown before any load', client.history.loadOutcome?.() === 'unknown')
		const r = await fail(client.history.load({}))
		check('a full load with its tail resolves (historyLoad success is result null)', r === 'resolved')
		check('a full load with its tail is complete', client.history.loadOutcome?.() === 'complete' && seen.join() === 'complete')
		client.destroy()
	}

	// --- full load: an ack without the tail is history_load_incomplete ----------
	{
		const w = new FakeWorker()
		w.answer = (msg, fw) => {
			if (readyOn(msg, fw)) return
			if (msg.type === 'historyLoad') ackOk(fw, msg, null)
		}
		const client = createBeamioChatClient(config, { workerFactory: () => w as unknown as Worker })
		await client.init()
		const r = await fail(client.history.load({}))
		check('an acknowledged load without its tail is history_load_incomplete', r === 'history_load_incomplete')
		check('that load is incomplete', client.history.loadOutcome?.() === 'incomplete')
		client.destroy()
	}

	// --- a failed load: the worker's fixed code is kept; the outcome is incomplete
	{
		const w = new FakeWorker()
		w.answer = (msg, fw) => {
			if (readyOn(msg, fw)) return
			if (msg.type === 'historyLoad') ackErr(fw, msg, 'history_owner_changed')
		}
		const client = createBeamioChatClient(config, { workerFactory: () => w as unknown as Worker })
		await client.init()
		const r = await fail(client.history.load({}))
		check('a failed load keeps the fixed code', r === 'history_owner_changed')
		check('a failed load is incomplete', client.history.loadOutcome?.() === 'incomplete')
		client.destroy()
	}

	// --- a peer load says nothing about the whole history ------------------------
	{
		const w = new FakeWorker()
		w.answer = (msg, fw) => {
			if (readyOn(msg, fw)) return
			if (msg.type === 'historyLoad') {
				fw.emit({ type: 'event:historyBuffer', payload: { peer: '0xabc', entries: [], isTail: true } })
				ackOk(fw, msg, null)
			}
		}
		const client = createBeamioChatClient(config, { workerFactory: () => w as unknown as Worker })
		await client.init()
		const r = await fail(client.history.load({ peer: '0xabc' }))
		check('a peer load resolves on its ack and tail', r === 'resolved')
		check('a peer load leaves the outcome unknown', client.history.loadOutcome?.() === 'unknown')
		client.destroy()
	}

	// --- read / page failures: fixed codes pass through, free text becomes the operation's code -
	{
		const w = new FakeWorker()
		const next: string[] = []
		w.answer = (msg, fw) => {
			if (readyOn(msg, fw)) return
			if (msg.type === 'historyRead') ackErr(fw, msg, next.shift() ?? 'history_read_failed')
			if (msg.type === 'historyLocalLoadOlder') ackErr(fw, msg, next.shift() ?? 'bad_request')
			if (msg.type === 'historyLocalOpen') ackErr(fw, msg, next.shift() ?? 'bad_request')
		}
		const client = createBeamioChatClient(config, { workerFactory: () => w as unknown as Worker })
		await client.init()
		next.push('history_read_failed')
		check('a fixed read code is kept', (await fail(client.history.read({}))) === 'history_read_failed')
		next.push('account_signer_address_mismatch')
		check('a free-text read failure becomes history_read_failed', (await fail(client.history.read({}))) === 'history_read_failed')
		next.push('bad_request')
		check('bad_request from a page is kept', (await fail(client.history.loadOlder('c', 'cur', {} as never))) === 'bad_request')
		next.push('Cannot read properties of null')
		check('a free-text page failure becomes history_read_failed', (await fail(client.history.openConversation('c', {} as never))) === 'history_read_failed')
		client.destroy()
	}

	// --- R4-04: a tail that arrives after the load gave up completes it (not sticky incomplete) ---
	{
		const w = new FakeWorker()
		w.answer = (msg, fw) => {
			if (readyOn(msg, fw)) return
			if (msg.type === 'historyLoad') ackOk(fw, msg, null) // acknowledged, no tail yet
		}
		const client = createBeamioChatClient(config, { workerFactory: () => w as unknown as Worker })
		await client.init()
		const seen: string[] = []
		client.history.onLoadOutcome?.((o) => seen.push(o))
		const r = await fail(client.history.load({}))
		check('R4-04: an acknowledged load without its tail is incomplete first', r === 'history_load_incomplete' && client.history.loadOutcome?.() === 'incomplete')
		w.emit({ type: 'event:historyBuffer', payload: { peer: 'all', entries: [], isTail: true } })
		check('R4-04: the late tail completes the outcome', client.history.loadOutcome?.() === 'complete' && seen.join() === 'incomplete,complete')
		w.emit({ type: 'event:historyBuffer', payload: { peer: 'all', entries: [], isTail: true } })
		check('R4-04: a further tail changes nothing', seen.join() === 'incomplete,complete')
		client.destroy()
	}

	// --- R4-04: a late tail does not complete a load that ended because the owner changed ---
	{
		const w = new FakeWorker()
		w.answer = (msg, fw) => {
			if (readyOn(msg, fw)) return
			if (msg.type === 'historyLoad') ackErr(fw, msg, 'history_owner_changed')
		}
		const client = createBeamioChatClient(config, { workerFactory: () => w as unknown as Worker })
		await client.init()
		const r = await fail(client.history.load({}))
		w.emit({ type: 'event:historyBuffer', payload: { peer: 'all', entries: [], isTail: true } })
		check('R4-04: owner changed stays incomplete when a tail arrives later', r === 'history_owner_changed' && client.history.loadOutcome?.() === 'incomplete')
		client.destroy()
	}

	// --- destroy ends a pending command with history_owner_changed --------------
	{
		const w = new FakeWorker()
		w.answer = (msg, fw) => {
			readyOn(msg, fw)
		}
		const client = createBeamioChatClient(config, { workerFactory: () => w as unknown as Worker })
		await client.init()
		const p = fail(client.history.read({}))
		await tick()
		client.destroy()
		check('destroy ends a pending read with history_owner_changed', (await p) === 'history_owner_changed')
	}

	console.log(`history bridge: ${passes} passed, ${failures} failed`)
	if (failures) process.exit(1)
}

void main()
