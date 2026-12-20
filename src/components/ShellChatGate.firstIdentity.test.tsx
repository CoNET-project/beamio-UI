import { act, render, screen } from '@testing-library/react'
import { ShellChatGate } from './ShellChatUnavailableNotice'
import { setFirstIdentitySetup } from '../services/shellFirstIdentitySetup'
import { setShellPgpTemporary } from '../services/shellPgpTemporary'
import { registerShellRetryNow, setShellRetryExhausted } from '../services/shellChatRetryCap'

jest.mock('../locale/beamioLocale', () => ({ tu: (key: string) => key }))
jest.mock('../services/chat', () => ({ regeneratePgpKeyByUser: jest.fn() }))

afterEach(() => act(() => {
	setFirstIdentitySetup('idle')
	setShellPgpTemporary(false)
	setShellRetryExhausted(false)
	registerShellRetryNow(null)
	jest.useRealTimers()
}))

describe('ShellChatGate during the first identity setup (QA builds)', () => {
	// S4 (H27 c3): RETIRED. The setting-up and failed branches had no production caller (git grep: setFirstIdentitySetup is only defined);
	// their replacement is ShellChatGate.deadBranches.static.test.ts (the branches are gone and the chat is not replaced).
	it('a stale PGP temporary flag cannot create a page notice or retry action', () => {
		act(() => setShellPgpTemporary(true))
		render(<ShellChatGate><div data-testid="chat" /></ShellChatGate>)
		expect(screen.getByTestId('chat')).toBeTruthy()
		expect(screen.queryByRole('button', { name: 'native_not_ready_retry_action' })).toBeNull()
	})
	// S4 (H27 c3): rewritten (was: the retry-exhausted notice replaces the chat). The notice shows above the chat, and the chat stays mounted.
	it('generic retry exhaustion shows the retry-exhausted notice above the chat, not a PGP retry-exhausted message', () => {
		act(() => setShellRetryExhausted(true))
		render(<ShellChatGate><div data-testid="chat" /></ShellChatGate>)
		expect(screen.getByTestId('chat')).toBeTruthy()
		expect(screen.getByText('chat.try_later.title')).toBeTruthy()
		expect(screen.queryByText('pgp.temporary.stopped')).toBeNull()
	})
	it('valid empty history stays visible with no hint or 30-second poll after legacy identityPublic not_ready', async () => {
		jest.useFakeTimers()
		const retry = jest.fn()
		registerShellRetryNow(retry)
		render(<ShellChatGate><div data-testid="chat-empty">No conversations yet</div></ShellChatGate>)
		expect(screen.getByTestId('chat-empty')).toBeTruthy()
		await act(async () => { jest.advanceTimersByTime(180_000 + 30_000) })
		expect(screen.getByTestId('chat-empty')).toBeTruthy()
		expect(screen.queryByText('native_not_ready_hint')).toBeNull()
		expect(retry).not.toHaveBeenCalled()
	})
})
