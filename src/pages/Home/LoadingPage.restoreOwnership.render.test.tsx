/**
 * The real onboarding modal (LoadingPage, with the real restore page and the real handoff operation module) for a recovery-code submit.
 * Synthetic fixtures only: a public BIP-39 test phrase, a reserved .invalid host in the error text, no network, no device.
 * Covers: a failure whose text carries a URL (both the requireWalletRecover branch and the import branch) stays inside the form as the system text with the URL removed, plus the storage hint (P-POPUP 甲),
 * with no window.alert; an old operation that fails or succeeds after a newer operation started does nothing (no popup, no line, no Home, no Welcome);
 * a current success enters Home once; a double submit starts one restore; a browser success enters Home once and skips the Welcome step (P2 (b)),
 * and only when its write opened the page gate (H1): a closed gate enters no Home and shows the failure line.
 */
const nodeUtil = require('util')
Object.assign(globalThis, { TextEncoder: nodeUtil.TextEncoder, TextDecoder: nodeUtil.TextDecoder })
window.matchMedia = window.matchMedia || ((q: string) => ({ matches: false, media: q, onchange: null, addListener: () => undefined, removeListener: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false }) as unknown as MediaQueryList)
class ObserverStub { observe() {} unobserve() {} disconnect() {} }
Object.assign(window, { ResizeObserver: (window as any).ResizeObserver || ObserverStub, IntersectionObserver: (window as any).IntersectionObserver || ObserverStub })

import { act, fireEvent, render, screen, cleanup } from '@testing-library/react'
import { ethers } from 'ethers'

const mockCalls: { home: number; navigate: number } = { home: 0, navigate: 0 }
jest.mock('@/providers/DaemonProvider', () => {
	const noop = () => undefined
	return { useDaemonContext: () => new Proxy({ beamio: null, usdcbalance: '0', myAddress: '', darkModle: false, isInitialLoading: false } as any, { get: (t, k) => (k in t ? t[k as string] : noop) }) }
})
jest.mock('react-router-dom', () => ({ useNavigate: () => () => { mockCalls.navigate += 1 }, useLocation: () => ({ pathname: '/', search: '' }) }))
jest.mock('@/services/beamio', () => ({
	...jest.requireActual('@/services/beamio'),
	readWalletRecordForOnboardingGate: async () => null,
	onWalletEvent: () => () => undefined,
	checkBeamioAccountAPI: async () => true,
	getUserInfoLookup: async () => ({ status: 'network_error' }),
	restoreWithRedeemDetailed: jest.fn(),
	restoreWithUserPin: jest.fn(),
	persistAndVerifyLocalWallet: jest.fn(),
	// H1: the page write gate is open by default; a test closes it to check that no Home is entered.
	pageWriteGateStatus: jest.fn(() => ({ open: true })),
}))
jest.mock('./OnboardingWelcomeScreen', () => ({ __esModule: true, default: () => require('react').createElement('div', { 'data-testid': 'welcome-stub' }) }))
jest.mock('@/utils/ensureConetAa', () => ({ ensureConetAaForProfileAndPersist: async () => null }))
jest.mock('@/utils/cashTreesPushBind', () => ({ ensureNativePushBoundForWallet: () => undefined }))
jest.mock('@/utils/beamioWalletReadyEvent', () => ({ dispatchBeamioWalletReady: () => undefined }))
jest.mock('@/locale/beamioLocale', () => ({ ...jest.requireActual('@/locale/beamioLocale'), tu: (key: string) => key, useTu: () => ({ tu: (key: string) => key, locale: 'en' }) }))
const mockEmpty = () => new Proxy({ __esModule: true } as any, { get: (_t, k) => (k === '__esModule' ? true : k === 'then' ? undefined : () => undefined) })
jest.mock('@/services/chat', () => mockEmpty())
jest.mock('@/workers/appDaemon/client', () => mockEmpty())
jest.mock('@/workers/beamioTag/client', () => mockEmpty())
jest.mock('@/services/chatWorkerBridge', () => mockEmpty())
jest.mock('@/services/argon2WorkerBridge', () => mockEmpty())
jest.mock('@/services/chatMediaWorkerBridge', () => mockEmpty())
jest.mock('@/services/passcode/walletWrap', () => mockEmpty())
jest.mock('@/services/passcode/mnemonicCipherV3', () => mockEmpty())
jest.mock('@dicebear/core', () => ({ createAvatar: () => ({ toDataUri: () => '', toString: () => '' }) }))
jest.mock('@dicebear/collection', () => ({ funEmoji: {}, adventurer: {}, bottts: {} }))
jest.mock('openpgp', () => mockEmpty())
jest.mock('pdfjs-dist', () => mockEmpty())
jest.mock('pdfjs-dist/legacy/build/pdf', () => mockEmpty())

jest.setTimeout(30_000)

// Synthetic fixtures: a public BIP-39 test phrase and a reserved host. Not a real account, code or secret.
const PHRASE = 'test test test test test test test test test test test junk'
// jsdom's Uint8Array realm breaks ethers' phrase derivation; the handoff only needs the address, so it is pinned by a spy below.
const EOA = '0x' + 'a1'.repeat(20)
const CODE = 'a1B2c3D4e5F6g7H8i9J0kL'
const TAG = 'synthtag'
const KEY_FAILED = 'something_went_wrong_while_restoring_your_wallet'
const URL_ERROR = 'synthetic persist failure at https://synthetic.invalid/rpc'
// Each restored result carries its own tag: the handoff module keeps the last staged pending handoff for the process, and an identical one would be skipped.
let tagSeq = 0
const restoredTemp = (withPhrase = true) => ({
	...(withPhrase ? { mnemonicPhrase: PHRASE } : {}),
	profiles: [{ keyID: EOA, privateKeyArmor: '0x' + '11'.repeat(32), chats: [] }],
	beamio: { accountName: `${TAG}${++tagSeq}` },
})

// Lazy requires: the module mocks above reference helpers declared below, so the modules load after this file has run its declarations.
const beamio = () => require('@/services/beamio') as any
const beginHomeHandoffOperation = () => (require('@/services/homeBridgeHandoff') as any).beginHomeHandoffOperation()

const home = () => { mockCalls.home += 1 }
const settle = async (rounds = 4) => { for (let i = 0; i < rounds; i += 1) await act(async () => { await new Promise((r) => setTimeout(r, 60)) }) }
const deferred = <T,>() => {
	let resolve!: (v: T) => void
	let reject!: (e: unknown) => void
	const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
	return { promise, resolve, reject }
}

let alertSpy: jest.SpyInstance
let walletSpy: jest.SpyInstance
beforeEach(() => {
	walletSpy = jest.spyOn(ethers.Wallet, 'fromPhrase').mockReturnValue({ address: EOA } as any)
	mockCalls.home = 0
	mockCalls.navigate = 0
	;(beamio().pageWriteGateStatus as jest.Mock).mockReturnValue({ open: true })
	;(beamio().restoreWithRedeemDetailed as jest.Mock).mockReset()
	;(beamio().persistAndVerifyLocalWallet as jest.Mock).mockReset().mockImplementation(async () => restoredTemp())
	alertSpy = jest.spyOn(window, 'alert').mockImplementation(() => undefined)
})
afterEach(() => {
	walletSpy.mockRestore()
	alertSpy.mockRestore()
	cleanup()
})

async function mountRestore(requireWalletRecover: boolean) {
	const Modal = require('./LoadingPage').default
	render(<Modal home={home} bootResolved bootCoNETData={null} requireWalletRecover={requireWalletRecover} openRestoreFromHold onRestoreFromHoldClose={() => undefined} />)
	await settle()
	const useRecovery = screen.getAllByRole('button', { name: 'use_recovery_code' })[0]
	await act(async () => { fireEvent.click(useRecovery) })
	await settle(1)
}
/** Submits the recovery code; returns without waiting, so a test can hold the restore open. */
async function submitCode() {
	const box = screen.getByPlaceholderText('enter_or_paste_your_code') as HTMLInputElement
	fireEvent.change(box, { target: { value: CODE } })
	const form = box.closest('form') as HTMLFormElement
	await act(async () => { fireEvent.submit(form) })
}
const bodyText = () => document.body.textContent || ''

describe('restore window, real onboarding modal: failures stay on the form', () => {
	it('requireWalletRecover branch: a failure whose text carries a URL shows the system text without the URL and the storage hint, no window.alert, no Home', async () => {
		;(beamio().restoreWithRedeemDetailed as jest.Mock).mockResolvedValue({ kind: 'ok', temp: restoredTemp() })
		;(beamio().persistAndVerifyLocalWallet as jest.Mock).mockRejectedValue(new Error(URL_ERROR))
		await mountRestore(true)
		await submitCode()
		await settle()
		expect(screen.queryAllByText(KEY_FAILED)).toHaveLength(0)
		expect(bodyText()).toContain('synthetic persist failure at')
		expect(bodyText()).toContain('restore_storage_full_hint')
		expect(alertSpy).not.toHaveBeenCalled()
		expect(bodyText()).not.toContain('synthetic.invalid')
		expect(bodyText()).not.toContain(URL_ERROR)
		expect(mockCalls.home).toBe(0)
	})

	it('import branch: a failure whose text carries a URL shows the system text without the URL and the storage hint, no window.alert, no Welcome, no Home', async () => {
		;(beamio().restoreWithRedeemDetailed as jest.Mock).mockResolvedValue({ kind: 'ok', temp: restoredTemp() })
		;(beamio().persistAndVerifyLocalWallet as jest.Mock).mockRejectedValue(new Error(URL_ERROR))
		await mountRestore(false)
		await submitCode()
		await settle()
		expect(screen.queryAllByText(KEY_FAILED)).toHaveLength(0)
		expect(bodyText()).toContain('synthetic persist failure at')
		expect(bodyText()).toContain('restore_storage_full_hint')
		expect(alertSpy).not.toHaveBeenCalled()
		expect(bodyText()).not.toContain('synthetic.invalid')
		expect(mockCalls.home).toBe(0)
	})

	it('a restored result with no plaintext mnemonic shows the fixed line, no window.alert, no Home', async () => {
		;(beamio().restoreWithRedeemDetailed as jest.Mock).mockResolvedValue({ kind: 'ok', temp: restoredTemp(false) })
		await mountRestore(true)
		await submitCode()
		await settle()
		expect(screen.getAllByText(KEY_FAILED).length).toBeGreaterThan(0)
		expect(alertSpy).not.toHaveBeenCalled()
		expect(beamio().persistAndVerifyLocalWallet).not.toHaveBeenCalled()
		expect(mockCalls.home).toBe(0)
	})
})

describe('restore window, real onboarding modal: an old operation does nothing', () => {
	it('an old operation that fails after a newer operation started: no popup, no line, no Home', async () => {
		;(beamio().restoreWithRedeemDetailed as jest.Mock).mockResolvedValue({ kind: 'ok', temp: restoredTemp() })
		const held = deferred<unknown>()
		;(beamio().persistAndVerifyLocalWallet as jest.Mock).mockReturnValue(held.promise)
		await mountRestore(true)
		await submitCode()
		await settle(1)
		beginHomeHandoffOperation() // a newer user action replaces the form's operation
		held.reject(new Error(URL_ERROR))
		await settle()
		expect(alertSpy).not.toHaveBeenCalled()
		expect(screen.queryAllByText(KEY_FAILED)).toHaveLength(0)
		expect(bodyText()).not.toContain('home_handoff_operation_superseded')
		expect(bodyText()).not.toContain('synthetic.invalid')
		expect(mockCalls.home).toBe(0)
	})

	it('an old operation that completes after a newer operation started: no Home, no popup', async () => {
		;(beamio().restoreWithRedeemDetailed as jest.Mock).mockResolvedValue({ kind: 'ok', temp: restoredTemp() })
		const held = deferred<unknown>()
		;(beamio().persistAndVerifyLocalWallet as jest.Mock).mockReturnValue(held.promise)
		await mountRestore(true)
		await submitCode()
		await settle(1)
		beginHomeHandoffOperation()
		held.resolve(restoredTemp())
		await settle()
		expect(alertSpy).not.toHaveBeenCalled()
		expect(screen.queryAllByText(KEY_FAILED)).toHaveLength(0)
		expect(mockCalls.home).toBe(0)
	})
})

describe('restore window, real onboarding modal: Home only for the current operation, once', () => {
	it('a current success enters Home exactly once, with no popup', async () => {
		;(beamio().restoreWithRedeemDetailed as jest.Mock).mockResolvedValue({ kind: 'ok', temp: restoredTemp() })
		await mountRestore(true)
		await submitCode()
		await settle()
		expect(mockCalls.home).toBe(1)
		expect(alertSpy).not.toHaveBeenCalled()
		expect(screen.queryAllByText(KEY_FAILED)).toHaveLength(0)
	})

	it('an import-branch success enters Home once and skips the Welcome step (browser, P2 (b)), with no popup or failure line', async () => {
		;(beamio().restoreWithRedeemDetailed as jest.Mock).mockResolvedValue({ kind: 'ok', temp: restoredTemp() })
		await mountRestore(false)
		await submitCode()
		await settle()
		expect(screen.queryByTestId('welcome-stub')).toBeNull()
		expect(mockCalls.home).toBe(1)
		expect(alertSpy).not.toHaveBeenCalled()
		expect(screen.queryAllByText(KEY_FAILED)).toHaveLength(0)
	})

	it('a browser restore whose write did not open the page gate enters no Home and shows the failure line, no popup', async () => {
		;(beamio().restoreWithRedeemDetailed as jest.Mock).mockResolvedValue({ kind: 'ok', temp: restoredTemp() })
		;(beamio().pageWriteGateStatus as jest.Mock).mockReturnValue({ open: false })
		await mountRestore(false)
		await submitCode()
		await settle()
		expect(mockCalls.home).toBe(0)
		expect(alertSpy).not.toHaveBeenCalled()
		expect(bodyText()).toContain(KEY_FAILED)
	})

	it('a restore whose save returns without staging (no tag, no local record) enters no Home and writes nothing', async () => {
		const noBeamio = { ...restoredTemp(), beamio: undefined }
		;(beamio().restoreWithRedeemDetailed as jest.Mock).mockResolvedValue({ kind: 'ok', temp: noBeamio })
		await mountRestore(true)
		await submitCode()
		await settle()
		expect(beamio().persistAndVerifyLocalWallet).not.toHaveBeenCalled()
		expect(mockCalls.home).toBe(0)
		expect(alertSpy).not.toHaveBeenCalled()
		expect(screen.queryAllByText(KEY_FAILED)).toHaveLength(0)
	})

	it('a double submit in one tick starts one restore and enters Home once', async () => {
		;(beamio().restoreWithRedeemDetailed as jest.Mock).mockResolvedValue({ kind: 'ok', temp: restoredTemp() })
		await mountRestore(true)
		const box = screen.getByPlaceholderText('enter_or_paste_your_code') as HTMLInputElement
		fireEvent.change(box, { target: { value: CODE } })
		const form = box.closest('form') as HTMLFormElement
		await act(async () => {
			fireEvent.submit(form)
			fireEvent.submit(form)
		})
		await settle()
		expect(beamio().restoreWithRedeemDetailed).toHaveBeenCalledTimes(1)
		expect(mockCalls.home).toBe(1)
		expect(alertSpy).not.toHaveBeenCalled()
	})
})
