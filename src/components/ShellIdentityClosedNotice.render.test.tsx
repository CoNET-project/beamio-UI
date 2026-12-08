/**
 * the closed notice and the stopped-retries notice. The closed notice has no user clear entry (J752 B); its only button is the import
 * retry for an import switch. The native calls are fakes. SYNTHETIC values only.
 */
import { fireEvent, render, screen } from '@testing-library/react'
import { ShellIdentityClosedNotice, ShellRetryExhaustedNotice } from './ShellIdentityClosedNotice'
import { clearShellChatIdentity, getIdentityClosed, setIdentityClosed } from '../services/shellIdentityClosed'
import { requestShellRetryNow, setShellRetryExhausted } from '../services/shellChatRetryCap'
import { requestShellImportRestoreEntry } from '../services/restoreRetryEntry'

jest.mock('../locale/beamioLocale', () => ({ tu: (key: string) => key }))
jest.mock('../services/nativeChatRouteRegister', () => ({ requestNativeAck: jest.fn(), nextReqId: () => 1, probeNativeCapabilities: jest.fn(), helloWithinWindow: () => true, onHelloValid: () => () => undefined, getCachedHello: () => undefined, getCachedHelloRaw: () => undefined }))
jest.mock('../services/restoreRetryEntry', () => ({ requestShellImportRestoreEntry: jest.fn(() => true) }))
jest.mock('../services/shellIdentityClosed', () => {
	const actual = jest.requireActual('../services/shellIdentityClosed')
	return { ...actual, clearShellChatIdentity: jest.fn() }
})
jest.mock('../services/shellChatRetryCap', () => {
	const actual = jest.requireActual('../services/shellChatRetryCap')
	return { ...actual, requestShellRetryNow: jest.fn() }
})

const clearMock = clearShellChatIdentity as jest.MockedFunction<typeof clearShellChatIdentity>
const retryMock = requestShellRetryNow as jest.MockedFunction<typeof requestShellRetryNow>
const openRestoreMock = requestShellImportRestoreEntry as jest.MockedFunction<typeof requestShellImportRestoreEntry>

beforeEach(() => {
	clearMock.mockReset()
	retryMock.mockReset()
	openRestoreMock.mockClear()
	setIdentityClosed(null)
	setShellRetryExhausted(false)
})

describe('the closed notice has no user clear entry (J752 B)', () => {
	it('a clear_failed closed state shows the notice without the clear button and without a confirmation view', () => {
		setIdentityClosed({ reason: 'clear_failed', source: 'clear' })
		render(<ShellIdentityClosedNotice />)
		expect(screen.getByText('chat.clear_failed.body')).toBeTruthy()
		expect(screen.queryByRole('button', { name: 'chat.clear_failed.entry' })).toBeNull()
		expect(screen.queryByText('chat.clear_confirm.body')).toBeNull()
		expect(screen.queryByRole('button', { name: 'chat.clear_confirm.ok' })).toBeNull()
		expect(screen.queryAllByRole('button')).toHaveLength(0)
		expect(clearMock).not.toHaveBeenCalled()
	})

	it('an unregister_refused closed state from a clear also shows no clear entry', () => {
		setIdentityClosed({ reason: 'unregister_refused', source: 'clear' })
		render(<ShellIdentityClosedNotice />)
		expect(screen.queryByRole('button', { name: 'chat.clear_failed.entry' })).toBeNull()
		expect(screen.queryByRole('button', { name: 'chat.clear_confirm.ok' })).toBeNull()
		expect(clearMock).not.toHaveBeenCalled()
	})

	it('an import closed state keeps the import retry entry, and it is clickable', () => {
		setIdentityClosed({ reason: 'unregister_refused', source: 'import' })
		render(<ShellIdentityClosedNotice />)
		const retry = screen.getByRole('button', { name: 'chat.import_retry.entry' })
		expect(retry).toBeTruthy()
		fireEvent.click(retry)
		expect(openRestoreMock).toHaveBeenCalledTimes(1)
		expect(screen.queryByRole('button', { name: 'chat.clear_failed.entry' })).toBeNull()
	})

	it('an import closed state shows exactly one button, the import retry entry', () => {
		setIdentityClosed({ reason: 'unregister_refused', source: 'import' })
		render(<ShellIdentityClosedNotice />)
		const buttons = screen.getAllByRole('button')
		expect(buttons).toHaveLength(1)
		expect(buttons[0].textContent).toBe('chat.import_retry.entry')
	})
})

describe('the closed notice from an import switch', () => {
	it('the button enters the shared PWA restore flow (not native recovery); the closed state stays until persistence and handoff complete', () => {
		setIdentityClosed({ reason: 'unregister_refused', source: 'import' })
		render(<ShellIdentityClosedNotice />)
		expect(screen.queryByRole('button', { name: 'chat.clear_failed.entry' })).toBeNull()
		fireEvent.click(screen.getByRole('button', { name: 'chat.import_retry.entry' }))
		expect(openRestoreMock).toHaveBeenCalledTimes(1)
		expect(clearMock).not.toHaveBeenCalled()
		expect(getIdentityClosed()).toEqual({ reason: 'unregister_refused', source: 'import' })
	})
})

describe('the stopped-retries notice', () => {
	it('shows the unavailable title and the copy, and the button is the manual retry', () => {
		render(<ShellRetryExhaustedNotice />)
		expect(screen.getByText('chat.try_later.title')).toBeTruthy()
		expect(screen.getByText('chat.retry_exhausted.body')).toBeTruthy()
		fireEvent.click(screen.getByRole('button', { name: 'retry' }))
		expect(retryMock).toHaveBeenCalledTimes(1)
	})
})
