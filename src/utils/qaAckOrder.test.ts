// the receipt-order hook is a compile-time QA switch; without the switch it does nothing and has no global.
import fs from 'fs'
import path from 'path'

describe('qaAckOrder (test-only hook)', () => {
	it('without REACT_APP_QA_ACK_ORDER_HOOK=true: qaHoldAck returns at once and no global exists', async () => {
		const prev = process.env.REACT_APP_QA_ACK_ORDER_HOOK
		delete process.env.REACT_APP_QA_ACK_ORDER_HOOK
		jest.resetModules()
		const mod = await import('./qaAckOrder')
		expect(mod.QA_ACK_ORDER_HOOK).toBe(false)
		await mod.qaHoldAck('s1') // returns, does not wait
		expect((window as unknown as Record<string, unknown>).__beamioQaAckOrder).toBeUndefined()
		if (prev !== undefined) process.env.REACT_APP_QA_ACK_ORDER_HOOK = prev
	})

	it('a value other than "true" does not turn it on (no truthy coercion): only the exact string of the build', async () => {
		for (const v of ['1', 'yes', 'TRUE', 'false', '']) {
			process.env.REACT_APP_QA_ACK_ORDER_HOOK = v
			jest.resetModules()
			const mod = await import('./qaAckOrder')
			expect(mod.QA_ACK_ORDER_HOOK).toBe(false)
		}
		delete process.env.REACT_APP_QA_ACK_ORDER_HOOK
	})

	it('with the build switch: hold the next sends and release them in the order QA chooses (out of order)', async () => {
		process.env.REACT_APP_QA_ACK_ORDER_HOOK = 'true'
		jest.resetModules()
		const mod = await import('./qaAckOrder')
		expect(mod.QA_ACK_ORDER_HOOK).toBe(true)
		const hook = (window as unknown as { __beamioQaAckOrder: { holdNext(n: number): void; release(id?: string): void; held(): string[] } }).__beamioQaAckOrder
		hook.holdNext(2)
		const order: string[] = []
		const p1 = mod.qaHoldAck('first').then(() => order.push('first'))
		const p2 = mod.qaHoldAck('second').then(() => order.push('second'))
		await mod.qaHoldAck('third') // not held: only two were asked for
		expect(hook.held()).toEqual(['first', 'second'])
		hook.release('second') // the second receipt arrives first
		await p2
		expect(order).toEqual(['second'])
		hook.release()
		await p1
		expect(order).toEqual(['second', 'first'])
		delete process.env.REACT_APP_QA_ACK_ORDER_HOOK
		delete (window as unknown as Record<string, unknown>).__beamioQaAckOrder
	})

	it('the source gates every branch behind the compile-time constant and reads no URL, storage, global or remote setting; craco defines it from the build environment only', () => {
		const src = fs.readFileSync(path.join(__dirname, 'qaAckOrder.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
		expect(src).toMatch(/export const QA_ACK_ORDER_HOOK = process\.env\.REACT_APP_QA_ACK_ORDER_HOOK === 'true'/)
		// every gate in the sources is the INLINE test, which DefinePlugin folds; the exported constant is kept only for tests, and nothing in the production sources reads it
		expect((src.match(/(?<![A-Za-z_.])QA_ACK_ORDER_HOOK(?![A-Za-z_])/g) ?? []).length).toBe(1)
		expect(src).toMatch(/if \(process\.env\.REACT_APP_QA_ACK_ORDER_HOOK !== 'true'\) return/)
		expect(src).toMatch(/if \(process\.env\.REACT_APP_QA_ACK_ORDER_HOOK === 'true' && typeof window !== 'undefined'\)/)
		expect(src).not.toMatch(/location|URLSearchParams|localStorage|sessionStorage|fetch\(|indexedDB|document\.cookie/)
		const craco = fs.readFileSync(path.join(__dirname, '../../craco.config.js'), 'utf8')
		expect(craco).toMatch(/'process\.env\.REACT_APP_QA_ACK_ORDER_HOOK': JSON\.stringify\(process\.env\.REACT_APP_QA_ACK_ORDER_HOOK === 'true' \? 'true' : 'false'\)/)
		expect(craco).toMatch(/'process\.env\.REACT_APP_QA_BROWSER_SEND_TRACE': JSON\.stringify\(process\.env\.REACT_APP_QA_BROWSER_SEND_TRACE === 'true' \? 'true' : 'false'\)/)
		const chat = fs.readFileSync(path.join(__dirname, '../pages/chat/chat.tsx'), 'utf8')
		expect(chat).toMatch(/await qaHoldAck\(/)
	})

	it('the read-only state export carries only sendId, status, from, createdAt, the peer\'s last 6 characters, queue sendId / state / attempts and queue document sendIds: nothing else leaves, whatever a probe returns', async () => {
		process.env.REACT_APP_QA_ACK_ORDER_HOOK = 'true'
		jest.resetModules()
		const mod = await import('./qaAckOrder')
		mod.qaRegisterProbe('chats', () => [{ address: '0xAAAAaaaaBBBBbbbbCCCCccccDDDDddddEEEEeeee', messages: [{ sendId: 's1', status: 'sent', from: 'me', createdAt: 5, text: 'SECRET-TEXT', armor: 'SECRET-ARMOR', armorDigest: '0xSECRETDIGEST', fileMessageCipher: 'SECRET-CIPHER' }] }])
		mod.qaRegisterProbe('queue', () => [{ sendId: 's1', state: 'awaiting', attempts: 3, text: 'SECRET-TEXT', armor: 'SECRET-ARMOR', confirmedSince: null, lastAttemptAt: 7 }, { sendId: 's2', state: 'confirmed', attempts: 1, confirmedSince: Date.now() - 120_000, lastAttemptAt: 9, text: 'SECRET-TEXT' }])
		mod.qaRegisterProbe('kicks', () => [{ at: 11, trigger: 'heartbeat', online: false, started: 2, note: 'SECRET-TEXT' } as never, { at: 12, trigger: 'Bad Trigger With Spaces', online: true, started: 0 }])
		mod.qaRegisterProbe('docs', async () => ['chat-queue-v1:0xeoa:s1', 'chat-queue-v1:0xeoa:s2'])
		mod.qaRegisterProbe('conversation', () => ({ address: '0xAAAAaaaaBBBBbbbbCCCCccccDDDDddddEEEEeeee', messages: [{ sendId: 's1', status: 'delivered', from: 'me', createdAt: 5, text: 'SECRET-TEXT', sendError: 'route_unconfirmed' }, { sendId: 's2', status: 'failed', from: 'me', createdAt: 6, sendError: 'A sentence with the contact key 0xABC' }], libraryAcked: ['s1'], libraryMode: true, purgedFlag: false, libraryState: 'purged' }))
		const hook = (window as unknown as { __beamioQaAckOrder: { state(): Promise<unknown> } }).__beamioQaAckOrder
		const state = (await hook.state()) as { chats: Array<{ peer: string; messages: Array<Record<string, unknown>> }>; queue: Array<Record<string, unknown>>; queueDocs: string[]; lock: Record<string, unknown> }
		expect(state.chats).toEqual([{ peer: 'eeeeee', messages: [{ sendId: 's1', status: 'sent', from: 'me', createdAt: 5 }] }])
		expect(state.queue).toEqual([{ sendId: 's1', state: 'awaiting', attempts: 3, confirmedSince: 0, lastAttemptAt: 7 }, { sendId: 's2', state: 'confirmed', attempts: 1, confirmedSince: expect.any(Number), lastAttemptAt: 9 }])
		const extra = state as unknown as { kicks: unknown; confirmedUnbacked: { count: number; oldestAgeMs: number } }
		expect(extra.kicks).toEqual([{ at: 11, trigger: 'heartbeat', online: false, started: 2 }, { at: 12, trigger: '', online: true, started: 0 }]) // a trigger that is not a plain code is dropped, no note leaves
		expect(extra.confirmedUnbacked.count).toBe(1)
		expect(extra.confirmedUnbacked.oldestAgeMs).toBeGreaterThanOrEqual(119_000)
		expect((state as unknown as { conversation: unknown }).conversation).toEqual({ peer: 'eeeeee', messages: [{ sendId: 's1', status: 'delivered', from: 'me', createdAt: 5, sendError: 'route_unconfirmed' }, { sendId: 's2', status: 'failed', from: 'me', createdAt: 6, sendError: '' }], libraryAcked: ['s1'], libraryMode: true, purgedFlag: false, libraryState: 'purged', persistMode: null, capable: null, mountAt: 0, seen: {}, libraryRead: null, firstCopySource: null }) // an error CODE leaves; a sentence never does
		expect(state.queueDocs).toEqual(['s1', 's2'])
		const text = JSON.stringify(state)
		for (const secret of ['SECRET-TEXT', 'SECRET-ARMOR', 'SECRET', '0xeoa', 'AAAAaaaa']) expect(text).not.toContain(secret)
		for (const v of Object.values(state.lock)) expect(['number', 'boolean']).toContain(typeof v)
		delete process.env.REACT_APP_QA_ACK_ORDER_HOOK
		delete (window as unknown as Record<string, unknown>).__beamioQaAckOrder
	})

	it('without the build switch the probes cannot be registered and nothing is exported', async () => {
		delete process.env.REACT_APP_QA_ACK_ORDER_HOOK
		jest.resetModules()
		const mod = await import('./qaAckOrder')
		mod.qaRegisterProbe('chats', () => [{ address: '0x1', messages: [] }])
		const state = await mod.qaExportState()
		expect(state.chats).toEqual([])
		expect((window as unknown as Record<string, unknown>).__beamioQaAckOrder).toBeUndefined()
	})

	it('the probes are registered only inside the compile-time switch (App.tsx and chat.tsx)', () => {
		const app = fs.readFileSync(path.join(__dirname, '../App.tsx'), 'utf8')
		const chat = fs.readFileSync(path.join(__dirname, '../pages/chat/chat.tsx'), 'utf8')
		expect(app).toMatch(/if \(process\.env\.REACT_APP_QA_ACK_ORDER_HOOK !== 'true'\) return undefined\s*qaRegisterProbe\('chats'/)
		expect(chat).toMatch(/if \(process\.env\.REACT_APP_QA_ACK_ORDER_HOOK === 'true'\) \{[^}]*qaRegisterProbe\('queue', \(\) => queue\.snapshot\(\)\)[^}]*qaRegisterProbe\('conversation'/)
		expect(chat).toMatch(/if \(process\.env\.REACT_APP_QA_ACK_ORDER_HOOK === 'true'\) \{ qaRegisterProbe\('queue', null\); qaRegisterProbe\('conversation', null\); qaRegisterProbe\('kicks', null\) \}/)
		expect(chat).toMatch(/qaRegisterProbe\('kicks', \(\) => queue\.kickLog\(\)\)/)
		const src = fs.readFileSync(path.join(__dirname, 'qaAckOrder.ts'), 'utf8')
		expect(src).toMatch(/export function qaRegisterProbe\(kind: 'chats' \| 'queue' \| 'docs' \| 'conversation' \| 'kicks' \| 'persist', fn: [^)]*\): void \{\s*if \(process\.env\.REACT_APP_QA_ACK_ORDER_HOOK !== 'true'\) return/)
	})
})

describe('the state is printed to the console every 5 s (no debugger, no WebSocket)', () => {
	const state = {
		chats: [], queueDocs: ['a', 'b'], lock: { writing: false, unsaved: 0, queued: 2, awaiting: 1, dirtyDrafts: 0, inFlight: 0, heldReload: true, heldRefreshes: 0 },
		queue: [{ sendId: '1767225600000-aaaa1111', state: 'awaiting', attempts: 2, confirmedSince: 0, lastAttemptAt: 5 }, { sendId: '1767225600001-bbbb2222', state: 'confirmed', attempts: 1, confirmedSince: 9, lastAttemptAt: 9 }],
		kicks: [{ at: 1, trigger: 'load', online: true, started: 2 }, { at: 2, trigger: 'heartbeat', online: false, started: 0 }],
		confirmedUnbacked: { count: 1, oldestAgeMs: 123 },
		receiptHold: { held: 5, noKey: 2, unreadable: 1, disk: 1, permanent: 1 },
		transportFault: { mode: 'network_error', hits: 3 },
		receiveCounters: { totals: { arr: 7, dd: 3, ra: 1, re: 4, ro: 3, rf: 1, rk: 0, rn: 0 }, ids: [{ id: 'aaaa1111', arr: 2, dd: 1, ra: 0, re: 1, ro: 1, rf: 0, rk: 0, rn: 0 }] },
		receipts: [{ at: 7, id: 'aaaa1111', from: 'abcdef', outcome: 'no_queue_item' }],
		events: [{ at: 1, n: 'app_start', id: '', dt: 0, x: '' }, { at: 9, n: 'accepted', id: 'aaaa1111', dt: 42, x: '' }, { at: 12, n: 'kick', id: '', dt: 0, x: 'heartbeat' }],
		conversation: { peer: 'eeeeee', messages: [{ sendId: '1767225600000-aaaa1111', status: 'sent', from: 'me', createdAt: 5, sendError: 'route_unconfirmed' }], libraryAcked: ['1767225600001-bbbb2222'], libraryMode: true, purgedFlag: false, libraryState: 'purged', persistMode: 'library', capable: true, mountAt: 5, seen: { aaaa1111: 3 }, libraryRead: 'not_read' },
	}
	it('the line has the fixed tag and carries the queue, kicks, confirmedUnbacked and the conversation evidence, with ids cut to 8 characters', async () => {
		jest.resetModules()
		process.env.REACT_APP_QA_ACK_ORDER_HOOK = 'true'
		const mod = await import('./qaAckOrder')
		const line = mod.qaStateLine(state as never, 1000)
		expect(line.startsWith('[QA-STATE] {')).toBe(true)
		const body = JSON.parse(line.slice('[QA-STATE] '.length))
		expect(body.t).toBe(1000)
		expect(body.q).toEqual([{ id: 'aaaa1111', s: 'awaiting', a: 2, cs: 0, la: 5 }, { id: 'bbbb2222', s: 'confirmed', a: 1, cs: 9, la: 9 }])
		expect(body.k).toEqual([{ at: 1, tr: 'load', on: 1, n: 2 }, { at: 2, tr: 'heartbeat', on: 0, n: 0 }])
		expect(body.cu).toEqual({ count: 1, oldestAgeMs: 123 })
		expect(body.qd).toBe(2)
		expect(body.rh).toEqual({ h: 5, k: 2, u: 1, d: 1, p: 1 }) // counters only
		expect(body.ft).toEqual({ m: 'network_error', n: 3 })
		expect(body.rx).toEqual({ t: { arr: 7, dd: 3, ra: 1, re: 4, ro: 3, rf: 1, rk: 0, rn: 0 }, i: [{ id: 'aaaa1111', arr: 2, dd: 1, ra: 0, re: 1, ro: 1, rf: 0, rk: 0, rn: 0 }] })
		expect(body.c).toEqual({ peer: 'eeeeee', ma: 5, sn: { aaaa1111: 3 }, lr: 'not_read', lm: true, pf: false, ls: 'purged', pm: 'library', cp: true, ack: ['bbbb2222'], m: [{ id: 'aaaa1111', s: 'sent', e: 'route_unconfirmed' }] })
		expect(body.c.pm).toBe('library') // the persistence rule as it is NOW, read live (not the cache of the last decision)
		expect(body.c.cp).toBe(true)
		expect(body.rc).toEqual([{ at: 7, id: 'aaaa1111', f: 'abcdef', o: 'no_queue_item' }])
		expect(body.ev).toEqual([{ at: 1, n: 'app_start' }, { at: 9, n: 'accepted', id: 'aaaa1111', dt: 42 }, { at: 12, n: 'kick', x: 'heartbeat' }])
		expect(body.lk).toEqual({ w: 0, u: 0, q: 2, aw: 1, d: 0, f: 0, h: 1 })
		expect(line).not.toContain('1767225600000-aaaa1111') // the full id never prints
		delete process.env.REACT_APP_QA_ACK_ORDER_HOOK
		delete (window as unknown as Record<string, unknown>).__beamioQaAckOrder
	})
	it('a conversation of many messages is cut so that the line fits one logcat entry', async () => {
		jest.resetModules()
		process.env.REACT_APP_QA_ACK_ORDER_HOOK = 'true'
		const mod = await import('./qaAckOrder')
		const many = { ...state, queue: Array.from({ length: 60 }, (_, i) => ({ sendId: `${1767225600000 + i}-xxxxxx${i}`, state: 'failed', attempts: i, confirmedSince: 0, lastAttemptAt: i })), conversation: { ...state.conversation, messages: Array.from({ length: 200 }, (_, i) => ({ sendId: `${1767225600000 + i}-yyyyyy${i}`, status: 'sent', from: 'me', createdAt: i, sendError: '' })) } }
		const line = mod.qaStateLine(many as never, 1)
		expect(line.length).toBeLessThanOrEqual(2800)
		expect(() => JSON.parse(line.slice('[QA-STATE] '.length))).not.toThrow()
		delete process.env.REACT_APP_QA_ACK_ORDER_HOOK
		delete (window as unknown as Record<string, unknown>).__beamioQaAckOrder
	})
	it('the timer sits inside the compile-time switch, prints one console.info per 5 s, and never throws into the page; no WebSocket is involved', async () => {
		const src = fs.readFileSync(path.join(__dirname, 'qaAckOrder.ts'), 'utf8')
		expect(src).toMatch(/if \(process\.env\.REACT_APP_QA_ACK_ORDER_HOOK === 'true' && typeof window !== 'undefined'\) \{[\s\S]*?window\.setInterval\(\(\) => \{\s*void qaExportState\(\)\.then\(\(st\) => qaEmitStateLine\(qaStateLine\(st, Date\.now\(\)\)\)\)\.catch\(\(\) => undefined\)\s*\}, 5000\)\s*\}/)
		expect(src).not.toMatch(/WebSocket|ws:\/\//)
	})
	it('with the switch off nothing is installed and no line is printed', async () => {
		jest.resetModules()
		delete process.env.REACT_APP_QA_ACK_ORDER_HOOK
		jest.useFakeTimers()
		const info = jest.spyOn(console, 'info').mockImplementation(() => undefined)
		const mod = await import('./qaAckOrder')
		mod.qaTraceSend({ stage: 'attempt_start', sendId: 'SECRET-SEND-ID' })
		expect(mod.qaTraceClick()).toBeUndefined()
		expect(mod.qaSendTraceList()).toEqual([])
		jest.advanceTimersByTime(30_000)
		expect(info.mock.calls.filter((c) => String(c[0]).startsWith('[QA-STATE]'))).toEqual([])
		expect(info.mock.calls.filter((c) => String(c[0]).startsWith('[QA-SEND]'))).toEqual([])
		info.mockRestore()
		jest.useRealTimers()
	})

	it('the line goes through the shells\' debug-log bridge (the production build strips console.*), and still to the console; a bridge that throws never reaches the page', async () => {
		jest.resetModules()
		process.env.REACT_APP_QA_ACK_ORDER_HOOK = 'true'
		const mod = await import('./qaAckOrder')
		const info = jest.spyOn(console, 'info').mockImplementation(() => undefined)
		const calls: string[] = []
		const w = window as unknown as Record<string, unknown>
		w.CashTreesAndroid = { debugLog: (level: string, line: string) => { calls.push(`android:${level}:${line}`) } }
		mod.qaEmitStateLine('[QA-STATE] {"t":1}')
		expect(calls).toEqual(['android:info:[QA-STATE] {"t":1}'])
		delete w.CashTreesAndroid
		w.CashTreesIOS = { debugLog: (level: string, line: string) => { calls.push(`ios:${level}:${line}`) } }
		mod.qaEmitStateLine('[QA-STATE] {"t":2}')
		expect(calls[1]).toBe('ios:info:[QA-STATE] {"t":2}')
		w.CashTreesIOS = { debugLog: () => { throw new Error('bridge down') } }
		expect(() => mod.qaEmitStateLine('[QA-STATE] {"t":3}')).not.toThrow()
		expect(info.mock.calls.map((c) => c[0])).toEqual(['[QA-STATE] {"t":1}', '[QA-STATE] {"t":2}', '[QA-STATE] {"t":3}'])
		delete w.CashTreesIOS
		info.mockRestore()
		delete process.env.REACT_APP_QA_ACK_ORDER_HOOK
		delete w.__beamioQaAckOrder
	})
	it('the build strips console calls, which is why the bridge is used', () => {
		const craco = fs.readFileSync(path.join(__dirname, '../../craco.config.js'), 'utf8')
		expect(craco).toMatch(/drop_console: true/)
	})

	it('events: click, queue_doc_landed and accepted carry dt (ms since the click); attempt_start, post_answer, native_chat_ready, kick, network_up are recorded with ms timestamps; names and details are plain codes; ids are cut', async () => {
		jest.resetModules()
		process.env.REACT_APP_QA_ACK_ORDER_HOOK = 'true'
		jest.useFakeTimers('modern')
		jest.setSystemTime(new Date(1_800_000_000_000))
		const mod = await import('./qaAckOrder')
		mod.qaEvent('click')
		jest.setSystemTime(new Date(1_800_000_000_250))
		mod.qaEvent('queue_doc_landed', '1767225600000-aaaa1111')
		jest.setSystemTime(new Date(1_800_000_000_300))
		mod.qaEvent('accepted', '1767225600000-aaaa1111')
		mod.qaEvent('attempt_start', '1767225600000-aaaa1111')
		mod.qaEvent('post_answer', '1767225600000-aaaa1111')
		mod.qaEvent('native_chat_ready')
		mod.qaEvent('kick', undefined, 'heartbeat')
		mod.qaEvent('bad name!', undefined, 'bad detail 1')
		const list = mod.qaEventList()
		const by = (n: string) => list.filter((e) => e.n === n)
		expect(by('app_start').length).toBe(1)
		expect(by('queue_doc_landed')[0]).toMatchObject({ id: 'aaaa1111', dt: 250 })
		expect(by('accepted')[0]).toMatchObject({ id: 'aaaa1111', dt: 300 })
		expect(by('click')[0].dt).toBeUndefined()
		expect(by('kick')[0].x).toBe('heartbeat')
		expect(list.some((e) => e.n === 'badname')).toBe(true) // cut to plain letters
		expect(JSON.stringify(list)).not.toContain('1767225600000-aaaa1111')
		for (const e of list) expect(Number.isFinite(e.at)).toBe(true)
		window.dispatchEvent(new Event('online'))
		expect(mod.qaEventList().some((e) => e.n === 'network_up')).toBe(true)
		for (let i = 0; i < 200; i++) mod.qaEvent('kick')
		expect(mod.qaEventList().length).toBe(120)
		jest.useRealTimers()
		delete process.env.REACT_APP_QA_ACK_ORDER_HOOK
		delete (window as unknown as Record<string, unknown>).__beamioQaAckOrder
	})

	it('send trace correlates independent queue readback, entry post, and native reqId using opaque per-document aliases only', async () => {
		process.env.REACT_APP_QA_ACK_ORDER_HOOK = 'true'
		jest.resetModules()
		const mod = await import('./qaAckOrder')
		const sid = 'REAL-SEND-ID-DO-NOT-EXPORT'
		const digest = '0xabcdef0123456789'
		const click = mod.qaTraceClick()
		mod.qaTraceSend({ stage: 'queue_write', sendId: sid, click, outcome: 'write_ok' })
		mod.qaTraceSend({ stage: 'queue_readback', sendId: sid, outcome: 'confirmed' })
		const attemptToken = mod.qaStartSendAttempt(sid)!
		mod.qaTraceSend({ stage: 'entry_post_start', sendId: sid })
		mod.qaTraceSend({ stage: 'entry_post_result', sendId: sid, receiptKind: mod.qaBrowserReceiptKind(200, JSON.stringify({ ok: true, stored: true, h: digest }), digest) })
		mod.qaTraceBridgeRequest({ sendId: sid, requestId: 600000001, digest, generation: 7, attemptToken })
		mod.qaTraceBridgeResult(600000001, { sendId: sid, armorDigest: digest, sent: true, entryAnswer: { kind: 'bound', stored: true, h: digest } }, true)
		mod.qaTraceSend({ stage: 'mailbox_ack_request', channel: 'mailbox_ack', receiptKind: 'not_applicable' })
		const trace = mod.qaSendTraceList()
		const text = JSON.stringify(trace)
		const entry = trace.find((e) => e.stage === 'entry_post_result')!
		const write = trace.find((e) => e.stage === 'queue_write')!
		const request = trace.find((e) => e.stage === 'bridge_request')!
		const reply = trace.find((e) => e.stage === 'bridge_answer')!
		expect(entry).toMatchObject({ channel: 'send_entry', receipt_kind: 'stored' })
		expect(write).toMatchObject({ send: 's1', click: 'c1', outcome: 'write_ok' })
		expect(request).toMatchObject({ channel: 'send_entry', send: 's1', attempt: 'a1', request: 'r1', generation: 7 })
		expect(reply).toMatchObject({ send: request.send, attempt: request.attempt, request: request.request, receipt_kind: 'unknown', outcome: 'unknown', reason: 'document_unbound' })
		expect(trace.find((e) => e.channel === 'mailbox_ack')).not.toHaveProperty('send')
		for (const secret of [sid, digest, '600000001']) expect(text).not.toContain(secret)
		expect(text).toContain('confirmed')
		expect(text).toContain('mailbox_ack')
		// This method, rather than console output, remains the QA export when the bundle drops console.*.
		const hook = (window as unknown as { __beamioQaAckOrder: { sendTrace(): unknown } }).__beamioQaAckOrder
		expect(hook.sendTrace()).toEqual(trace)
		delete process.env.REACT_APP_QA_ACK_ORDER_HOOK
		delete (window as unknown as Record<string, unknown>).__beamioQaAckOrder
	})

	it('failed click and preflight refusal cannot leak a click alias into the following successful write', async () => {
		process.env.REACT_APP_QA_ACK_ORDER_HOOK = 'true'
		jest.resetModules()
		const mod = await import('./qaAckOrder')
		const failedClick = mod.qaTraceClick()
		mod.qaTraceSend({ stage: 'queue_write', sendId: 'send-failed-click', click: failedClick, outcome: 'write_failed' })
		mod.qaTraceSend({ stage: 'preflight', sendId: 'send-failed-click', outcome: 'access_refused' })
		const successfulClick = mod.qaTraceClick()
		mod.qaTraceSend({ stage: 'queue_write', sendId: 'send-success-click', click: successfulClick, outcome: 'write_ok' })
		const trace = mod.qaSendTraceList()
		const failedWrite = trace.find((e) => e.stage === 'queue_write' && e.outcome === 'write_failed')!
		const successfulWrite = trace.find((e) => e.stage === 'queue_write' && e.outcome === 'write_ok')!
		expect(failedWrite).toMatchObject({ send: 's1', click: 'c1' })
		expect(successfulWrite).toMatchObject({ send: 's2', click: 'c2' })
		expect(trace.find((e) => e.stage === 'preflight')).toMatchObject({ send: 's1', outcome: 'access_refused' })
		delete process.env.REACT_APP_QA_ACK_ORDER_HOOK
		delete (window as unknown as Record<string, unknown>).__beamioQaAckOrder
	})

	it('concurrent sends and retries keep immutable request→send→attempt mappings when replies arrive out of order', async () => {
		process.env.REACT_APP_QA_ACK_ORDER_HOOK = 'true'
		jest.resetModules()
		const mod = await import('./qaAckOrder')
		const digestA = '0xaaaa'
		const digestB = '0xbbbb'
		const a1 = mod.qaStartSendAttempt('send-a')!
		mod.qaTraceBridgeRequest({ sendId: 'send-a', requestId: 600000011, digest: digestA, generation: 4, attemptToken: a1 })
		const b1 = mod.qaStartSendAttempt('send-b')!
		mod.qaTraceBridgeRequest({ sendId: 'send-b', requestId: 600000012, digest: digestB, generation: 4, attemptToken: b1 })
		const a2 = mod.qaStartSendAttempt('send-a')! // retry A before the first A answer
		mod.qaTraceBridgeRequest({ sendId: 'send-a', requestId: 600000013, digest: digestA, generation: 4, attemptToken: a2 })
		mod.qaTraceBridgeResult(600000012, { sendId: 'send-b', armorDigest: digestB, sent: true, entryAnswer: { kind: 'bound', stored: true, h: digestB } }, true)
		mod.qaTraceBridgeResult(600000013, { sendId: 'send-a', armorDigest: digestA, sent: true, entryAnswer: { kind: 'bound', duplicate: true, h: digestA } }, true)
		mod.qaTraceBridgeResult(600000011, { sendId: 'send-a', armorDigest: digestA, sent: true, entryAnswer: { kind: 'bound', stored: true, h: digestA } }, true)
		const trace = mod.qaSendTraceList()
		const requests = trace.filter((e) => e.stage === 'bridge_request')
		const answers = trace.filter((e) => e.stage === 'bridge_answer')
		expect(requests.map((e) => e.attempt)).toEqual(['a1', 'a2', 'a3'])
		expect(answers.map((e) => [e.send, e.attempt, e.request, e.receipt_kind, e.reason])).toEqual([
			['s2', 'a2', 'r2', 'unknown', 'document_unbound'],
			['s1', 'a3', 'r3', 'unknown', 'document_unbound'],
			['s1', 'a1', 'r1', 'unknown', 'document_unbound'],
		])
		// A reply with an unregistered reqId cannot be assigned to the current send or attempt.
		const before = trace.length
		mod.qaTraceBridgeResult(600000099, { sendId: 'send-a', armorDigest: digestA, sent: true, entryAnswer: { kind: 'bound', stored: true, h: digestA } }, true)
		expect(mod.qaSendTraceList()).toHaveLength(before)
		delete process.env.REACT_APP_QA_ACK_ORDER_HOOK
		delete (window as unknown as Record<string, unknown>).__beamioQaAckOrder
	})

	it('missing, cleared, unreadable and mismatched queue reads remain UNKNOWN, never durable confirmation', async () => {
		process.env.REACT_APP_QA_ACK_ORDER_HOOK = 'true'
		jest.resetModules()
		const mod = await import('./qaAckOrder')
		expect(mod.qaQueueReadbackOutcome('item', true)).toEqual({ outcome: 'confirmed' })
		expect(mod.qaQueueReadbackOutcome('item', false)).toEqual({ outcome: 'unknown', reason: 'id_mismatch' })
		for (const kind of ['absent', 'unreadable', 'read_error'] as const) expect(mod.qaQueueReadbackOutcome(kind)).toEqual({ outcome: 'unknown', reason: kind })
		delete process.env.REACT_APP_QA_ACK_ORDER_HOOK
		delete (window as unknown as Record<string, unknown>).__beamioQaAckOrder
	})

	it('receipt mapper separates empty 2xx, stored, duplicate, mismatch, rejection and no response without returning input bodies', async () => {
		process.env.REACT_APP_QA_ACK_ORDER_HOOK = 'true'
		jest.resetModules()
		const mod = await import('./qaAckOrder')
		const digest = '0xabcdef'
		expect(mod.qaBrowserReceiptKind(200, '', digest)).toBe('empty_2xx')
		expect(mod.qaBrowserReceiptKind(200, JSON.stringify({ ok: true, stored: true, h: digest }), digest)).toBe('stored')
		expect(mod.qaBrowserReceiptKind(200, JSON.stringify({ ok: true, duplicate: true, h: digest }), digest)).toBe('duplicate')
		expect(mod.qaBrowserReceiptKind(200, JSON.stringify({ ok: true, stored: true, h: '0xwrong' }), digest)).toBe('wrong_digest')
		expect(mod.qaBrowserReceiptKind(200, '{"ok":false}', digest)).toBe('rejected')
		expect(mod.qaBrowserReceiptKind(200, '{bad-json', digest)).toBe('unknown')
		expect(mod.qaBrowserReceiptKind(200, '{"ok":true}', digest)).toBe('unknown')
		expect(mod.qaBrowserReceiptKind(200, '{"ok":true,"stored":true}', digest)).toBe('unknown')
		expect(mod.qaBrowserReceiptKind(503, 'sensitive response body', digest)).toBe('rejected')
		expect(mod.qaBrowserReceiptKind(200, null, digest)).toBe('unreadable')
		expect(mod.qaNativeReceiptKind({ sendId: 's', sent: true, entryAnswer: { kind: 'timeout' } }, 's', digest)).toBe('no_response')
		expect(mod.qaNativeReceiptKind({ sendId: 's', sent: true, entryAnswer: { kind: 'unreadable' } }, 's', digest)).toBe('unreadable')
		expect(mod.qaNativeReceiptKind({ sendId: 's', sent: false, entryAnswer: { kind: 'rejected' } }, 's', digest)).toBe('rejected')
		expect(mod.qaNativeReceiptKind({ sendId: 's', armorDigest: digest, sent: false, entryAnswer: { kind: 'bound', stored: true, h: digest } }, 's', digest)).toBe('unknown')
		expect(mod.qaNativeReceiptKind({ sendId: 's', sent: true }, 's', digest)).toBe('unknown')
		expect(mod.qaNativeReceiptKind({ sendId: 's', armorDigest: digest.toUpperCase(), sent: true, entryAnswer: { kind: 'bound', stored: true, h: digest.toUpperCase() } }, 's', digest)).toBe('stored')
		delete process.env.REACT_APP_QA_ACK_ORDER_HOOK
		delete (window as unknown as Record<string, unknown>).__beamioQaAckOrder
	})

	it('browser JS selector, SDK factory and Worker callsites remain separate; same-send retries and late entry replies keep their immutable attempt', async () => {
		process.env.REACT_APP_QA_ACK_ORDER_HOOK = 'true'
		jest.resetModules()
		const mod = await import('./qaAckOrder')
		const consoleInfo = jest.spyOn(console, 'info').mockImplementation(() => undefined)
		const ios = window as unknown as { CashTreesIOS?: { debugLog?: jest.Mock } }
		const priorIos = ios.CashTreesIOS
		const nativeSink = jest.fn()
		ios.CashTreesIOS = { debugLog: nativeSink }
		const sendId = 'SENSITIVE-SEND-ID-987654321'
		const digest = '0xabcdef0123456789SENSITIVE-DIGEST'
		const body = 'SENSITIVE-ARMOR-AND-RESPONSE'
		try {
			mod.qaTraceBrowserMode('listener_selector', 'browser_js')
			mod.qaTraceBrowserMode('listener_sdk_factory', 'browser_js')
			mod.qaTraceBrowserMode('listener_worker_created', 'browser_js')
			mod.qaTraceBrowserMode('listener_status_listening', 'browser_js')
			const firstToken = mod.qaStartSendAttempt(sendId)!
			mod.qaTraceBrowserSendCallsite(sendId, firstToken)
			const first = mod.qaStartBrowserEntryRequest(sendId, firstToken)!
			mod.qaEndSendAttempt(firstToken)
			const secondToken = mod.qaStartSendAttempt(sendId)!
			mod.qaTraceBrowserSendCallsite(sendId, secondToken)
			const second = mod.qaStartBrowserEntryRequest(sendId, secondToken)!
			mod.qaFinishBrowserEntryRequest(first, 'stored')
			mod.qaFinishBrowserEntryRequest(second, 'duplicate')
			const missing = mod.qaStartBrowserEntryRequest(sendId, undefined)!
			mod.qaFinishBrowserEntryRequest(missing, 'stored')
			const events = mod.qaSendTraceList()
			const results = events.filter((e) => e.stage === 'entry_post_result')
			expect(results.map((e) => [e.attempt, e.request, e.receipt_kind, e.reason])).toEqual([
				['a1', 'r1', 'unknown', 'attempt_ended'],
				['a2', 'r2', 'duplicate', undefined],
				[undefined, 'r3', 'unknown', 'attempt_missing'],
			])
			expect(events.filter((e) => e.stage === 'listener_selector')[0]).toMatchObject({ mode: 'browser_js' })
			expect(events.filter((e) => e.stage === 'listener_worker_created')[0]).toMatchObject({ mode: 'browser_js' })
			const exported = JSON.stringify(events)
			for (const secret of [sendId, digest, body]) expect(exported).not.toContain(secret)
			expect(nativeSink).not.toHaveBeenCalled()
			expect(consoleInfo).toHaveBeenCalled()
		} finally {
			if (priorIos === undefined) delete ios.CashTreesIOS
			else ios.CashTreesIOS = priorIos
			consoleInfo.mockRestore()
			delete process.env.REACT_APP_QA_ACK_ORDER_HOOK
			delete (window as unknown as Record<string, unknown>).__beamioQaAckOrder
		}
	})

	it('a selector mismatch is marked blocked and an unknown listener is not upgraded to a browser JS mode', async () => {
		process.env.REACT_APP_QA_ACK_ORDER_HOOK = 'true'
		jest.resetModules()
		const mod = await import('./qaAckOrder')
		const blockedToken = mod.qaStartSendAttempt('send-blocked')!
		mod.qaTraceBrowserMode('listener_selector', 'out_of_scope')
		mod.qaTraceBrowserSendCallsite('send-blocked', blockedToken)
		const blocked = mod.qaStartBrowserEntryRequest('send-blocked', blockedToken)!
		expect(blocked.mode).toBe('blocked')
		expect(blocked.reason).toBe('selector_mismatch')
		expect(mod.qaStartSendAttempt('native-out-of-scope')).toBeUndefined()
		mod.qaTraceBrowserMode('listener_selector', 'browser_js')
		const unknownToken = mod.qaStartSendAttempt('send-unknown')!
		mod.qaTraceBrowserSendCallsite('send-unknown', unknownToken)
		const unknown = mod.qaStartBrowserEntryRequest('send-unknown', unknownToken)!
		expect(unknown.mode).toBe('unknown')
		expect(unknown.reason).toBe('listener_not_confirmed')
		const oldDocument = { ...unknown, doc: 'old-document' }
		mod.qaFinishBrowserEntryRequest(oldDocument, 'stored')
		const last = mod.qaSendTraceList().slice(-1)[0]
		expect(last).toMatchObject({ mode: 'unknown', receipt_kind: 'unknown', reason: 'document_mismatch' })
		expect(last).not.toHaveProperty('attempt')
		delete process.env.REACT_APP_QA_ACK_ORDER_HOOK
		delete (window as unknown as Record<string, unknown>).__beamioQaAckOrder
	})

	it('browser-only trace has a separate exporter and stale listener generations terminate UNKNOWN once', async () => {
		delete process.env.REACT_APP_QA_ACK_ORDER_HOOK
		process.env.REACT_APP_QA_BROWSER_SEND_TRACE = 'true'
		jest.resetModules()
		const interval = jest.spyOn(window, 'setInterval')
		const info = jest.spyOn(console, 'info').mockImplementation(() => { throw new Error('console unavailable') })
		const w = window as unknown as { __beamioQaAckOrder?: unknown; __beamioQaBrowserSendTrace?: { sendTrace(): unknown }; CashTreesIOS?: { debugLog?: jest.Mock } }
		const nativeSink = jest.fn()
		w.CashTreesIOS = { debugLog: nativeSink }
		const mod = await import('./qaAckOrder')
		const sendId = 'SENSITIVE-BROWSER-TRACE-SEND-ID'
		const digest = '0xSENSITIVE-DIGEST-TAIL-11223344'
		try {
			expect(mod.QA_ACK_ORDER_HOOK).toBe(false)
			expect(w.__beamioQaAckOrder).toBeUndefined()
			expect(w.__beamioQaBrowserSendTrace).toBeDefined()
			expect(interval).not.toHaveBeenCalled()
			const generation = mod.qaTraceBrowserMode('listener_selector', 'browser_js')!
			mod.qaTraceBrowserMode('listener_sdk_factory', 'browser_js', undefined, generation)
			mod.qaTraceBrowserMode('listener_worker_created', 'browser_js', undefined, generation)
			mod.qaTraceBrowserMode('listener_status_listening', 'browser_js', undefined, generation)
			const token = mod.qaStartSendAttempt(sendId)!
			mod.qaTraceBrowserSendCallsite(sendId, token)
			const request = mod.qaStartBrowserEntryRequest(sendId, token)!
			mod.qaInvalidateBrowserListener(generation)
			expect(() => mod.qaFinishBrowserEntryRequest(request, 'stored')).not.toThrow()
			mod.qaFinishBrowserEntryRequest(request, 'duplicate')
			mod.qaTraceBrowserMailboxAck()
			const events = w.__beamioQaBrowserSendTrace!.sendTrace() as Array<Record<string, unknown>>
			const terminals = events.filter((e) => e.stage === 'entry_post_result')
			expect(terminals).toHaveLength(1)
			expect(terminals[0]).toMatchObject({ receipt_kind: 'unknown', outcome: 'unknown', reason: 'listener_generation_changed' })
			const serialized = JSON.stringify(events)
			expect(serialized).not.toContain(sendId)
			expect(serialized).not.toContain(digest)
			expect(serialized).not.toContain('11223344')
			expect(nativeSink).not.toHaveBeenCalled()
		} finally {
			interval.mockRestore()
			info.mockRestore()
			delete process.env.REACT_APP_QA_BROWSER_SEND_TRACE
			delete w.__beamioQaBrowserSendTrace
			delete w.CashTreesIOS
		}
	})

		it('send completion stays bound to the first callsite generation; same-doc late aliases survive, newer attempts remain independent', async () => {
			delete process.env.REACT_APP_QA_ACK_ORDER_HOOK
			process.env.REACT_APP_QA_BROWSER_SEND_TRACE = 'true'
			jest.resetModules()
			const info = jest.spyOn(console, 'info').mockImplementation(() => undefined)
			const mod = await import('./qaAckOrder')
			const sendId = 'PRIVATE-PWA-SEND-ID-DO-NOT-EXPORT'
			const ready = () => {
				const generation = mod.qaTraceBrowserMode('listener_selector', 'browser_js')!
				mod.qaTraceBrowserMode('listener_sdk_factory', 'browser_js', undefined, generation)
				mod.qaTraceBrowserMode('listener_worker_created', 'browser_js', undefined, generation)
				mod.qaTraceBrowserMode('listener_status_listening', 'browser_js', undefined, generation)
				return generation
			}
			try {
				const genA = ready()
				const attemptA = mod.qaStartSendAttempt(sendId)!
				mod.qaTraceBrowserSendCallsite(sendId, attemptA)
				const requestA = mod.qaStartBrowserEntryRequest(sendId, attemptA)!

				const genB = ready()
				expect(genB).toBeGreaterThan(genA)
				const attemptB = mod.qaStartSendAttempt(sendId)!
				mod.qaTraceBrowserSendCallsite(sendId, attemptB)
				const requestB = mod.qaStartBrowserEntryRequest(sendId, attemptB)!
				mod.qaFinishBrowserEntryRequest(requestB, 'stored')
				mod.qaTraceBrowserSendComplete(sendId, attemptB, 'accepted')
				mod.qaFinishBrowserEntryRequest(requestA, 'stored')
				mod.qaTraceBrowserSendComplete(sendId, attemptA, 'accepted')
				mod.qaFinishBrowserEntryRequest(requestA, 'duplicate')

				const events = mod.qaBrowserSendTraceList()
				const requestResults = events.filter((e) => e.stage === 'entry_post_result')
				const oldResult = requestResults.find((e) => e.request === requestA.request)
				expect(requestResults).toHaveLength(2)
				expect(oldResult).toMatchObject({ doc: requestA.doc, send: requestA.send, attempt: requestA.attempt, request: requestA.request, post: requestA.post, mode: 'unknown', receipt_kind: 'unknown', outcome: 'unknown', reason: 'listener_generation_changed' })
				expect(requestResults.find((e) => e.request === requestB.request)).toMatchObject({ mode: 'browser_js', receipt_kind: 'stored', send: requestB.send, attempt: requestB.attempt })
				const completions = events.filter((e) => e.stage === 'send_complete')
				expect(completions).toHaveLength(2)
				expect(completions.find((e) => e.attempt === requestA.attempt)).toMatchObject({ mode: 'unknown', outcome: 'unknown', reason: 'listener_generation_changed' })
				expect(completions.find((e) => e.attempt === requestB.attempt)).toMatchObject({ mode: 'browser_js', outcome: 'accepted' })
				expect(JSON.stringify(events)).not.toContain(sendId)

				const attemptC = mod.qaStartSendAttempt(sendId)!
				mod.qaTraceBrowserSendCallsite(sendId, attemptC)
				const genC = ready()
				expect(genC).toBeGreaterThan(genB)
				const requestC = mod.qaStartBrowserEntryRequest(sendId, attemptC)!
				mod.qaFinishBrowserEntryRequest(requestC, 'stored')
				mod.qaTraceBrowserSendComplete(sendId, attemptC, 'accepted')
				const afterCallsiteSwitch = mod.qaBrowserSendTraceList()
				const resultC = afterCallsiteSwitch.find((e) => e.stage === 'entry_post_result' && e.request === requestC.request)
				expect(resultC).toMatchObject({ send: requestC.send, attempt: requestC.attempt, request: requestC.request, post: requestC.post, mode: 'unknown', receipt_kind: 'unknown', outcome: 'unknown', reason: 'listener_generation_changed' })
				expect(afterCallsiteSwitch.find((e) => e.stage === 'send_complete' && e.attempt === requestC.attempt)).toMatchObject({ mode: 'unknown', outcome: 'unknown', reason: 'listener_generation_changed' })

				const attemptNoPost = mod.qaStartSendAttempt(sendId)!
				mod.qaTraceBrowserSendCallsite(sendId, attemptNoPost)
				const noPostCallsite = mod.qaBrowserSendTraceList().filter((e) => e.stage === 'send_callsite').slice(-1)[0]
				mod.qaTraceBrowserSendComplete(sendId, attemptNoPost, 'accepted')
				const noPostComplete = mod.qaBrowserSendTraceList().find((e) => e.stage === 'send_complete' && e.attempt === noPostCallsite.attempt)
				expect(noPostComplete).toMatchObject({ mode: 'browser_js', outcome: 'unknown', reason: 'entry_post_missing' })
			} finally {
				info.mockRestore()
				delete process.env.REACT_APP_QA_BROWSER_SEND_TRACE
				delete (window as unknown as Record<string, unknown>).__beamioQaBrowserSendTrace
			}
		})

	it('browser diagnostic sink failure is swallowed and cannot skip a real queue attempt', async () => {
		process.env.REACT_APP_QA_BROWSER_SEND_TRACE = 'true'
		delete process.env.REACT_APP_QA_ACK_ORDER_HOOK
		jest.resetModules()
		const mod = await import('./qaAckOrder')
		const info = jest.spyOn(console, 'info').mockImplementation(() => { throw new Error('sink failure') })
		let posts = 0
		const attemptToken = mod.qaStartSendAttempt('sink-test')!
		try {
			expect(() => mod.qaTraceBrowserSendCallsite('sink-test', attemptToken)).not.toThrow()
			const request = mod.qaStartBrowserEntryRequest('sink-test', attemptToken)
			expect(() => mod.qaFinishBrowserEntryRequest(request, 'stored')).not.toThrow()
			posts += 1 // the fake business call follows the non-throwing instrumentation
			expect(posts).toBe(1)
		} finally {
			info.mockRestore()
			delete process.env.REACT_APP_QA_BROWSER_SEND_TRACE
			delete (window as unknown as Record<string, unknown>).__beamioQaBrowserSendTrace
		}
	})
	it('with the switch off no event is recorded and the list is empty; the call sites are all behind the compile-time constant', async () => {
		jest.resetModules()
		delete process.env.REACT_APP_QA_ACK_ORDER_HOOK
		delete process.env.REACT_APP_QA_BROWSER_SEND_TRACE
		const mod = await import('./qaAckOrder')
		mod.qaEvent('click')
		mod.qaTraceBrowserMode('listener_selector', 'browser_js')
		expect(mod.qaStartSendAttempt('send-off')).toBeUndefined()
		expect(mod.qaStartBrowserEntryRequest('send-off')).toBeUndefined()
		expect(mod.qaEventList()).toEqual([])
		expect(mod.qaSendTraceList()).toEqual([])
		const chat = fs.readFileSync(path.join(__dirname, '../pages/chat/chat.tsx'), 'utf8')
		for (const name of ["qaEvent('click')", "qaEvent('queue_doc_landed'", "qaEvent('accepted'", "qaEvent('attempt_start'", "qaEvent(ok ? 'post_answer'", "qaEvent('native_chat_ready')", "qaEvent('kick'"]) {
			const at = chat.indexOf(name)
			expect(at).toBeGreaterThan(0)
			expect(chat.slice(Math.max(0, at - 120), at)).toMatch(/process\.env\.REACT_APP_QA_ACK_ORDER_HOOK === 'true'/)
		}
		const enqueueStart = chat.indexOf('enqueue: async (rec, traceContext) =>')
		const noTraceReturn = chat.indexOf('if (!traceOn) return result', enqueueStart)
		const independentRead = chat.indexOf('queueStore.inspect(rec.sendId)', enqueueStart)
		expect(enqueueStart).toBeGreaterThan(0)
		expect(noTraceReturn).toBeGreaterThan(enqueueStart)
		expect(independentRead).toBeGreaterThan(noTraceReturn)
		const chatService = fs.readFileSync(path.join(__dirname, '../services/chat.ts'), 'utf8')
		expect(chatService).toMatch(/if \(QA_BROWSER_SEND_TRACE \|\| process\.env\.REACT_APP_QA_ACK_ORDER_HOOK === 'true'\)/)
	})
})

