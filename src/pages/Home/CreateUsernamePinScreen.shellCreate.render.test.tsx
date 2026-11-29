/**
 * The shell and browser share the PWA create flow. The page is real; only service/environment boundaries are stubbed.
 * Synthetic values only. No native bridge or external request is made.
 */
const nodeUtil = require('util')
Object.assign(globalThis, { TextEncoder: nodeUtil.TextEncoder, TextDecoder: nodeUtil.TextDecoder })
window.matchMedia = window.matchMedia || ((q: string) => ({ matches: false, media: q, onchange: null, addListener: () => undefined, removeListener: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false })) as never
;(globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver = (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver || class { observe() {} unobserve() {} disconnect() {} }

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'

jest.mock('@/locale/beamioLocale', () => ({ ...jest.requireActual('@/locale/beamioLocale'), tu: (key: string) => key, useTu: () => ({ tu: (key: string) => key, locale: 'en' }) }))
jest.mock('@/services/beamio', () => ({
	checkBeamioAccountAPI: jest.fn(async () => true),
	createRecover: jest.fn(),
	LocalCreateError: class extends Error {},
	CreateRemoteError: class extends Error {},
	getUserInfoLookup: jest.fn(),
	registrationStateVia: jest.fn(),
	postAddUserPayload: jest.fn(),
	registryHasAccount: jest.fn(),
}))
jest.mock('@/services/nativeRecovery', () => ({ nativeAccountCreateOpen: jest.fn(), onNativeAccountCreateResult: jest.fn(), queryNativeWalletStatusForPreCheck: jest.fn() }))
jest.mock('@/services/walletEoaAddress', () => ({ readWalletEoaAddress: jest.fn(async () => ({ kind: 'refused', code: 'not_ready' })) }))
jest.mock('@/services/shellPageCreate', () => ({ hasPageCreate: jest.fn(), sendAccountCreateRegister: jest.fn(), setSecureScreen: jest.fn() }))
jest.mock('@/services/nativeIdentityProbeRetry', () => ({ requestNativeIdentityRetry: jest.fn() }))
jest.mock('@/services/nativeWallet', () => ({ notifyNativeWalletReady: jest.fn(), reachNativeWallet: jest.fn(), rememberNativeEoa: jest.fn() }))
jest.mock('@/services/nativeWalletEstablished', () => ({ announceNativeWalletEstablished: jest.fn() }))
jest.mock('@/services/nativeFlowPending', () => ({ announceNativeFlowPending: jest.fn() }))
jest.mock('@/services/shellChatCapability', () => ({ ensureShellChatState: jest.fn() }))
jest.mock('@/services/shellContext', () => ({ isShellContext: () => true }))
jest.mock('@/services/argon2WorkerBridge', () => ({ warmArgon2Worker: jest.fn() }))
jest.mock('@/utils/cashTreesNativePwaLog', () => ({ publishNativePwaLog: jest.fn() }))
jest.mock('./RecoveryQRScreen', () => ({ getActivatingSteps: () => [] }))
jest.mock('./VerraFloatingNavChrome', () => ({ VerraFloatingNavChrome: () => null }))
jest.mock('@/components/IpfsImg', () => ({ IpfsImg: () => null }))
jest.mock('@/components/InvitedByIntroducerChip', () => ({ InvitedByIntroducerChip: () => null }))

const CreateUsernamePinScreen = require('./CreateUsernamePinScreen').default
const beamio = require('@/services/beamio')
const nativeRecovery = require('@/services/nativeRecovery')
const shellPageCreate = require('@/services/shellPageCreate')
const shellChat = require('@/services/shellChatCapability')
const walletEoa = require('@/services/walletEoaAddress')

const TAG = 'synthtag01'
const PASSWORD = 'Abcdefg1x'
const CODE = 'Synthetic-Recover-Code'
const CREATED = { qrCode: 'data:image/png;base64,SYNTHETIC', recoverCode: CODE, temp: { profiles: [{ keyID: `0x${'1'.repeat(40)}` }] } }

beforeEach(() => {
	jest.clearAllMocks()
	localStorage.clear()
	sessionStorage.clear()
	beamio.checkBeamioAccountAPI.mockResolvedValue(true)
	beamio.createRecover.mockReset()
	walletEoa.readWalletEoaAddress.mockResolvedValue({ kind: 'refused', code: 'not_ready' })
})

const tagInput = () => document.getElementById('create-beamio-tag-input') as HTMLInputElement
const next = () => screen.getByText('next').closest('button') as HTMLButtonElement
const fill = async (close: jest.Mock, options: { tag?: string; reuseExistingKey?: boolean } = {}) => {
	render(<CreateUsernamePinScreen close={close} reuseExistingKey={options.reuseExistingKey ?? false} />)
	fireEvent.change(tagInput(), { target: { value: options.tag ?? TAG } })
	fireEvent.change(document.getElementById('create-wallet-password') as HTMLInputElement, { target: { value: PASSWORD } })
	fireEvent.click(screen.getByRole('checkbox'))
	fireEvent.blur(tagInput())
	await waitFor(() => expect(next().disabled).toBe(false), { timeout: 5000 })
}
const submit = async () => act(async () => { fireEvent.click(next()) })

describe('PWA-owned create in the shell', () => {
	it('uses one createRecover call and hands its result to the parent with the current callback shape', async () => {
		beamio.createRecover.mockResolvedValue(CREATED)
		const close = jest.fn()
		await fill(close, { tag: '@@@synthtag01' })
		await submit()
		await waitFor(() => expect(close).toHaveBeenCalledTimes(1), { timeout: 5000 })

		expect(beamio.createRecover).toHaveBeenCalledTimes(1)
		expect(beamio.createRecover).toHaveBeenCalledWith(TAG, PASSWORD, { mustReuseKey: false })
		expect(close).toHaveBeenCalledWith({ qrDataUrl: CREATED.qrCode, pin: PASSWORD, passcode: CODE, temp: CREATED.temp, beamioTag: TAG })
		expect(nativeRecovery.nativeAccountCreateOpen).not.toHaveBeenCalled()
		expect(shellPageCreate.sendAccountCreateRegister).not.toHaveBeenCalled()
		expect(shellPageCreate.setSecureScreen).not.toHaveBeenCalled()
		expect(shellChat.ensureShellChatState).not.toHaveBeenCalled()
	})

	it('a failed create stays on the form, can be retried, and only closes after the retry succeeds', async () => {
		beamio.createRecover.mockResolvedValueOnce(null).mockResolvedValueOnce(CREATED)
		const close = jest.fn()
		await fill(close)
		await submit()
		expect(await screen.findByText('network_error_try_again')).toBeTruthy()
		expect(close).not.toHaveBeenCalled()
		await waitFor(() => expect(next().disabled).toBe(false), { timeout: 5000 })

		await submit()
		await waitFor(() => expect(close).toHaveBeenCalledTimes(1), { timeout: 5000 })
		expect(beamio.createRecover).toHaveBeenCalledTimes(2)
		expect(beamio.createRecover.mock.calls[1]).toEqual([TAG, PASSWORD, { mustReuseKey: false }])
		expect(close.mock.calls[0][0]).toMatchObject({ beamioTag: TAG, passcode: CODE })
		expect(nativeRecovery.nativeAccountCreateOpen).not.toHaveBeenCalled()
	})

	it('the password and recovery code are not copied to logs or page storage', async () => {
		beamio.createRecover.mockResolvedValue(CREATED)
		const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => jest.spyOn(console, m).mockImplementation(() => undefined))
		const { publishNativePwaLog } = jest.requireMock('@/utils/cashTreesNativePwaLog') as { publishNativePwaLog: jest.Mock }
		const close = jest.fn()
		try {
			await fill(close)
			await submit()
			await waitFor(() => expect(close).toHaveBeenCalledTimes(1), { timeout: 5000 })
			const output = JSON.stringify([...spies.flatMap((spy) => spy.mock.calls), ...publishNativePwaLog.mock.calls])
			expect(output).not.toContain(PASSWORD)
			expect(output).not.toContain(CODE)
			for (const store of [localStorage, sessionStorage]) {
				for (let i = 0; i < store.length; i++) {
					expect(`${store.key(i)}=${store.getItem(store.key(i) as string)}`).not.toContain(PASSWORD)
					expect(`${store.key(i)}=${store.getItem(store.key(i) as string)}`).not.toContain(CODE)
				}
			}
		} finally {
			spies.forEach((spy) => spy.mockRestore())
		}
	})
})
