/**
 * Restore window after a recovery-code / password submit (synthetic fixtures only, no network).
 * Covers: success hands one result to onRestore; a real failure stays on the form line (no window.alert);
 * a duplicate submit starts one restore; a result that returns after the form is gone is still handed to onRestore once (baseline).
 */
const nodeUtil = require('util')
Object.assign(globalThis, { TextEncoder: nodeUtil.TextEncoder, TextDecoder: nodeUtil.TextDecoder })
window.matchMedia = window.matchMedia || ((q: string) => ({ matches: false, media: q, onchange: null, addListener: () => undefined, removeListener: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false }) as unknown as MediaQueryList)
;(globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver = (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver || class { observe() {} unobserve() {} disconnect() {} }

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { restoreWithRedeemDetailed, restoreWithUserPin } from '@/services/beamio'

jest.mock('@/locale/beamioLocale', () => ({
	...jest.requireActual('@/locale/beamioLocale'),
	tu: (key: string) => key,
	useTu: () => ({ tu: (key: string) => key, locale: 'en' }),
}))
jest.mock('@/services/beamio', () => ({
	onWalletEvent: () => () => undefined,
	restoreWithRedeemDetailed: jest.fn(),
	restoreWithUserPin: jest.fn(),
}))
jest.mock('@/services/nativeRecovery', () => ({
	isTopFrameForRecovery: () => true,
	isTrustedRecoveryOrigin: () => true,
}))
jest.mock('@/services/argon2WorkerBridge', () => ({ warmArgon2Worker: jest.fn() }))
jest.mock('@/services/shellContext', () => ({ isShellContext: () => true }))
jest.mock('@/utils/cashTreesNativeNfc', () => ({ getCashTreesNativeNfcBridge: () => null, getCashTreesNativeNfcHost: () => 'android' }))
jest.mock('./RecoveryQrScanPanel', () => () => null)
jest.mock('./VerraFloatingNavChrome', () => ({ VerraFloatingNavChrome: () => null }))

const RestoreWalletUnifiedScreen = require('./RestoreWalletUnifiedScreen').default

// Synthetic fixtures: not a real code, password or mnemonic.
const CODE = 'a1B2c3D4e5F6g7H8i9J0kL'
const PASSWORD = 'synthetic-Passw0rd'
const TAG = 'synthtag'
const PHRASE = 'synthetic fixture words only'
const KEY_FAILED = 'something_went_wrong_while_restoring_your_wallet'
// J54 shell line: the system text, then the fixed line, so the fixed line is matched as a part of the element text.
const KEY_FAILED_RE = /something_went_wrong_while_restoring_your_wallet/

const restored = () => ({ mnemonicPhrase: PHRASE, beamio: { accountName: TAG }, profiles: [{ keyID: '0x0', privateKeyArmor: 'armor' }] })

const mountScreen = async (onRestore: jest.Mock) => {
	const utils = render(<RestoreWalletUnifiedScreen onClose={jest.fn()} onRestore={onRestore} />)
	await waitFor(() => expect(screen.getByPlaceholderText('yourtag')).toBeTruthy())
	return utils
}
const goRecovery = () => fireEvent.click(screen.getAllByRole('button', { name: 'use_recovery_code' })[0])
const codeBox = () => screen.getByPlaceholderText('enter_or_paste_your_code') as HTMLInputElement
const fillCode = () => fireEvent.change(codeBox(), { target: { value: CODE } })
const submitRecoveryForm = async () => {
	await act(async () => {
		fireEvent.submit(codeBox().closest('form') as HTMLFormElement)
	})
}
const fillLogin = () => {
	fireEvent.change(screen.getByPlaceholderText('yourtag'), { target: { value: TAG } })
	fireEvent.change(screen.getByPlaceholderText('••••••••••••'), { target: { value: PASSWORD } })
}
const submitLoginForm = async () => {
	await act(async () => {
		fireEvent.submit(screen.getByPlaceholderText('yourtag').closest('form') as HTMLFormElement)
	})
}

let alertSpy: jest.SpyInstance
beforeEach(() => {
	;(restoreWithRedeemDetailed as jest.Mock).mockReset()
	;(restoreWithUserPin as jest.Mock).mockReset()
	alertSpy = jest.spyOn(window, 'alert').mockImplementation(() => undefined)
})
afterEach(() => {
	alertSpy.mockRestore()
})

describe('restore window: success', () => {
	it('recovery code success hands one result to onRestore, with no window.alert and no failure line', async () => {
		;(restoreWithRedeemDetailed as jest.Mock).mockResolvedValue({ kind: 'ok', temp: restored() })
		const onRestore = jest.fn().mockResolvedValue(undefined)
		await mountScreen(onRestore)
		goRecovery()
		fillCode()
		await submitRecoveryForm()
		await waitFor(() => expect(onRestore).toHaveBeenCalledTimes(1))
		expect(alertSpy).not.toHaveBeenCalled()
		expect(screen.queryAllByText(KEY_FAILED)).toHaveLength(0)
	})
})

describe('restore window: a real failure stays on the form', () => {
	it('onRestore rejects: the failure line shows inside the recovery form, no window.alert, the form stays', async () => {
		;(restoreWithRedeemDetailed as jest.Mock).mockResolvedValue({ kind: 'ok', temp: restored() })
		const onRestore = jest.fn().mockRejectedValue(new Error('synthetic init failure'))
		await mountScreen(onRestore)
		goRecovery()
		fillCode()
		await submitRecoveryForm()
		await waitFor(() => expect(screen.getAllByText(KEY_FAILED_RE).length).toBeGreaterThan(0))
		expect(alertSpy).not.toHaveBeenCalled()
		expect(codeBox()).toBeTruthy()
		expect(onRestore).toHaveBeenCalledTimes(1)
	})

	it('a rejection whose message carries a URL shows only the fixed failure line, never the URL, and no window.alert', async () => {
		;(restoreWithRedeemDetailed as jest.Mock).mockResolvedValue({ kind: 'ok', temp: restored() })
		const onRestore = jest.fn().mockRejectedValue(new Error('synthetic failure at https://synthetic.invalid/path?x=1'))
		await mountScreen(onRestore)
		goRecovery()
		fillCode()
		await submitRecoveryForm()
		await waitFor(() => expect(screen.getAllByText(KEY_FAILED_RE).length).toBeGreaterThan(0))
		expect(document.body.textContent ?? '').not.toContain('synthetic.invalid')
		expect(alertSpy).not.toHaveBeenCalled()
	})

	it('after a failure the user can submit again: the retry runs and reaches onRestore', async () => {
		;(restoreWithRedeemDetailed as jest.Mock).mockResolvedValue({ kind: 'ok', temp: restored() })
		const onRestore = jest
			.fn()
			.mockRejectedValueOnce(new Error('synthetic init failure'))
			.mockResolvedValueOnce(undefined)
		await mountScreen(onRestore)
		goRecovery()
		fillCode()
		await submitRecoveryForm()
		await waitFor(() => expect(screen.getAllByText(KEY_FAILED_RE).length).toBeGreaterThan(0))
		await submitRecoveryForm()
		await waitFor(() => expect(onRestore).toHaveBeenCalledTimes(2))
		expect(restoreWithRedeemDetailed).toHaveBeenCalledTimes(2)
		expect(alertSpy).not.toHaveBeenCalled()
	})
})

describe('restore window: duplicate and late callbacks', () => {
	it('two submits in the same tick start one restore and hand one result to onRestore', async () => {
		;(restoreWithRedeemDetailed as jest.Mock).mockResolvedValue({ kind: 'ok', temp: restored() })
		const onRestore = jest.fn().mockResolvedValue(undefined)
		await mountScreen(onRestore)
		goRecovery()
		fillCode()
		const form = codeBox().closest('form') as HTMLFormElement
		await act(async () => {
			fireEvent.submit(form)
			fireEvent.submit(form)
		})
		await waitFor(() => expect(onRestore).toHaveBeenCalledTimes(1))
		expect(restoreWithRedeemDetailed).toHaveBeenCalledTimes(1)
		expect(alertSpy).not.toHaveBeenCalled()
	})

	it('a result that returns after the form is unmounted is still handed to onRestore once, as in the baseline', async () => {
		let resolveRestore: (v: unknown) => void = () => undefined
		;(restoreWithRedeemDetailed as jest.Mock).mockReturnValue(
			new Promise((resolve) => {
				resolveRestore = resolve
			}),
		)
		const onRestore = jest.fn().mockResolvedValue(undefined)
		const { unmount } = await mountScreen(onRestore)
		goRecovery()
		fillCode()
		await submitRecoveryForm()
		unmount()
		await act(async () => {
			resolveRestore({ kind: 'ok', temp: restored() })
			await Promise.resolve()
		})
		expect(onRestore).toHaveBeenCalledTimes(1)
		expect(alertSpy).not.toHaveBeenCalled()
	})

	it('login path: two submits in the same tick run one password restore', async () => {
		;(restoreWithUserPin as jest.Mock).mockResolvedValue(restored())
		const onRestore = jest.fn().mockResolvedValue(undefined)
		await mountScreen(onRestore)
		fillLogin()
		const form = screen.getByPlaceholderText('yourtag').closest('form') as HTMLFormElement
		await act(async () => {
			fireEvent.submit(form)
			fireEvent.submit(form)
		})
		await waitFor(() => expect(onRestore).toHaveBeenCalledTimes(1))
		expect(restoreWithUserPin).toHaveBeenCalledTimes(1)
		expect(alertSpy).not.toHaveBeenCalled()
	})
})
