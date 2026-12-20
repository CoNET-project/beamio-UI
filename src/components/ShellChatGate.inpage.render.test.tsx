/**
 * S4 (H27 c3): the in-page states. The chat always mounts (its children are in the tree); a notice for one of the in-page states shows above it.
 * The home handoff full-page notice is not covered here (kept as it was; see the static test). Synthetic values only.
 */
import { act, render, screen } from '@testing-library/react'
import { ShellChatGate } from './ShellChatUnavailableNotice'
import { setShellOfflineNotice } from '../services/shellOfflineNotice'
import { setShellRetryExhausted } from '../services/shellChatRetryCap'
import { setShellChatUiState } from '../services/shellChatUiState'
import { setIdentityClosed } from '../services/shellIdentityClosed'

jest.mock('../locale/beamioLocale', () => ({ tu: (key: string) => key }))
jest.mock('../services/chat', () => ({ regeneratePgpKeyByUser: jest.fn() }))

afterEach(() => act(() => {
	setShellOfflineNotice(false)
	setShellRetryExhausted(false)
	setIdentityClosed(null)
	setShellChatUiState('native_chat', 'test_reset')
}))

function inPageNotice() {
	return screen.queryByTestId('shell-chat-inpage-notice')
}

describe('ShellChatGate: the chat mounts, the in-page notice shows above it', () => {
	it('no in-page state: the chat only, no notice', () => {
		render(<ShellChatGate><div data-testid="chat" /></ShellChatGate>)
		expect(screen.getByTestId('chat')).toBeTruthy()
		expect(inPageNotice()).toBeNull()
	})

	it('offline without local data: the offline copy above the chat; the chat is mounted', () => {
		render(<ShellChatGate><div data-testid="chat" /></ShellChatGate>)
		act(() => setShellOfflineNotice(true))
		expect(inPageNotice()).not.toBeNull()
		expect(screen.getByText('chat.offline_retry.body')).toBeTruthy()
		expect(screen.getByTestId('chat')).toBeTruthy()
	})

	it('automatic retries used up: the retry-exhausted notice above the chat; the chat is mounted', () => {
		act(() => setShellRetryExhausted(true))
		render(<ShellChatGate><div data-testid="chat" /></ShellChatGate>)
		expect(inPageNotice()).not.toBeNull()
		expect(screen.getByText('chat.try_later.title')).toBeTruthy()
		expect(screen.getByTestId('chat')).toBeTruthy()
	})

	it('chat capability unavailable: the unavailable notice above the chat; the chat is mounted', () => {
		act(() => setShellChatUiState('chat_unavailable', 'test'))
		render(<ShellChatGate><div data-testid="chat" /></ShellChatGate>)
		expect(inPageNotice()).not.toBeNull()
		expect(screen.getByTestId('chat')).toBeTruthy()
	})

	it('identity closed: the closed notice above the chat; the chat is mounted (negative control: this case must go red without it)', () => {
		render(<ShellChatGate><div data-testid="chat" /></ShellChatGate>)
		act(() => setIdentityClosed({ reason: 'clear_failed', source: 'clear' }))
		expect(inPageNotice()).not.toBeNull()
		expect(screen.getByTestId('chat')).toBeTruthy()
	})

	it('the offline copy clears back to the chat alone', () => {
		render(<ShellChatGate><div data-testid="chat" /></ShellChatGate>)
		act(() => setShellOfflineNotice(true))
		act(() => setShellOfflineNotice(false))
		expect(inPageNotice()).toBeNull()
		expect(screen.getByTestId('chat')).toBeTruthy()
	})
})
