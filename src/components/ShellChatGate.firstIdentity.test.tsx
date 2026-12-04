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

	describe('ShellChatGate does not depend on first_identity SDK states', () => {
	it('setting_up: Chat page stays mounted and SDK-specific state does not replace it', () => {
		render(<ShellChatGate><div data-testid="chat" /></ShellChatGate>)
		expect(screen.getByTestId('chat')).toBeTruthy()
		act(() => setFirstIdentitySetup('setting_up'))
		expect(screen.getByTestId('chat')).toBeTruthy()
		expect(screen.queryByTestId('chat-page-gate-status')).toBeNull()
		expect(screen.queryByRole('dialog')).toBeNull()
	})
	it('failed: the SDK-specific state stays out of the PWA route decision', () => {
		render(<ShellChatGate><div data-testid="chat" /></ShellChatGate>)
		act(() => setFirstIdentitySetup('failed'))
		expect(screen.getByTestId('chat')).toBeTruthy()
		act(() => setFirstIdentitySetup('idle'))
		expect(screen.getByTestId('chat')).toBeTruthy()
		expect(screen.queryByTestId('chat-page-gate-status')).toBeNull()
	})
	it('a stale PGP temporary flag cannot create a page notice or retry action', () => {
		act(() => setShellPgpTemporary(true))
		render(<ShellChatGate><div data-testid="chat" /></ShellChatGate>)
		expect(screen.getByTestId('chat')).toBeTruthy()
		expect(screen.queryByTestId('chat-page-gate-status')).toBeNull()
		expect(screen.queryByRole('button', { name: 'native_not_ready_retry_action' })).toBeNull()
	})
	it('generic retry exhaustion uses chat availability copy, not a PGP retry-exhausted message', () => {
		act(() => setShellRetryExhausted(true))
		render(<ShellChatGate><div data-testid="chat" /></ShellChatGate>)
		expect(screen.getByTestId('chat')).toBeTruthy()
		expect(screen.getByTestId('chat-page-gate-status').textContent).toContain('native_not_ready_hint')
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
		expect(screen.queryByTestId('chat-page-gate-status')).toBeNull()
		expect(screen.queryByText('native_not_ready_hint')).toBeNull()
		expect(retry).not.toHaveBeenCalled()
	})
})
