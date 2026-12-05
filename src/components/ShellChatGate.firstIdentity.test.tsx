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
	it('setting up: the notice, no button, no chat', () => {
		render(<ShellChatGate><div data-testid="chat" /></ShellChatGate>)
		expect(screen.getByTestId('chat')).toBeTruthy()
		act(() => setFirstIdentitySetup('setting_up'))
		expect(screen.getByTestId('first-identity-setting-up')).toBeTruthy()
		expect(screen.queryByTestId('chat')).toBeNull()
		expect(screen.queryAllByRole('button')).toHaveLength(0)
		expect(screen.getByText('chat.identity_setting_up.title')).toBeTruthy()
	})
	it('failed: the failure notice, no button; idle again: the chat returns', () => {
		render(<ShellChatGate><div data-testid="chat" /></ShellChatGate>)
		act(() => setFirstIdentitySetup('failed'))
		expect(screen.getByTestId('first-identity-failed')).toBeTruthy()
		expect(screen.queryAllByRole('button')).toHaveLength(0)
		act(() => setFirstIdentitySetup('idle'))
		expect(screen.getByTestId('chat')).toBeTruthy()
	})
	it('a stale PGP temporary flag cannot create a page notice or retry action', () => {
		act(() => setShellPgpTemporary(true))
		render(<ShellChatGate><div data-testid="chat" /></ShellChatGate>)
		expect(screen.getByTestId('chat')).toBeTruthy()
		expect(screen.queryByRole('button', { name: 'native_not_ready_retry_action' })).toBeNull()
	})
	// adapted (ed5c11c8 expected the inline status bar; the full-page gate shows the retry-exhausted notice instead)
	it('generic retry exhaustion shows the retry-exhausted notice, not a PGP retry-exhausted message', () => {
		act(() => setShellRetryExhausted(true))
		render(<ShellChatGate><div data-testid="chat" /></ShellChatGate>)
		expect(screen.queryByTestId('chat')).toBeNull()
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
