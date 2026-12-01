import { webcrypto } from 'crypto'
import { TextEncoder as NodeTextEncoder } from 'util'

const loadTrace = () => require('./qaFutureSampleTrace') as typeof import('./qaFutureSampleTrace')
const KEY_A = 'a'.repeat(64)
const KEY_B = 'b'.repeat(64)
const SEND_ID = 'qa-only-send-id-sentinel-42'
type Trace = ReturnType<typeof loadTrace>
type Generation = NonNullable<ReturnType<Trace['qaSampleSelectBrowserListener']>>

async function importFixtureKey(trace: ReturnType<typeof loadTrace>, hex: string): Promise<void> {
	const bytes = new Uint8Array(hex.match(/.{2}/g)!.map((byte) => Number.parseInt(byte, 16)))
	expect(await trace.qaSampleImportCaseKeyBytes(bytes)).toBe('READY')
	expect(bytes.every((value) => value === 0)).toBe(true)
}

function acceptFixtureWorker(trace: Trace, generation: Generation): { client: object; worker: object } {
	const client = {}
	const worker = {}
	trace.qaSampleSdkFactory(generation, true, client)
	trace.qaSampleWorkerCreated(generation, worker)
	trace.qaSampleWorkerReady(generation, worker, client, true)
	return { client, worker }
}

async function waitForBoundAliases(api: { snapshot: () => readonly { stage: string; alias: string }[] }, expected: number): Promise<void> {
	const deadline = Date.now() + 1000
	while (Date.now() < deadline) {
		const events = api.snapshot().filter((event) => event.stage === 'entry_parser' || event.stage === 'send_result')
		if (events.length === expected && events.every((event) => /^[0-9a-f]{64}$/.test(event.alias))) return
		await new Promise((resolve) => setTimeout(resolve, 5))
	}
	throw new Error('timed out waiting for QA HMAC aliases')
}

/** Waits until the alias of the first event of this stage is its real HMAC (not 'unknown'): the same event the caller then asserts on. Never a fixed delay. */
async function waitForEventAlias(api: { snapshot: () => readonly { stage: string; alias: string }[] }, stage: string): Promise<string> {
	const deadline = Date.now() + 2000
	while (Date.now() < deadline) {
		const alias = api.snapshot().find((event) => event.stage === stage)?.alias
		if (alias !== undefined && /^[0-9a-f]{64}$/.test(alias)) return alias
		await new Promise((resolve) => setTimeout(resolve, 2))
	}
	throw new Error(`timed out waiting for the HMAC alias of the ${stage} event`)
}

describe('future-sample browser QA trace', () => {
	const oldFlag = process.env.REACT_APP_QA_FUTURE_SAMPLE_TRACE
	const oldIndexedDB = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB')
	const oldWorker = Object.getOwnPropertyDescriptor(globalThis, 'Worker')
	const oldTextEncoder = Object.getOwnPropertyDescriptor(globalThis, 'TextEncoder')

	beforeEach(() => {
		jest.resetModules()
		Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true })
		Object.defineProperty(globalThis, 'TextEncoder', { value: NodeTextEncoder, configurable: true })
		Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: { open: jest.fn() } })
		Object.defineProperty(globalThis, 'Worker', { configurable: true, value: jest.fn() })
		delete (window as Window & { __beamioQaFutureSampleTrace?: unknown }).__beamioQaFutureSampleTrace
	})
	afterEach(() => {
		if (oldIndexedDB) Object.defineProperty(globalThis, 'indexedDB', oldIndexedDB)
		else delete (globalThis as typeof globalThis & { indexedDB?: unknown }).indexedDB
		if (oldWorker) Object.defineProperty(globalThis, 'Worker', oldWorker)
		else delete (globalThis as typeof globalThis & { Worker?: unknown }).Worker
		if (oldTextEncoder) Object.defineProperty(globalThis, 'TextEncoder', oldTextEncoder)
		else delete (globalThis as typeof globalThis & { TextEncoder?: unknown }).TextEncoder
	})
	afterAll(() => {
		if (oldFlag === undefined) delete process.env.REACT_APP_QA_FUTURE_SAMPLE_TRACE
		else process.env.REACT_APP_QA_FUTURE_SAMPLE_TRACE = oldFlag
	})

	it('compile-time flag off installs no API and performs no storage, network, worker, or console work', () => {
		process.env.REACT_APP_QA_FUTURE_SAMPLE_TRACE = 'false'
		const open = jest.spyOn((globalThis as typeof globalThis & { indexedDB: { open: jest.Mock } }).indexedDB, 'open')
		const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(''))
		const log = jest.spyOn(console, 'info').mockImplementation(() => undefined)
		const trace = loadTrace()
		expect(trace.QA_FUTURE_SAMPLE_TRACE).toBe(false)
		expect(trace.qaSampleSelectBrowserListener()).toBeUndefined()
		expect(trace.qaSampleBeginAttempt(SEND_ID)).toBeUndefined()
		expect(window.__beamioQaFutureSampleTrace).toBeUndefined()
		expect(open).not.toHaveBeenCalled()
		expect(fetchSpy).not.toHaveBeenCalled()
		expect(log).not.toHaveBeenCalled()
		open.mockRestore()
		fetchSpy.mockRestore()
		log.mockRestore()
	})

	it('emits only HMAC aliases and fixed states, with one same-generation worker handshake', async () => {
		process.env.REACT_APP_QA_FUTURE_SAMPLE_TRACE = 'true'
		const open = jest.spyOn((globalThis as typeof globalThis & { indexedDB: { open: jest.Mock } }).indexedDB, 'open')
		const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(''))
		const worker = jest.spyOn(globalThis as typeof globalThis & { Worker: jest.Mock }, 'Worker')
		const trace = loadTrace()
		const api = window.__beamioQaFutureSampleTrace!
		await importFixtureKey(trace, KEY_A)
		const generation = trace.qaSampleSelectBrowserListener()!
		const accepted = acceptFixtureWorker(trace, generation)
		trace.qaSampleListenerListening(generation, accepted.worker, accepted.client, true)
		const attempt = trace.qaSampleBeginAttempt(SEND_ID)!
		const request = trace.qaSampleEntryPostStart(attempt)!
		trace.qaSampleEntryPostFinish(request, 'bound_duplicate')
		trace.qaSampleFinishAttempt(attempt)
		trace.qaSampleEntryPostFinish(request, 'rejected') // exactly one parser terminal
		trace.qaSampleReceiverSdkEvent(generation, true)
		await waitForBoundAliases(api, 2)

		const events = api.snapshot()
		const parser = events.find((e) => e.stage === 'entry_parser')!
		const summary = events.find((e) => e.stage === 'send_result')!
		const receive = events.find((e) => e.stage === 'receiver_sdk_event')!
		expect(parser.status).toBe('bound_duplicate')
		expect(summary.status).toBe('bound_duplicate')
		expect(parser.alias).toMatch(/^[0-9a-f]{64}$/)
		expect(summary.alias).toBe(parser.alias)
		expect(receive.status).toBe('unattributed_line')
		expect(receive.alias).toBe('unknown')
		expect(events.find((e) => e.stage === 'worker_ready')?.status).toBe('ready_same_generation')
		expect(events.find((e) => e.stage === 'ipfs_fixed')?.status).toBe('unknown')
		expect(events.filter((e) => e.stage === 'entry_parser')).toHaveLength(1)
		expect(events.some((e) => e.stage === 'receiver_commit' || e.stage === 'receiver_row')).toBe(false)
		expect(JSON.stringify(events)).not.toContain(SEND_ID)
		expect(JSON.stringify(events)).not.toContain(KEY_A)
		expect(events.every((e) => Object.keys(e).every((k) => ['alias', 'stage', 'status', 'generation', 'attempt', 'request', 'initAttempt', 'retryOf', 'causeStage'].includes(k)))).toBe(true)
		expect(open).not.toHaveBeenCalled()
		expect(fetchSpy).not.toHaveBeenCalled()
		expect(worker).not.toHaveBeenCalled()
		open.mockRestore()
		fetchSpy.mockRestore()
		worker.mockRestore()
	})

	it('keeps old POST and attempt summary UNKNOWN after generation replacement; a new same-ID attempt is independent', async () => {
		process.env.REACT_APP_QA_FUTURE_SAMPLE_TRACE = 'true'
		const trace = loadTrace()
		const api = window.__beamioQaFutureSampleTrace!
		await importFixtureKey(trace, KEY_A)
		const oldGeneration = trace.qaSampleSelectBrowserListener()!
		acceptFixtureWorker(trace, oldGeneration)
		const oldAttempt = trace.qaSampleBeginAttempt(SEND_ID)!
		const oldRequest = trace.qaSampleEntryPostStart(oldAttempt)!

		const newGeneration = trace.qaSampleSelectBrowserListener()!
		acceptFixtureWorker(trace, newGeneration)
		trace.qaSampleEntryPostFinish(oldRequest, 'bound_stored')
		trace.qaSampleFinishAttempt(oldAttempt)

		const newAttempt = trace.qaSampleBeginAttempt(SEND_ID)!
		const newRequest = trace.qaSampleEntryPostStart(newAttempt)!
		trace.qaSampleEntryPostFinish(newRequest, 'bound_stored')
		trace.qaSampleFinishAttempt(newAttempt)
		await new Promise((resolve) => setTimeout(resolve, 0))

		const events = api.snapshot()
		expect(events.filter((e) => e.stage === 'entry_parser').map((e) => e.status)).toEqual(['unknown', 'bound_stored'])
		expect(events.filter((e) => e.stage === 'send_result').map((e) => e.status)).toEqual(['unknown', 'bound_stored'])
		expect(newGeneration.ordinal).toBeGreaterThan(oldGeneration.ordinal)
		expect(Number(newAttempt)).toBeGreaterThan(Number(oldAttempt))
	})

	it('finalizes zero-POST and failed paths as UNKNOWN and removes attempts despite ring rollover', async () => {
		process.env.REACT_APP_QA_FUTURE_SAMPLE_TRACE = 'true'
		const trace = loadTrace()
		const api = window.__beamioQaFutureSampleTrace!
		await importFixtureKey(trace, KEY_A)
		const generation = trace.qaSampleSelectBrowserListener()!
		const accepted = acceptFixtureWorker(trace, generation)

		const zeroPostAttempt = trace.qaSampleBeginAttempt(SEND_ID)!
		for (let i = 0; i < 280; i += 1) trace.qaSampleListenerListening(generation, accepted.worker, accepted.client, true)
		trace.qaSampleFinishAttempt(zeroPostAttempt)
		trace.qaSampleFinishAttempt(zeroPostAttempt) // cleanup is idempotent after the ring cap rolled

		const exhaustedAttempt = trace.qaSampleBeginAttempt(SEND_ID)!
		const first = trace.qaSampleEntryPostStart(exhaustedAttempt)!
		trace.qaSampleEntryPostFinish(first, 'http_failure')
		const second = trace.qaSampleEntryPostStart(exhaustedAttempt)!
		trace.qaSampleEntryPostFinish(second, 'no_response')
		trace.qaSampleFinishAttempt(exhaustedAttempt)
		trace.qaSampleFinishAttempt(exhaustedAttempt)

		const walletAttempt = trace.qaSampleBeginAttempt(SEND_ID)!
		const walletRequest = trace.qaSampleEntryPostStart(walletAttempt)!
		trace.qaSampleEntryPostFinish(walletRequest, 'wallet_changed')
		trace.qaSampleFinishAttempt(walletAttempt)
		await new Promise((resolve) => setTimeout(resolve, 0))

		const events = api.snapshot()
		expect(events.filter((event) => event.stage === 'entry_parser').map((event) => event.status)).toEqual(['http_failure', 'no_response', 'wallet_changed'])
		expect(events.filter((event) => event.stage === 'send_result').map((event) => event.status)).toEqual(['unknown', 'unknown', 'unknown'])
		expect(events.filter((event) => event.stage === 'send_result')).toHaveLength(3)
	})

	it('keeps startup origin UNKNOWN and links an automatic retry to its initiating chat attempt', async () => {
		process.env.REACT_APP_QA_FUTURE_SAMPLE_TRACE = 'true'
		const trace = loadTrace()
		const api = window.__beamioQaFutureSampleTrace!
		await importFixtureKey(trace, KEY_A)
		const scope = {}
		const first = trace.qaSampleBeginChatInit('unknown_trigger')!
		trace.qaSampleBindChatInitScope(first, scope)
		trace.qaSampleChatInitStage(first, 'own_record', 'read_error')
		trace.qaSampleChatInitStage(first, 'chat_retry', 'scheduled')
		const retryLink = trace.qaSampleChatInitRetryLink(first)!
		trace.qaSampleFinishChatInit(first, 'retry_scheduled', 'own_record')
		const retry = trace.qaSampleBeginChatInit('auto_retry', retryLink)!
		trace.qaSampleBindChatInitScope(retry, scope)
		trace.qaSampleChatInitStage(retry, 'own_record', 'empty')
		trace.qaSampleFinishChatInit(retry, 'unknown_terminal', 'own_record')

		const events = api.snapshot()
		const attempts = events.filter((event) => event.stage === 'chat_init_attempt')
		const startup = events.filter((event) => event.stage === 'startup_snapshot')
		const terminal = events.filter((event) => event.stage === 'chat_init_terminal')
		expect(attempts.map((event) => event.status)).toEqual(['unknown_trigger', 'auto_retry'])
		expect(attempts[1].retryOf).toBe(first)
		expect(startup.map((event) => event.status)).toEqual(['unknown_trigger', 'unknown_trigger'])
		expect(startup.map((event) => event.initAttempt)).toEqual([first, retry])
		expect(terminal.map((event) => event.status)).toEqual(['retry_scheduled', 'unknown_terminal'])
		expect(terminal.map((event) => event.causeStage)).toEqual(['own_record', 'own_record'])
		expect(JSON.stringify(events)).not.toContain(KEY_A)
	})

	it('supersedes A when a live timer is updated to B and only links the retry to B in the same profile scope', async () => {
		process.env.REACT_APP_QA_FUTURE_SAMPLE_TRACE = 'true'
		const trace = loadTrace()
		const api = window.__beamioQaFutureSampleTrace!
		await importFixtureKey(trace, KEY_A)
		const profileScope = {}
		const first = trace.qaSampleBeginChatInit('unknown_trigger')!
		trace.qaSampleBindChatInitScope(first, profileScope)
		trace.qaSampleChatInitStage(first, 'chat_retry', 'scheduled')
		const firstLink = trace.qaSampleChatInitRetryLink(first)!
		trace.qaSampleFinishChatInit(first, 'retry_scheduled')

		// Same actual timer, but its product args are updated to B before firing.
		trace.qaSampleClearPendingChatInitRetry(firstLink)
		const second = trace.qaSampleBeginChatInit('unknown_trigger')!
		trace.qaSampleBindChatInitScope(second, profileScope)
		trace.qaSampleChatInitStage(second, 'chat_retry', 'timer_already_pending')
		const secondLink = trace.qaSampleChatInitRetryLink(second)!
		trace.qaSampleFinishChatInit(second, 'retry_pending_existing')
		const retry = trace.qaSampleBeginChatInit('auto_retry', secondLink)!
		trace.qaSampleBindChatInitScope(retry, profileScope)

		const events = api.snapshot()
		const terminals = events.filter((event) => event.stage === 'chat_init_terminal')
		const retryAttempt = events.find((event) => event.stage === 'chat_init_attempt' && event.initAttempt === retry)
		expect(terminals.map((event) => event.status)).toEqual(['unknown_terminal', 'retry_pending_existing'])
		expect(events.find((event) => event.stage === 'chat_retry' && event.initAttempt === retry)?.retryOf).toBe(second)
		expect(retryAttempt?.retryOf).toBe(second)
		expect(retryAttempt?.retryOf).not.toBe(first)
	})

	it('does not retain a retry link after its event rolls out of the bounded ring', async () => {
		process.env.REACT_APP_QA_FUTURE_SAMPLE_TRACE = 'true'
		const trace = loadTrace()
		const api = window.__beamioQaFutureSampleTrace!
		await importFixtureKey(trace, KEY_A)
		const first = trace.qaSampleBeginChatInit('unknown_trigger')!
		trace.qaSampleBindChatInitScope(first, {})
		trace.qaSampleChatInitStage(first, 'chat_retry', 'scheduled')
		const link = trace.qaSampleChatInitRetryLink(first)!
		trace.qaSampleFinishChatInit(first, 'retry_scheduled')
		for (let i = 0; i < 140; i += 1) {
			const attempt = trace.qaSampleBeginChatInit('unknown_trigger')!
			trace.qaSampleFinishChatInit(attempt, 'unknown_terminal')
		}
		expect(trace.qaSampleChatInitRetryLinkIsLive(link)).toBe(false)
		const retry = trace.qaSampleBeginChatInit('auto_retry', link)!
		trace.qaSampleBindChatInitScope(retry, {})
		expect(api.snapshot().find((event) => event.stage === 'chat_init_attempt' && event.initAttempt === retry)?.retryOf).toBeUndefined()
		expect(api.snapshot().find((event) => event.stage === 'chat_retry' && event.initAttempt === retry)?.status).toBe('unknown')
	})

	it('keeps retry UNKNOWN when the parent init row is evicted but its schedule row remains', async () => {
		process.env.REACT_APP_QA_FUTURE_SAMPLE_TRACE = 'true'
		const trace = loadTrace()
		const api = window.__beamioQaFutureSampleTrace!
		await importFixtureKey(trace, KEY_A)
		const parent = trace.qaSampleBeginChatInit('unknown_trigger')!
		trace.qaSampleBindChatInitScope(parent, {})
		for (let i = 0; i < 254; i += 1) trace.qaSampleChatInitStage(parent, 'profile_key', 'memory_loaded')
		trace.qaSampleChatInitStage(parent, 'chat_retry', 'scheduled')

		const events = api.snapshot()
		expect(events.some((event) => event.stage === 'chat_init_attempt' && event.initAttempt === parent)).toBe(false)
		expect(events.some((event) => event.stage === 'chat_retry' && event.initAttempt === parent && event.status === 'scheduled')).toBe(true)
		expect(trace.qaSampleChatInitRetryLink(parent)).toBeUndefined()
	})

	it('removes retryOf and downgrades executed when both parent proof rows are evicted', async () => {
		process.env.REACT_APP_QA_FUTURE_SAMPLE_TRACE = 'true'
		const trace = loadTrace()
		const api = window.__beamioQaFutureSampleTrace!
		await importFixtureKey(trace, KEY_A)
		const scope = {}
		const parent = trace.qaSampleBeginChatInit('unknown_trigger')!
		trace.qaSampleBindChatInitScope(parent, scope)
		trace.qaSampleChatInitStage(parent, 'chat_retry', 'scheduled')
		const link = trace.qaSampleChatInitRetryLink(parent)!
		trace.qaSampleFinishChatInit(parent, 'retry_scheduled')
		const child = trace.qaSampleBeginChatInit('auto_retry', link)!
		trace.qaSampleBindChatInitScope(child, scope)

		const filler = trace.qaSampleBeginChatInit('unknown_trigger')!
		for (let i = 0; i < 251; i += 1) trace.qaSampleChatInitStage(filler, 'profile_key', 'memory_loaded')
		const events = api.snapshot().filter((event) => event.initAttempt === child)
		expect(events.find((event) => event.stage === 'chat_init_attempt')?.status).toBe('auto_retry')
		expect(events.find((event) => event.stage === 'chat_init_attempt')).not.toHaveProperty('retryOf')
		expect(events.find((event) => event.stage === 'chat_retry')).toMatchObject({ status: 'unknown' })
		expect(events.find((event) => event.stage === 'chat_retry')).not.toHaveProperty('retryOf')
	})

	it('does not bind a retry when its first child append evicts the parent init proof', async () => {
		process.env.REACT_APP_QA_FUTURE_SAMPLE_TRACE = 'true'
		const trace = loadTrace()
		const api = window.__beamioQaFutureSampleTrace!
		await importFixtureKey(trace, KEY_A)
		const scope = {}
		const parent = trace.qaSampleBeginChatInit('unknown_trigger')!
		trace.qaSampleBindChatInitScope(parent, scope)
		trace.qaSampleChatInitStage(parent, 'chat_retry', 'scheduled')
		const link = trace.qaSampleChatInitRetryLink(parent)!
		trace.qaSampleFinishChatInit(parent, 'retry_scheduled')
		const filler = trace.qaSampleBeginChatInit('unknown_trigger')!
		for (let i = 0; i < 250; i += 1) trace.qaSampleChatInitStage(filler, 'profile_key', 'memory_loaded')
		const child = trace.qaSampleBeginChatInit('auto_retry', link)!
		trace.qaSampleBindChatInitScope(child, scope)

		const events = api.snapshot().filter((event) => event.initAttempt === child)
		expect(events.find((event) => event.stage === 'chat_init_attempt')?.status).toBe('auto_retry')
		expect(events.every((event) => !('retryOf' in event))).toBe(true)
		expect(events.find((event) => event.stage === 'chat_retry')?.status).toBe('unknown')
	})

	it('never promotes historical listener readiness into the chat-init terminal', async () => {
		process.env.REACT_APP_QA_FUTURE_SAMPLE_TRACE = 'true'
		const trace = loadTrace()
		const api = window.__beamioQaFutureSampleTrace!
		await importFixtureKey(trace, KEY_A)
		const attempt = trace.qaSampleBeginChatInit('unknown_trigger')!
		trace.qaSampleChatInitStage(attempt, 'listener_ready', 'worker_ready')
		trace.qaSampleFinishChatInit(attempt, 'listener_started', 'listener_ready')
		expect(api.snapshot().find((event) => event.stage === 'listener_ready')?.status).toBe('worker_ready')
		expect(api.snapshot().find((event) => event.stage === 'chat_init_terminal')?.status).toBe('unknown_terminal')
	})

	it('attributes first-open null results to first-open stage and does not invent an own-record cause', async () => {
		process.env.REACT_APP_QA_FUTURE_SAMPLE_TRACE = 'true'
		const trace = loadTrace()
		await importFixtureKey(trace, KEY_A)
		const attempt = trace.qaSampleBeginChatInit('unknown_trigger')!
		trace.qaSampleChatInitStage(attempt, 'first_open_worker', 'first_open_pending')
		trace.qaSampleChatInitStage(attempt, 'chat_retry', 'scheduled')
		trace.qaSampleFinishChatInit(attempt, 'retry_scheduled')
		const terminal = window.__beamioQaFutureSampleTrace!.snapshot().find((event) => event.stage === 'chat_init_terminal')
		expect(terminal?.status).toBe('retry_scheduled')
		expect(terminal?.causeStage).toBe('first_open_worker')
		expect(terminal?.causeStage).not.toBe('own_record')
	})

	// r4 (2026-11-30): the alias of an event is filled in when its HMAC completes. One macrotask is not that completion: with the HMAC held (a controlled
	// Promise), a read after one macrotask sees 'unknown' (this was the old assertion's race). The test then waits for the SAME event to complete.
	it('with the HMAC held, one macrotask later the alias is still unknown; released, the same event gets its real HMAC alias', async () => {
		process.env.REACT_APP_QA_FUTURE_SAMPLE_TRACE = 'true'
		const trace = loadTrace()
		const api = window.__beamioQaFutureSampleTrace!
		await importFixtureKey(trace, KEY_A)
		const realSign = webcrypto.subtle.sign.bind(webcrypto.subtle)
		let release: () => void = () => undefined
		const gate = new Promise<void>((resolve) => {
			release = resolve
		})
		const sign = jest.spyOn(webcrypto.subtle, 'sign').mockImplementation(((...args: Parameters<typeof realSign>) => gate.then(() => realSign(...args))) as never)
		try {
			const generation = trace.qaSampleSelectBrowserListener()!
			acceptFixtureWorker(trace, generation)
			trace.qaSampleBeginAttempt(SEND_ID)!
			await new Promise((resolve) => setTimeout(resolve, 0))
			expect(api.snapshot().find((event) => event.stage === 'send_callsite')?.alias).toBe('unknown')
			release()
			expect(await waitForEventAlias(api, 'send_callsite')).toMatch(/^[0-9a-f]{64}$/)
		} finally {
			release()
			sign.mockRestore()
		}
	})

	it('clear and key replacement invalidate old contexts without reusing generations or ordinals', async () => {
		process.env.REACT_APP_QA_FUTURE_SAMPLE_TRACE = 'true'
		const trace = loadTrace()
		const api = window.__beamioQaFutureSampleTrace!
		await importFixtureKey(trace, KEY_A)
		const oldGeneration = trace.qaSampleSelectBrowserListener()!
		acceptFixtureWorker(trace, oldGeneration)
		const oldAttempt = trace.qaSampleBeginAttempt(SEND_ID)!
		const oldRequest = trace.qaSampleEntryPostStart(oldAttempt)!
		// the old HMAC has resolved: waited for on the very event asserted below (real WebCrypto), not for one macrotask
		const oldAlias = await waitForEventAlias(api, 'send_callsite')
		expect(oldAlias).toMatch(/^[0-9a-f]{64}$/)
		api.clear()
		expect(api.snapshot()).toEqual([])
		await importFixtureKey(trace, KEY_B)
		const newGeneration = trace.qaSampleSelectBrowserListener()!
		acceptFixtureWorker(trace, newGeneration)
		const newAttempt = trace.qaSampleBeginAttempt(SEND_ID)!
		const newRequest = trace.qaSampleEntryPostStart(newAttempt)!
		trace.qaSampleEntryPostFinish(oldRequest, 'bound_stored')
		trace.qaSampleFinishAttempt(oldAttempt)
		trace.qaSampleEntryPostFinish(newRequest, 'bound_stored')
		trace.qaSampleFinishAttempt(newAttempt)
		await new Promise((resolve) => setTimeout(resolve, 0))
		const events = api.snapshot()
		expect(events.every((event) => event.generation !== oldGeneration.ordinal)).toBe(true)
		expect(events.every((event) => event.attempt !== Number(oldAttempt))).toBe(true)
		expect(newGeneration.ordinal).toBeGreaterThan(oldGeneration.ordinal)
		expect(Number(newAttempt)).toBeGreaterThan(Number(oldAttempt))
		expect(events.filter((event) => event.stage === 'send_result').map((event) => event.status)).toEqual(['bound_stored'])
		expect(events.some((event) => event.alias === oldAlias)).toBe(false)
	})

	it('requires exactly one constructed Worker for a ready claim and a stale stop cannot stop a new generation', async () => {
		process.env.REACT_APP_QA_FUTURE_SAMPLE_TRACE = 'true'
		const trace = loadTrace()
		const api = window.__beamioQaFutureSampleTrace!
		await importFixtureKey(trace, KEY_A)
		const zero = trace.qaSampleSelectBrowserListener()!
		const zeroClient = {}
		trace.qaSampleSdkFactory(zero, true, zeroClient)
		trace.qaSampleWorkerReady(zero, undefined, zeroClient, true)
		expect(trace.qaSampleBeginAttempt(SEND_ID)).toBeUndefined()
		const multiple = trace.qaSampleSelectBrowserListener()!
		const multipleClient = {}
		const multipleWorker = {}
		trace.qaSampleSdkFactory(multiple, true, multipleClient)
		trace.qaSampleWorkerCreated(multiple, multipleWorker)
		trace.qaSampleWorkerCreated(multiple, {})
		trace.qaSampleWorkerReady(multiple, multipleWorker, multipleClient, true)
		expect(trace.qaSampleBeginAttempt(SEND_ID)).toBeUndefined()
		const current = trace.qaSampleSelectBrowserListener()!
		const accepted = acceptFixtureWorker(trace, current)
		trace.qaSampleWorkerReady(multiple, multipleWorker, multipleClient, true)
		trace.qaSampleStopListener(multiple)
		const attempt = trace.qaSampleBeginAttempt(SEND_ID)
		expect(attempt).toBeDefined()
		expect(api.snapshot().filter((event) => event.stage === 'worker_ready').map((event) => event.status)).toEqual(['unknown', 'unknown', 'ready_same_generation', 'stale_generation'])
	})

	it('does not accept listening status from a mismatched instance or an aborted root', async () => {
		process.env.REACT_APP_QA_FUTURE_SAMPLE_TRACE = 'true'
		const trace = loadTrace()
		const api = window.__beamioQaFutureSampleTrace!
		await importFixtureKey(trace, KEY_A)
		const generation = trace.qaSampleSelectBrowserListener()!
		const accepted = acceptFixtureWorker(trace, generation)
		expect(trace.qaSampleListenerListening(generation, {}, accepted.client, true)).toBe(false)
		expect(trace.qaSampleListenerListening(generation, accepted.worker, {}, true)).toBe(false)
		expect(trace.qaSampleListenerListening(generation, accepted.worker, accepted.client, false)).toBe(false)
		expect(trace.qaSampleListenerListening(generation, accepted.worker, accepted.client, true)).toBe(true)
		expect(api.snapshot().filter((event) => event.stage === 'listener_listening').map((event) => event.status)).toEqual(['unknown', 'unknown', 'unknown', 'listening'])
	})

	it('a second Worker constructed after ready revokes the generation and invalidates its pending send', async () => {
		process.env.REACT_APP_QA_FUTURE_SAMPLE_TRACE = 'true'
		const trace = loadTrace()
		const api = window.__beamioQaFutureSampleTrace!
		await importFixtureKey(trace, KEY_A)
		const generation = trace.qaSampleSelectBrowserListener()!
		const accepted = acceptFixtureWorker(trace, generation)
		const attempt = trace.qaSampleBeginAttempt(SEND_ID)!
		const request = trace.qaSampleEntryPostStart(attempt)!
		trace.qaSampleWorkerCreated(generation, {}) // duplicate same-generation factory use after init
		expect(trace.qaSampleBeginAttempt('later-send-id')).toBeUndefined()
		trace.qaSampleEntryPostFinish(request, 'bound_stored')
		trace.qaSampleFinishAttempt(attempt)
		trace.qaSampleWorkerReady(generation, accepted.worker, accepted.client, true) // a second ready callback cannot rehabilitate a non-unique generation
		await new Promise((resolve) => setTimeout(resolve, 0))
		const events = api.snapshot()
		expect(events.filter((event) => event.stage === 'worker_ready').map((event) => event.status)).toEqual(['ready_same_generation', 'unknown'])
		expect(events.find((event) => event.stage === 'entry_parser')?.status).toBe('unknown')
		expect(events.find((event) => event.stage === 'send_result')?.status).toBe('unknown')
	})

	it('does not let a pending old HMAC alias enter the replacement case', async () => {
		process.env.REACT_APP_QA_FUTURE_SAMPLE_TRACE = 'true'
		const trace = loadTrace()
		const api = window.__beamioQaFutureSampleTrace!
		await importFixtureKey(trace, KEY_A)
		const realSign = crypto.subtle.sign.bind(crypto.subtle)
		let finishDelayedSign: (() => void) | undefined
		let delayFirstSign = true
		let delayedArgs: [AlgorithmIdentifier, CryptoKey, BufferSource] | undefined
		const calls = crypto.subtle as unknown as { sign: (...args: unknown[]) => Promise<ArrayBuffer> }
		const originalSign = calls.sign.bind(crypto.subtle)
		calls.sign = ((algorithm: unknown, key: unknown, data: unknown) => {
			if (!delayFirstSign) return realSign(algorithm as AlgorithmIdentifier, key as CryptoKey, data as BufferSource)
			delayFirstSign = false
			delayedArgs = [algorithm as AlgorithmIdentifier, key as CryptoKey, data as BufferSource]
			return new Promise<ArrayBuffer>((resolve, reject) => {
				finishDelayedSign = () => { void realSign(...delayedArgs!).then(resolve, reject) }
			})
		}) as typeof calls.sign
		const oldGeneration = trace.qaSampleSelectBrowserListener()!
		acceptFixtureWorker(trace, oldGeneration)
		const oldAttempt = trace.qaSampleBeginAttempt(SEND_ID)!
		const oldRequest = trace.qaSampleEntryPostStart(oldAttempt)!
		api.clear()
		await importFixtureKey(trace, KEY_B)
		const newGeneration = trace.qaSampleSelectBrowserListener()!
		acceptFixtureWorker(trace, newGeneration)
		const newAttempt = trace.qaSampleBeginAttempt('new-case-only-id')!
		const newRequest = trace.qaSampleEntryPostStart(newAttempt)!
		trace.qaSampleEntryPostFinish(newRequest, 'bound_stored')
		trace.qaSampleFinishAttempt(newAttempt)
		const oldSignature = await realSign(...delayedArgs!)
		const oldAlias = Array.from(new Uint8Array(oldSignature), (b) => b.toString(16).padStart(2, '0')).join('')
		finishDelayedSign?.()
		trace.qaSampleEntryPostFinish(oldRequest, 'bound_stored')
		trace.qaSampleFinishAttempt(oldAttempt)
		calls.sign = originalSign
		await new Promise((resolve) => setTimeout(resolve, 0))
		const events = api.snapshot()
		expect(events.filter((event) => event.stage === 'send_result').map((event) => event.status)).toEqual(['bound_stored'])
		expect(events.some((event) => event.alias === oldAlias || event.generation === oldGeneration.ordinal)).toBe(false)
	})

	it('matches one same-key challenge bound to candidate and exact QA origin; rejects mismatch, replay, and expiry', async () => {
		process.env.REACT_APP_QA_FUTURE_SAMPLE_TRACE = 'true'
		const trace = loadTrace()
		const api = window.__beamioQaFutureSampleTrace!
		const origin = 'http://127.0.0.1:55410'
		const candidate = 'beamio-05371-future-sample'
		const now = 1_800_000_000_000
		await importFixtureKey(trace, KEY_A)
		const matching = await trace.qaSampleCreatePairChallenge(candidate, origin, now, () => now + 1)
		expect(matching).toMatch(/^v1\.[0-9a-z]+\.[0-9a-f]{32}\.[0-9a-f]{32}$/)
		expect(await trace.qaSampleVerifyPairChallenge(candidate, origin, matching!, now + 1, () => now + 1)).toBe('MATCH')
		expect(await trace.qaSampleVerifyPairChallenge(candidate, origin, matching!, now + 2, () => now + 2)).toBe('UNKNOWN')

		await importFixtureKey(trace, KEY_A)
		const wrongCandidate = await trace.qaSampleCreatePairChallenge(candidate, origin, now, () => now + 1)
		expect(await trace.qaSampleVerifyPairChallenge(`${candidate}-other`, origin, wrongCandidate!, now + 1, () => now + 1)).toBe('MISMATCH')

		await importFixtureKey(trace, KEY_A)
		const wrongOrigin = await trace.qaSampleCreatePairChallenge(candidate, origin, now, () => now + 1)
		expect(await trace.qaSampleVerifyPairChallenge(candidate, 'http://127.0.0.1:55411', wrongOrigin!, now + 1, () => now + 1)).toBe('MISMATCH')

		await importFixtureKey(trace, KEY_A)
		const wrongKey = await trace.qaSampleCreatePairChallenge(candidate, origin, now, () => now + 1)
		await importFixtureKey(trace, KEY_B)
		expect(await trace.qaSampleVerifyPairChallenge(candidate, origin, wrongKey!, now + 1, () => now + 1)).toBe('MISMATCH')

		await importFixtureKey(trace, KEY_A)
		const expired = await trace.qaSampleCreatePairChallenge(candidate, origin, now, () => now + 1)
		expect(await trace.qaSampleVerifyPairChallenge(candidate, origin, expired!, now + 120_001, () => now + 120_001)).toBe('UNKNOWN')
		api.clear()
	})

	it('rechecks expiry after a delayed HMAC before returning a positive verdict', async () => {
		process.env.REACT_APP_QA_FUTURE_SAMPLE_TRACE = 'true'
		const trace = loadTrace()
		const candidate = 'beamio-05371-future-sample'
		const origin = 'http://127.0.0.1:55410'
		const start = 1_800_000_000_000
		let now = start + 1
		await importFixtureKey(trace, KEY_A)
		const challenge = await trace.qaSampleCreatePairChallenge(candidate, origin, start, () => now)
		expect(challenge).toBeDefined()
		const calls = crypto.subtle as unknown as { sign: (...args: unknown[]) => Promise<ArrayBuffer> }
		const originalSign = calls.sign.bind(crypto.subtle)
		let release: (() => void) | undefined
		calls.sign = ((...args: unknown[]) => new Promise<ArrayBuffer>((resolve, reject) => {
			release = () => { void originalSign(...args as [AlgorithmIdentifier, CryptoKey, BufferSource]).then(resolve, reject) }
		})) as typeof calls.sign
		try {
			const pending = trace.qaSampleVerifyPairChallenge(candidate, origin, challenge!, start + 1, () => now)
			now = start + 120_001
			release?.()
			expect(await pending).toBe('UNKNOWN')
		} finally { calls.sign = originalSign }
	})

	it('does not commit a pending verifier after pair revision or case key changes', async () => {
		process.env.REACT_APP_QA_FUTURE_SAMPLE_TRACE = 'true'
		const trace = loadTrace()
		const candidate = 'beamio-05371-future-sample'
		const origin = 'http://127.0.0.1:55410'
		const now = 1_800_000_000_000
		await importFixtureKey(trace, KEY_A)
		const calls = crypto.subtle as unknown as { sign: (...args: unknown[]) => Promise<ArrayBuffer> }
		const originalSign = calls.sign.bind(crypto.subtle)
		const releases: Array<() => void> = []
		const installDelay = (): void => {
			calls.sign = ((...args: unknown[]) => new Promise<ArrayBuffer>((resolve, reject) => {
				releases.push(() => { void originalSign(...args as [AlgorithmIdentifier, CryptoKey, BufferSource]).then(resolve, reject) })
			})) as typeof calls.sign
		}
		try {
			const revisionChallenge = await trace.qaSampleCreatePairChallenge(candidate, origin, now, () => now + 1)
			installDelay()
			const revisionPending = trace.qaSampleVerifyPairChallenge(candidate, origin, revisionChallenge!, now + 1, () => now + 2)
			trace.qaSampleClearPairChallenge()
			releases.shift()?.()
			expect(await revisionPending).toBe('UNKNOWN')
			calls.sign = originalSign

			const caseChallenge = await trace.qaSampleCreatePairChallenge(candidate, origin, now + 2, () => now + 3)
			installDelay()
			const casePending = trace.qaSampleVerifyPairChallenge(candidate, origin, caseChallenge!, now + 3, () => now + 4)
			trace.qaSampleClear()
			releases.shift()?.()
			expect(await casePending).toBe('UNKNOWN')
		} finally { calls.sign = originalSign }
	})

	it('does not consume expired nonces before validating time and never evicts unexpired entries at capacity', async () => {
		process.env.REACT_APP_QA_FUTURE_SAMPLE_TRACE = 'true'
		const trace = loadTrace()
		const candidate = 'beamio-05371-future-sample'
		const origin = 'http://127.0.0.1:55410'
		const start = 1_800_000_000_000
		await importFixtureKey(trace, KEY_A)
		const expired = await trace.qaSampleCreatePairChallenge(candidate, origin, start, () => start + 1)
		expect(await trace.qaSampleVerifyPairChallenge(candidate, origin, expired!, start + 120_000, () => start + 120_000)).toBe('UNKNOWN')
		// A controlled clock rollback proves the expired attempt was rejected before nonce reservation.
		expect(await trace.qaSampleVerifyPairChallenge(candidate, origin, expired!, start + 1, () => start + 1)).toBe('MATCH')

		const issued: string[] = []
		trace.qaSampleClearPairChallenge()
		for (let i = 0; i < 127; i += 1) {
			trace.qaSampleClearPairChallenge()
			const challenge = await trace.qaSampleCreatePairChallenge(candidate, origin, start + 2, () => start + 2)
			if (!challenge) throw new Error('expected synthetic challenge')
			issued.push(challenge)
			expect(await trace.qaSampleVerifyPairChallenge(candidate, origin, challenge, start + 3, () => start + 3)).toBe('MATCH')
		}
		trace.qaSampleClearPairChallenge()
		const atCapacity = await trace.qaSampleCreatePairChallenge(candidate, origin, start + 2, () => start + 3)
		if (!atCapacity) throw new Error('expected one challenge beyond used-nonce capacity')
		expect(await trace.qaSampleVerifyPairChallenge(candidate, origin, atCapacity, start + 4, () => start + 4)).toBe('UNKNOWN')
		expect(await trace.qaSampleVerifyPairChallenge(candidate, origin, issued[0], start + 5, () => start + 5)).toBe('UNKNOWN')
	})
})
