import { act, render, screen } from '@testing-library/react'
import { ShellChatGate } from './ShellChatUnavailableNotice'
import { setShellOfflineNotice } from '../services/shellOfflineNotice'
import { setShellRetryExhausted } from '../services/shellChatRetryCap'

jest.mock('../locale/beamioLocale', () => ({ tu: (key: string) => key }))
jest.mock('../services/chat', () => ({ regeneratePgpKeyByUser: jest.fn() }))

afterEach(() => act(() => {
	setShellOfflineNotice(false)
	setShellRetryExhausted(false)
}))

// Offline copy: the offline copy shows at once in the existing retry position, replacing the chat; it is not a retry count.
describe('ShellChatGate for offline case (no local data, offline)', () => {
	it('shows the offline copy at once and hides the chat', () => {
		render(<ShellChatGate><div data-testid="chat" /></ShellChatGate>)
		expect(screen.getByTestId('chat')).toBeTruthy()
		act(() => setShellOfflineNotice(true))
		expect(screen.getByText('chat.offline_retry.body')).toBeTruthy()
		expect(screen.queryByTestId('chat')).toBeNull()
		expect(screen.queryAllByRole('button')).toHaveLength(0)
	})
	it('clears back to the chat', () => {
		render(<ShellChatGate><div data-testid="chat" /></ShellChatGate>)
		act(() => setShellOfflineNotice(true))
		act(() => setShellOfflineNotice(false))
		expect(screen.getByTestId('chat')).toBeTruthy()
		expect(screen.queryByText('chat.offline_retry.body')).toBeNull()
	})
})
