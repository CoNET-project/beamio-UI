/** @jest-environment node */
/** The PWA no longer consumes firstIdentityStatus. Generic identityPublic not_ready still uses its ordinary identity retry schedule. */
jest.mock('@/workers/appDaemon/client', () => ({}))
jest.mock('@/workers/beamioTag/client', () => ({}))
jest.mock('@/services/chatMediaWorkerBridge', () => ({}))
jest.mock('@/services/argon2WorkerBridge', () => ({}))

type Chat = typeof import('./chat')

function load() {
	const start = jest.fn(async (deps: { retry: (reason: string, kind?: string) => void }) => {
		deps.retry('identityPublic not_ready', 'not_ready')
		return 'not_ready'
	})
	let chat: Chat | undefined
	jest.isolateModules(() => {
		jest.doMock('@/services/chatWorkerBridge', () => ({ boundAccountOfActiveClient: () => null, applyNativeRouteEligibility: () => 'unchanged', clearNativeRouteState: () => undefined, pauseNativeChatListen: () => true }))
		jest.doMock('@/services/shellChatCapability', () => ({ ensureShellChatState: async () => 'native_chat', isShellContext: () => true, onShellChatCapabilityResolved: () => () => undefined, shellChatBlockedNow: () => false }))
		jest.doMock('./shellChatStart', () => ({ ...jest.requireActual('./shellChatStart'), startShellChatFromNativeIdentity: start }))
		// eslint-disable-next-line @typescript-eslint/no-var-requires
		chat = require('./chat')
	})
	return { chat: chat!, start }
}
const noop = () => undefined
const settle = async () => { for (let i = 0; i < 40; i++) await Promise.resolve() }

beforeEach(() => jest.useFakeTimers())
afterEach(() => jest.useRealTimers())

describe('PWA does not consume firstIdentityStatus', () => {
	it('a status event has no page handler and cannot replace the ordinary identityPublic retry', async () => {
		const { chat, start } = load()
		await chat.initChat(noop, noop, noop, false, noop)
		expect(start).toHaveBeenCalledTimes(1)
		expect((chat as any).applyFirstIdentityStatus).toBeUndefined()
		jest.advanceTimersByTime(999)
		await settle()
		expect(start).toHaveBeenCalledTimes(1)
		jest.advanceTimersByTime(1)
		await settle()
		expect(start).toHaveBeenCalledTimes(2)
	})
})
