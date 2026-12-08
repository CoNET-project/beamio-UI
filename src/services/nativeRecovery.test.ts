/**
 * @jest-environment node
 *
 * Native account creation through the shell: a create result that reaches the page before the ack is held and released
 * by the ack ok (either order); a refused ack discards it. The recovery path is removed (the PWA handles recovery codes).
 */
import { NATIVE_ACCOUNT_CREATE_OPEN_COMMAND, nativeAccountCreateOpen, onNativeAccountCreateResult } from './nativeRecovery'

type Sent = Record<string, unknown>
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

let sent: Sent[] = []

/** Lets the fake shell's replies (timers) and the promise chain run, under fake timers. */
async function settle<T>(p: Promise<T>): Promise<T> {
	let done = false
	void p.then(() => (done = true))
	for (let i = 0; i < 500 && !done; i++) {
		jest.advanceTimersByTime(1)
		await Promise.resolve()
	}
	return p
}

beforeEach(() => {
	sent = []
})
afterEach(() => {
	delete w.CashTreesIOS
})

/** A shell that sends the RESULT event first and the ack after it, or the other way round. */
function installOrderedShell(openCommand: string, results: (reqId: number) => Array<Record<string, unknown>>, ack: Record<string, unknown>, order: 'result_first' | 'ack_first'): void {
	w.CashTreesIOS = {
		chatModuleCommand: (p: { command: Sent }) => {
			const cmd = p.command
			sent.push(cmd)
			const send = (payload: Record<string, unknown>, delay: number) =>
				setTimeout(() => window.dispatchEvent(new CustomEvent('cashtreesios', { detail: { action: 'chatModuleEvent', event: payload } })), delay)
			if (cmd.type === 'hello') send({ type: 'ack', reqId: cmd.reqId, ok: true, result: { capabilities: [] } }, 0)
			else if (cmd.type === openCommand) {
				const reqId = cmd.reqId as number
				const resultDelay = order === 'result_first' ? 0 : 5
				const ackDelay = order === 'result_first' ? 5 : 0
				for (const r of results(reqId)) send(r, resultDelay)
				send({ ...ack, reqId }, ackDelay)
			}
		},
	}
}

describe('account create: the result may reach the page before the ack, either order is accepted', () => {
	afterEach(() => {
		jest.useRealTimers()
	})

	it('account create: a result BEFORE the ack is delivered when the ack ok arrives, in either order; before a refused ack it is discarded', async () => {
		const eoaCreate = '0x' + 'cd'.repeat(20)
		const result = (reqId: number) => ({ type: 'nativeAccountCreateResult', reqId, ok: true, result: { code: 'ok', eoa: eoaCreate } })
		for (const order of ['result_first', 'ack_first'] as const) {
			jest.useFakeTimers()
			installOrderedShell(NATIVE_ACCOUNT_CREATE_OPEN_COMMAND, (reqId) => [result(reqId)], { type: 'ack', ok: true, page: 'opened' }, order)
			const got: unknown[] = []
			const off = onNativeAccountCreateResult((r) => got.push(r))
			await expect(settle(nativeAccountCreateOpen('someone'))).resolves.toMatchObject({ ok: true })
			jest.advanceTimersByTime(20)
			expect(got).toEqual([{ code: 'ok', eoa: eoaCreate }])
			off()
			jest.useRealTimers()
		}
		jest.useFakeTimers()
		installOrderedShell(NATIVE_ACCOUNT_CREATE_OPEN_COMMAND, (reqId) => [result(reqId)], { type: 'ack', ok: false, error: 'not_available' }, 'result_first')
		const refused: unknown[] = []
		const off = onNativeAccountCreateResult((r) => refused.push(r))
		await settle(nativeAccountCreateOpen('someone'))
		jest.advanceTimersByTime(20)
		expect(refused).toEqual([])
		off()
	})

	it('the create hold is wired in the source: held create results are released only after the ack ok', () => {
		const fs = require('fs') as typeof import('fs')
		const src = fs.readFileSync(require('path').join(__dirname, 'nativeRecovery.ts'), 'utf8')
		expect(src).toMatch(/openedCreateReqId = reqId\s*\n\s*for \(const p of held\) for \(const replay of createReplays\) replay\(p\)/)
	})
})
