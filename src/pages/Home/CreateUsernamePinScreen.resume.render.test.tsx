/**
 * Resume entry uses the same PWA create handler. These tests cover only behavior that the current page owns;
 * gate identity and persistent pending-tag rules are covered by their own service/gate suites.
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
const walletEoa = require('@/services/walletEoaAddress')

const TAG = 'synthtag01'
const PASSWORD = 'Abcdefg1x'
const CODE = 'Synthetic-Recover-Code'
const EOA = `0x${'1'.repeat(40)}`
const CREATED = { qrCode: 'data:image/png;base64,SYNTHETIC', recoverCode: CODE, temp: { profiles: [{ keyID: EOA }] } }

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
const fill = async (props: { resumeEoa?: string; resumeTag?: string; reuseExistingKey?: boolean } = {}) => {
	const close = jest.fn()
	render(<CreateUsernamePinScreen close={close} resumeEoa={props.resumeEoa} resumeTag={props.resumeTag} reuseExistingKey={props.reuseExistingKey ?? false} />)
	if (!props.resumeTag) fireEvent.change(tagInput(), { target: { value: `@${TAG}` } })
	fireEvent.change(document.getElementById('create-wallet-password') as HTMLInputElement, { target: { value: PASSWORD } })
	fireEvent.click(screen.getByRole('checkbox'))
	fireEvent.blur(tagInput())
	await waitFor(() => expect(next().disabled).toBe(false), { timeout: 5000 })
	return close
}
const submit = async () => act(async () => { fireEvent.click(next()) })

describe('resumed PWA create', () => {
	it('keeps the gate-provided name locked and sends it unchanged through createRecover', async () => {
		beamio.createRecover.mockResolvedValue(CREATED)
		const close = await fill({ resumeEoa: EOA, resumeTag: `@@${TAG}` })
		expect(tagInput().readOnly).toBe(true)
		expect(tagInput().value).toBe(TAG)
		expect(beamio.checkBeamioAccountAPI).not.toHaveBeenCalled()

		await submit()
		await waitFor(() => expect(close).toHaveBeenCalledTimes(1), { timeout: 5000 })
		expect(beamio.createRecover).toHaveBeenCalledTimes(1)
		expect(beamio.createRecover).toHaveBeenCalledWith(TAG, PASSWORD, { mustReuseKey: false })
		expect(close).toHaveBeenCalledWith({ qrDataUrl: CREATED.qrCode, pin: PASSWORD, passcode: CODE, temp: CREATED.temp, beamioTag: TAG })
		expect(nativeRecovery.nativeAccountCreateOpen).not.toHaveBeenCalled()
		expect(shellPageCreate.sendAccountCreateRegister).not.toHaveBeenCalled()
	})

	it('a failed resumed create does not unlock or change the name, and retry uses the same tag', async () => {
		beamio.createRecover.mockResolvedValueOnce(null).mockResolvedValueOnce(CREATED)
		const close = await fill({ resumeEoa: EOA, resumeTag: TAG })
		await submit()
		expect(await screen.findByText('network_error_try_again')).toBeTruthy()
		expect(close).not.toHaveBeenCalled()
		expect(tagInput().readOnly).toBe(true)
		expect(tagInput().value).toBe(TAG)
		await waitFor(() => expect(next().disabled).toBe(false), { timeout: 5000 })

		await submit()
		await waitFor(() => expect(close).toHaveBeenCalledTimes(1), { timeout: 5000 })
		expect(beamio.createRecover).toHaveBeenCalledTimes(2)
		expect(beamio.createRecover.mock.calls.map((call: unknown[]) => call[0])).toEqual([TAG, TAG])
		expect(nativeRecovery.nativeAccountCreateOpen).not.toHaveBeenCalled()
	})

	it('passes the existing-key requirement through the active create call', async () => {
		beamio.createRecover.mockResolvedValue(CREATED)
		const close = await fill({ reuseExistingKey: true })
		await submit()
		await waitFor(() => expect(close).toHaveBeenCalledTimes(1), { timeout: 5000 })
		expect(beamio.createRecover).toHaveBeenCalledTimes(1)
		expect(beamio.createRecover).toHaveBeenCalledWith(TAG, PASSWORD, { mustReuseKey: true })
	})
})
