/**
 * 0.53.39 (item 3): a save that did not complete shows the notice in the sync notice's position, with a retry button
 * that runs the save again. The text is the localized key (the test renders the key).
 */
import { act, fireEvent, render, screen } from '@testing-library/react'
import ShellSyncNotice from './ShellSyncNotice'
import { resetPersistNotice, retryPersist, setPersistFailed, setPersistRetry, clearPersistFailed } from '@/services/persistNoticeStatus'
import { resetShellSyncStatus } from '@/services/shellSyncStatus'

jest.mock('@/locale/beamioLocale', () => ({ ...jest.requireActual('@/locale/beamioLocale'), tu: (key: string) => key }))

describe('ShellSyncNotice: a save that did not complete', () => {
	beforeEach(() => {
		resetShellSyncStatus()
		resetPersistNotice()
	})

	it('shows the save notice and the retry button when the save did not complete, and nothing when it did', () => {
		render(<ShellSyncNotice />)
		expect(screen.queryByText('persist_save_not_completed')).toBeNull()
		act(() => setPersistFailed())
		expect(screen.getByText('persist_save_not_completed')).toBeTruthy()
		expect(screen.getByText('persist_retry_action')).toBeTruthy()
		act(() => clearPersistFailed())
		expect(screen.queryByText('persist_save_not_completed')).toBeNull()
	})

	it('the retry button runs the registered save again', () => {
		const retry = jest.fn()
		setPersistRetry(retry)
		render(<ShellSyncNotice />)
		act(() => setPersistFailed())
		fireEvent.click(screen.getByText('persist_retry_action'))
		expect(retry).toHaveBeenCalledTimes(1)
	})

	it('H47: a click disables the button and shows the running label until the save settles; a second click starts no save', async () => {
		let settle: (ok: boolean) => void = () => undefined
		// the registered save clears the notice itself on success (persistNoticeStatus: the notice clears only through clearPersistFailed)
		const retry = jest.fn(() => new Promise<boolean>((resolve) => {
			settle = (ok: boolean) => {
				if (ok) clearPersistFailed()
				resolve(ok)
			}
		}))
		setPersistRetry(retry)
		render(<ShellSyncNotice />)
		act(() => setPersistFailed())
		fireEvent.click(screen.getByText('persist_retry_action'))
		const running = screen.getByText('persist_retry_running') as HTMLButtonElement
		expect(running.closest('button')?.disabled).toBe(true)
		fireEvent.click(running)
		expect(retry).toHaveBeenCalledTimes(1)
		// the same failure code again: the notice stays and the button is clickable again
		await act(async () => settle(false))
		expect(screen.getByText('persist_save_not_completed')).toBeTruthy()
		const again = screen.getByText('persist_retry_action').closest('button') as HTMLButtonElement
		expect(again.disabled).toBe(false)
		fireEvent.click(again)
		expect(retry).toHaveBeenCalledTimes(2)
		// a successful save clears the notice
		await act(async () => settle(true))
		expect(screen.queryByText('persist_save_not_completed')).toBeNull()
	})

	it('with no retry registered, the retry reports false and the notice stays (never silent)', async () => {
		setPersistRetry(null)
		// H47: retryPersist resolves once the (absent) save has settled
		await expect(retryPersist()).resolves.toBe(false)
		render(<ShellSyncNotice />)
		act(() => setPersistFailed())
		expect(screen.getByText('persist_save_not_completed')).toBeTruthy()
	})
})
