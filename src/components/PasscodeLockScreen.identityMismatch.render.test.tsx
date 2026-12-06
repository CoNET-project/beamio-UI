/**
 * Render wiring: the vault unlock reports the account identity (keyID, envelope, derived address). A mismatch goes to the existing
 * 'mismatch' outcome (onNativeMismatch) and never to onUnlocked; a match still unlocks. Only the vault facade is stubbed.
 */
import { fireEvent, render, waitFor } from '@testing-library/react'
import PasscodeLockScreen from './PasscodeLockScreen'
import { unlockWalletVaultWithPasscode } from '../services/beamio'

jest.mock('../services/beamio', () => ({
	unlockWalletVaultWithPasscode: jest.fn(),
	readPageCipherEnvelope: jest.fn(async () => null),
	wipeLocalWalletForRestore: jest.fn(),
}))

const mocked = unlockWalletVaultWithPasscode as unknown as jest.Mock

function enterAndSubmit(container: HTMLElement) {
	const input = container.querySelector('input[type="password"]') as HTMLInputElement
	fireEvent.change(input, { target: { value: '123456' } })
	const form = container.querySelector('form') as HTMLFormElement
	fireEvent.submit(form)
}

describe('PasscodeLockScreen: the vault identity outcome', () => {
	beforeEach(() => {
		mocked.mockReset()
	})

	it('a mismatch from the vault goes to onNativeMismatch and never to onUnlocked', async () => {
		mocked.mockResolvedValue({ ok: true, identity: 'mismatch' })
		const onUnlocked = jest.fn()
		const onNativeMismatch = jest.fn()
		const { container } = render(<PasscodeLockScreen onUnlocked={onUnlocked} onNativeMismatch={onNativeMismatch} />)
		enterAndSubmit(container)
		await waitFor(() => expect(onNativeMismatch).toHaveBeenCalledTimes(1))
		expect(mocked).toHaveBeenCalledWith('123456')
		expect(onUnlocked).not.toHaveBeenCalled()
	})

	it('control: a match from the vault unlocks (onUnlocked), no mismatch', async () => {
		mocked.mockResolvedValue({ ok: true, identity: 'match' })
		const onUnlocked = jest.fn()
		const onNativeMismatch = jest.fn()
		const { container } = render(<PasscodeLockScreen onUnlocked={onUnlocked} onNativeMismatch={onNativeMismatch} />)
		enterAndSubmit(container)
		await waitFor(() => expect(onUnlocked).toHaveBeenCalledTimes(1))
		expect(onNativeMismatch).not.toHaveBeenCalled()
	})
})
