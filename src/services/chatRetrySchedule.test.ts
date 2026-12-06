/**
 * @jest-environment node
 */
// The chat start retry scheduler (chat.ts scheduleChatRetry), driven only through the public initChat path with fake timers.
// Stubbed: the node list reader (coNETNodeRead), the shell capability and the shell start (shellChatCapability, shellChatStart),
// the signing key resolver, the worker bridge and the native log sink. The retry's delay is read from its own log line.
// No QA hook, environment flag or trace is read.
const nodeUtil = require('util')
Object.assign(globalThis, { TextEncoder: nodeUtil.TextEncoder, TextDecoder: nodeUtil.TextDecoder }, require('stream/web'))
if (!(globalThis as { crypto?: { subtle?: unknown } }).crypto?.subtle) (globalThis as unknown as { crypto: unknown }).crypto = require('crypto').webcrypto

const deepStub = () => new Proxy({}, { get: (_t, k) => (k === '__esModule' ? true : jest.fn()) })

const mockLog = jest.fn()
const mockLoadNodes = jest.fn<Promise<unknown>, []>()
const mockShellStart = jest.fn<Promise<string>, [unknown]>()
const mockShell: { on: boolean; script: Array<(deps: any) => string> } = { on: false, script: [] }

jest.mock('@/services/chatWorkerBridge', () => deepStub())
jest.mock('@/services/chatMediaWorkerBridge', () => deepStub())
jest.mock('@/services/argon2WorkerBridge', () => deepStub())
jest.mock('@/workers/beamioTag/client', () => deepStub())
jest.mock('@/workers/appDaemon/client', () => deepStub())
jest.mock('pdfjs-dist', () => deepStub())
jest.mock('@/services/passcode/chatAccessGuard', () => ({ chatAccessRefused: () => false }))
jest.mock('@/services/gossipAckSign', () => ({ accountEoaFor: () => '0xabc0000000000000000000000000000000000001' }))
jest.mock('@/utils/resolveSigningPrivateKeyArmor', () => ({ resolveSigningPrivateKeyArmor: () => '' }))
jest.mock('@/utils/cashTreesNativePwaLog', () => ({ publishNativePwaLog: (...args: unknown[]) => mockLog(...args) }))
jest.mock('@/services/coNETNodeRead', () => ({ loadCoNETNodesOutcome: () => mockLoadNodes() }))
jest.mock('@/services/shellChatCapability', () => ({
	isShellContext: () => mockShell.on,
	ensureShellChatState: async () => 'native_chat',
	onShellChatCapabilityResolved: () => () => undefined,
	shellChatBlockedNow: () => false,
}))
jest.mock('@/services/shellChatStart', () => ({
	SHELL_G1_INIT_ENABLED: false,
	startShellChatFromNativeIdentity: (deps: unknown) => mockShellStart(deps),
}))

type ChatModule = typeof import('./chat')
type GlobalsModule = typeof import('@/utils/globals')

const RETRY_LINE = /initChat retry #(\d+) in (\d+)s \((.*)\)$/

/** The last retry announced by the scheduler: its attempt number, its delay in seconds and its reason. */
const lastRetry = (): { n: number; sec: number; reason: string } | null => {
	for (let i = mockLog.mock.calls.length - 1; i >= 0; i--) {
		const message = String(mockLog.mock.calls[i][1] ?? '')
		const hit = RETRY_LINE.exec(message)
		if (hit) return { n: Number(hit[1]), sec: Number(hit[2]), reason: hit[3] }
	}
	return null
}

/** Microtasks: the start chain awaits several promises after each fake timer fires. */
const flush = async (): Promise<void> => {
	for (let i = 0; i < 60; i++) await Promise.resolve()
}

/** Advance the fake clock by exactly `ms`, then let the chains that the fired timers started run. */
const advanceBy = async (ms: number): Promise<void> => {
	jest.advanceTimersByTime(ms)
	await flush()
}

const setters = () => ({
	setProfiles: jest.fn(),
	setAllNodes: jest.fn(),
	setGossip: jest.fn(),
	newMessage: jest.fn(),
})

let chat: ChatModule
let globals: GlobalsModule

beforeEach(() => {
	jest.useFakeTimers()
	jest.resetModules()
	globals = require('@/utils/globals') as GlobalsModule
	globals.setCoNET_Data(null as never)
	chat = require('./chat') as ChatModule
	mockLog.mockClear()
	mockLoadNodes.mockReset()
	mockShellStart.mockReset()
	mockShell.on = false
	mockShell.script = []
})

afterEach(() => {
	jest.clearAllTimers()
	jest.useRealTimers()
})

describe('chat start retry scheduler (public initChat path, fake timers)', () => {
	test('a failing browser start retries after 2, 4, 8, 16 s, then holds at 30 s', async () => {
		mockLoadNodes.mockImplementation(async () => { throw new Error('synthetic node list failure') })
		const s = setters()
		await chat.initChat(s.setProfiles, s.setAllNodes, s.setGossip, false, s.newMessage)
		await flush()
		expect(mockLoadNodes).toHaveBeenCalledTimes(1)
		expect(lastRetry()).toEqual({ n: 1, sec: 2, reason: 'error' })

		// the next due time of each retry: 2, 4, 8, 16, 30, 30, 30 s; the attempt count never stops the backoff
		const delays = [2, 4, 8, 16, 30, 30, 30].map((sec) => sec * 1000)
		for (let k = 0; k < 6; k++) {
			await advanceBy(delays[k] - 1)
			expect(mockLoadNodes).toHaveBeenCalledTimes(k + 1)
			await advanceBy(1)
			expect(mockLoadNodes).toHaveBeenCalledTimes(k + 2)
			expect(lastRetry()).toEqual({ n: k + 2, sec: delays[k + 1] / 1000, reason: 'error' })
		}
	})

	test('a second failing start while a retry is pending keeps one timer, uses its arguments and does not restart the backoff', async () => {
		mockLoadNodes.mockImplementation(async () => { throw new Error('synthetic node list failure') })
		const a = setters()
		const b = setters()
		await chat.initChat(a.setProfiles, a.setAllNodes, a.setGossip, false, a.newMessage)
		await flush()
		expect(lastRetry()).toEqual({ n: 1, sec: 2, reason: 'error' })

		// the second failure finds the timer pending: it is 'timer_pending_existing' (no new announcement, no new attempt)
		await chat.initChat(b.setProfiles, b.setAllNodes, b.setGossip, false, b.newMessage)
		await flush()
		expect(mockLoadNodes).toHaveBeenCalledTimes(2)
		expect(lastRetry()).toEqual({ n: 1, sec: 2, reason: 'error' })

		await advanceBy(1999)
		expect(mockLoadNodes).toHaveBeenCalledTimes(2)
		await advanceBy(1)
		// one retry runs at the first due time (a second timer would also run here, so a count of 3 rules it out), with the latest arguments (set B);
		// the next backoff step is 4 s, not 8 s
		expect(mockLoadNodes).toHaveBeenCalledTimes(3)
		expect(a.setGossip).toHaveBeenCalledTimes(2)
		expect(b.setGossip).toHaveBeenCalledTimes(4)
		expect(lastRetry()).toEqual({ n: 2, sec: 4, reason: 'error' })
		await advanceBy(3999)
		expect(mockLoadNodes).toHaveBeenCalledTimes(3)
		await advanceBy(1)
		expect(mockLoadNodes).toHaveBeenCalledTimes(4)
		expect(lastRetry()).toEqual({ n: 3, sec: 8, reason: 'error' })
	})

	test('a timer that fires while another start is running re-schedules and calls no initChat; the next start runs after the re-schedule', async () => {
		let releaseHeldStart: (value: unknown) => void = () => undefined
		mockLoadNodes
			.mockImplementationOnce(async () => { throw new Error('synthetic node list failure') })
			.mockImplementationOnce(() => new Promise((resolve) => { releaseHeldStart = resolve }))
			.mockImplementationOnce(async () => { throw new Error('synthetic node list failure') })
		const a = setters()
		const b = setters()
		await chat.initChat(a.setProfiles, a.setAllNodes, a.setGossip, false, a.newMessage)
		await flush()
		expect(lastRetry()).toEqual({ n: 1, sec: 2, reason: 'error' })

		// a second start is held in progress (its node list has not answered) when the retry is due
		void chat.initChat(b.setProfiles, b.setAllNodes, b.setGossip, false, b.newMessage)
		await flush()
		expect(mockLoadNodes).toHaveBeenCalledTimes(2)

		await advanceBy(2000)
		expect(mockLoadNodes).toHaveBeenCalledTimes(2)
		expect(lastRetry()).toEqual({ n: 2, sec: 4, reason: 'another start is running' })

		await advanceBy(2000)
		expect(mockLoadNodes).toHaveBeenCalledTimes(2)

		// the held start ends with no profiles (it schedules nothing); the re-scheduled retry is due at 6 s and starts a normal initChat
		releaseHeldStart({ ok: false })
		await flush()
		expect(mockLoadNodes).toHaveBeenCalledTimes(2)
		await advanceBy(2000)
		expect(mockLoadNodes).toHaveBeenCalledTimes(3)
		expect(lastRetry()).toEqual({ n: 3, sec: 8, reason: 'error' })
	})

	test('a shell start that asks for a retry uses the explicit cold-start delays (1, 2, 4, 8, 16, 16 s), not the default backoff', async () => {
		mockShell.on = true
		const askForRetry = (deps: any): string => {
			deps.retry('identityPublic not ready', 'not_ready')
			return 'identity_pending'
		}
		mockShell.script = [askForRetry, askForRetry, askForRetry, askForRetry, askForRetry, askForRetry]
		mockShellStart.mockImplementation(async (deps) => (mockShell.script.shift() ?? askForRetry)(deps))
		const s = setters()
		await chat.initChat(s.setProfiles, s.setAllNodes, s.setGossip, false, s.newMessage)
		await flush()
		expect(mockShellStart).toHaveBeenCalledTimes(1)
		expect(lastRetry()).toEqual({ n: 1, sec: 1, reason: 'identityPublic not ready' })

		const steps = [1, 2, 4, 8, 16, 16].map((sec) => sec * 1000)
		for (let k = 0; k < 5; k++) {
			await advanceBy(steps[k] - 1)
			expect(mockShellStart).toHaveBeenCalledTimes(k + 1)
			await advanceBy(1)
			expect(mockShellStart).toHaveBeenCalledTimes(k + 2)
			expect(lastRetry()).toEqual({ n: k + 2, sec: steps[k + 1] / 1000, reason: 'identityPublic not ready' })
		}
	})

	test('a live gossip controller at the due time clears the backoff and starts no initChat; the next retry uses the first default step', async () => {
		mockShell.on = true
		const liveThenRetryLater = (deps: any): string => {
			deps.onController(new AbortController())
			deps.retry('identityPublic not ready', 'not_ready')
			return 'identity_pending'
		}
		const retryAsContinue = (deps: any): string => {
			deps.retry('continue after a live gossip', 'continue')
			return 'identity_pending'
		}
		mockShell.script = [liveThenRetryLater, retryAsContinue]
		mockShellStart.mockImplementation(async (deps) => (mockShell.script.shift() ?? retryAsContinue)(deps))
		const s = setters()
		await chat.initChat(s.setProfiles, s.setAllNodes, s.setGossip, false, s.newMessage)
		await flush()
		expect(lastRetry()).toEqual({ n: 1, sec: 1, reason: 'identityPublic not ready' })

		// the due time: the controller is live, so the timer only resets the backoff and does not start a chat
		await advanceBy(1000)
		expect(mockShellStart).toHaveBeenCalledTimes(1)

		// a later start asks for a plain retry: with the backoff reset its first default step is 2 s (without the reset it would be 4 s)
		await chat.initChat(s.setProfiles, s.setAllNodes, s.setGossip, false, s.newMessage)
		await flush()
		expect(mockShellStart).toHaveBeenCalledTimes(2)
		expect(lastRetry()).toEqual({ n: 1, sec: 2, reason: 'continue after a live gossip' })
	})
})
