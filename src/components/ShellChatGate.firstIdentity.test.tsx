import { act, render, screen } from '@testing-library/react'
import { ShellChatGate } from './ShellChatUnavailableNotice'
import { setFirstIdentitySetup } from '../services/shellFirstIdentitySetup'

jest.mock('../locale/beamioLocale', () => ({ tu: (key: string) => key }))
jest.mock('../services/chat', () => ({ regeneratePgpKeyByUser: jest.fn() }))

afterEach(() => act(() => setFirstIdentitySetup('idle')))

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
})
