/**
 * R-16 render check: a native-side lock hides "Forgot passcode?"; the page lock shows it.
 * D (2026-12-05): "Forgot passcode?" only calls onForgot. The screen deletes nothing and offers no reset panel.
 */
import { fireEvent, render, screen } from '@testing-library/react'
import PasscodeLockScreen from './PasscodeLockScreen'
import { wipeLocalWalletForRestore } from '../services/beamio'

jest.mock('../services/beamio', () => ({
	unlockWalletVaultWithPasscode: jest.fn(),
	wipeLocalWalletForRestore: jest.fn(),
}))

describe('R-16 render: forgot-passcode by lock kind', () => {
	it('shows "Forgot passcode?" for the page lock (default)', () => {
		render(<PasscodeLockScreen onUnlocked={() => {}} />)
		expect(screen.getByText('Forgot passcode?')).toBeTruthy()
	})

	it('shows "Forgot passcode?" for the explicit page lock', () => {
		render(<PasscodeLockScreen lock="page" onUnlocked={() => {}} />)
		expect(screen.getByText('Forgot passcode?')).toBeTruthy()
	})

	it('hides "Forgot passcode?" for a native lock', () => {
		render(<PasscodeLockScreen lock="native" onUnlocked={() => {}} />)
		expect(screen.queryByText('Forgot passcode?')).toBeNull()
	})
})

describe('D: forgot passcode hands over to onboarding and deletes nothing', () => {
	beforeEach(() => {
		;(wipeLocalWalletForRestore as unknown as jest.Mock).mockReset()
	})

	it('the link calls onForgot once and touches no stored data', () => {
		const onForgot = jest.fn()
		render(<PasscodeLockScreen onUnlocked={() => {}} onForgot={onForgot} />)
		fireEvent.click(screen.getByRole('button', { name: 'Forgot passcode?' }))
		expect(onForgot).toHaveBeenCalledTimes(1)
		expect(wipeLocalWalletForRestore).not.toHaveBeenCalled()
	})

	it('no reset panel: no "Delete and re-import" button and no checkbox; the lock stays until the caller switches the page', () => {
		render(<PasscodeLockScreen onUnlocked={() => {}} onForgot={() => {}} />)
		fireEvent.click(screen.getByRole('button', { name: 'Forgot passcode?' }))
		expect(screen.queryByRole('button', { name: 'Delete and re-import' })).toBeNull()
		expect(screen.queryAllByRole('checkbox')).toHaveLength(0)
		expect(screen.getByLabelText('Passcode')).toBeTruthy()
	})
})
