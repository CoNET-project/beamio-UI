/**
 * 0.53.102 (H39-P1): the save notice shows a printable failure NAME only (fixed set; any other failure is `unknown`), never a message or value.
 */
import { act, render, screen } from '@testing-library/react'
import ShellSyncNotice from './ShellSyncNotice'
import { persistFailureName, resetPersistNotice, setPersistFailed } from '@/services/persistNoticeStatus'
import { resetShellSyncStatus } from '@/services/shellSyncStatus'

jest.mock('@/locale/beamioLocale', () => ({ ...jest.requireActual('@/locale/beamioLocale'), tu: (key: string) => key }))

describe('persistFailureName: fixed names only', () => {
	it('returns the leading code when it is in the fixed set', () => {
		expect(persistFailureName(new Error('pgp_field_not_allowed: profiles[].pgpKey'))).toBe('pgp_field_not_allowed')
		expect(persistFailureName(new Error('pgp_private_in_payload: 1 path(s), 0 header(s)'))).toBe('pgp_private_in_payload')
	})

	it('maps an unknown message, a non-Error, and free text to unknown (no text is passed through)', () => {
		expect(persistFailureName(new Error('mnemonic word apple banana'))).toBe('unknown')
		expect(persistFailureName('pgp_field_not_allowed')).toBe('unknown')
		expect(persistFailureName(null)).toBe('unknown')
	})
})

describe('ShellSyncNotice: the failure name line', () => {
	beforeEach(() => {
		resetShellSyncStatus()
		resetPersistNotice()
	})

	it('shows the printable name under the notice title', () => {
		render(<ShellSyncNotice />)
		act(() => setPersistFailed('pgp_field_not_allowed'))
		expect(screen.getByText('pgp_field_not_allowed')).toBeTruthy()
	})

	it('shows no name line when the failure carries none', () => {
		render(<ShellSyncNotice />)
		act(() => setPersistFailed())
		expect(screen.getByText('persist_save_not_completed')).toBeTruthy()
		expect(document.querySelector('[data-persist-failure-name]')).toBeNull()
	})
})
