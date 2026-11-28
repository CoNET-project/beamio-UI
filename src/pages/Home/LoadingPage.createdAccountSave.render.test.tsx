/**
 * The real onboarding modal: every save of a newly created account (after the recovery code page, and at "enter home") runs inside the restore write window,
 * so a first save that failed during the create still makes the saved wallet the active one on the later save. The three sub pages are stand-ins here;
 * the window is observed through the modal's own onRestoreWriteStart / onRestoreWriteEnd.
 */
const nodeUtil = require('util')
Object.assign(globalThis, { TextEncoder: nodeUtil.TextEncoder, TextDecoder: nodeUtil.TextDecoder })
window.matchMedia = window.matchMedia || ((q: string) => ({ matches: false, media: q, onchange: null, addListener: () => undefined, removeListener: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false }) as unknown as MediaQueryList)
class ObserverStub { observe() {} unobserve() {} disconnect() {} }
Object.assign(window, { ResizeObserver: (window as any).ResizeObserver || ObserverStub, IntersectionObserver: (window as any).IntersectionObserver || ObserverStub })

import React from 'react'
import { render, screen, act, fireEvent, cleanup } from '@testing-library/react'

const mockCalls: { createRecover: unknown[][]; home: number; navigate: number } = { createRecover: [], home: 0, navigate: 0 }
const mockWindow = { open: false, persists: [] as boolean[], ends: [] as boolean[], lookup: 'network_error' }
let mockRecord: any = null
jest.mock('@/providers/DaemonProvider', () => {
	const noop = () => undefined
	return { useDaemonContext: () => new Proxy({ beamio: null, usdcbalance: '0', myAddress: '', darkModle: false, isInitialLoading: false } as any, { get: (t, k) => (k in t ? t[k as string] : noop) }) }
})
jest.mock('react-router-dom', () => ({ useNavigate: () => () => { mockCalls.navigate += 1 }, useLocation: () => ({ pathname: '/', search: '' }) }))
jest.mock('@/services/beamio', () => ({
	...jest.requireActual('@/services/beamio'),
	readWalletRecordForOnboardingGate: async () => mockRecord,
	onWalletEvent: () => () => undefined,
	checkBeamioAccountAPI: async () => true,
	persistAndVerifyLocalWallet: async () => { mockWindow.persists.push(mockWindow.open); return {} },
	getUserInfoLookup: async () => ({ status: mockWindow.lookup, info: { accountName: 'synthbob' } }),
}))
jest.mock('./CreateUsernamePinScreen', () => ({ __esModule: true, default: (p: any) => <button onClick={() => p.close({ qrDataUrl: 'qr', pin: 'p', passcode: 'code', beamioTag: 'synthbob', temp: { mnemonicPhrase: 'synthetic words', profiles: [{ keyID: '0x' + 'b2'.repeat(20) }], beamio: {} } })}>stub-created</button> }))
jest.mock('./RecoveryQRScreen', () => ({ __esModule: true, default: (p: any) => <button onClick={() => void p.close()}>stub-saved-code</button> }))
jest.mock('./RestoreWalletUnifiedScreen', () => ({ __esModule: true, default: (p: any) => <button onClick={() => void p.onRestore({ beamioTag: 'synthbob', temp: { mnemonicPhrase: 'synthetic words', profiles: [{ keyID: '0x' + 'b2'.repeat(20) }], beamio: {} } })}>stub-restore-ok</button> }))
jest.mock('./OnboardingWelcomeScreen', () => ({ __esModule: true, default: (p: any) => <button onClick={p.onEnterHome}>stub-enter-home</button> }))
jest.mock('@/utils/ensureConetAa', () => ({ ensureConetAaForProfileAndPersist: async () => '' }))
jest.mock('@/utils/cashTreesPushBind', () => mockEmpty())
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
const settle = async (rounds = 5) => { for (let i = 0; i < rounds; i += 1) await act(async () => { await new Promise((r) => setTimeout(r, 120)) }) }
const press = async (text: string) => { await act(async () => { fireEvent.click(screen.getByText(text)) }); await settle() }

afterEach(() => cleanup())

it('the save made while a redeem link is being claimed runs inside the restore write window', async () => {
	const cards = require('@/services/BeamioCard')
	jest.spyOn(cards, 'getRedeemDetailsForDisplay').mockImplementation(async () => ({ pointsHuman: '1', ptsPer1Currency: '1', currency: 'CAD', status: 'pending' }) as never)
	jest.spyOn(cards, 'postCardRedeem').mockImplementation(async () => ({ success: false }) as never)
	jest.spyOn(cards, 'getAAAccount').mockImplementation(async () => '' as never)
	const Modal = require('./LoadingPage').default
	mockWindow.open = false
	mockWindow.persists.length = 0
	mockWindow.ends.length = 0
	mockWindow.lookup = 'ok'
	window.history.replaceState(null, '', '/app/?beamiocard=0x' + 'c3'.repeat(20) + '&redeemcode=synthetic-code')
	const A = { profiles: [{ keyID: '0x' + 'a1'.repeat(20), privateKeyArmor: '0x' + '11'.repeat(32) }] }
	mockRecord = A
	try {
		render(<Modal home={() => undefined} bootResolved bootCoNETData={A} requireWalletRecover={false}
			onRestoreWriteStart={() => { mockWindow.open = true }}
			onRestoreWriteEnd={async (ok: boolean) => { mockWindow.open = false; mockWindow.ends.push(ok) }} />)
		await settle()
		await press('activate_now')
		await press('stub-created')
		await settle(10)
		expect(mockWindow.persists.length).toBeGreaterThanOrEqual(1)
		expect(mockWindow.persists.every((inside) => inside)).toBe(true)
		expect(mockWindow.ends).toEqual([true])
		expect(mockWindow.open).toBe(false)
	} finally {
		jest.restoreAllMocks()
		window.history.replaceState(null, '', '/app/')
		mockWindow.lookup = 'network_error'
	}
}, 30_000)
beforeEach(() => { mockWindow.open = false; mockWindow.persists.length = 0; mockWindow.ends.length = 0; mockCalls.home = 0 })

describe.each([['from the first page', false], ['on the recover route', true]])('a restore %s', (_label, recoverRoute) => {
	it('saves inside the restore write window, and the window is closed afterwards', async () => {
		const Modal = require('./LoadingPage').default
		const A = { profiles: [{ keyID: '0x' + 'a1'.repeat(20), privateKeyArmor: '0x' + '11'.repeat(32) }], beamio: { accountName: 'accounta' } }
		mockRecord = A
		render(<Modal home={() => { mockCalls.home += 1 }} bootResolved bootCoNETData={A} requireWalletRecover={recoverRoute}
			onRestoreWriteStart={() => { mockWindow.open = true }}
			onRestoreWriteEnd={async (ok: boolean) => { mockWindow.open = false; mockWindow.ends.push(ok) }} />)
		await settle()
		// the recover route opens the restore page only for a record that needs it; this record starts on the first page in both cases unless that page is already open
		if (!screen.queryByText('stub-restore-ok')) await press('unlock_wallet')
		await press('stub-restore-ok')
		expect(mockWindow.persists.length).toBeGreaterThanOrEqual(1)
		expect(mockWindow.persists.every((inside) => inside)).toBe(true)
		expect(mockWindow.ends).toEqual([true])
		expect(mockWindow.open).toBe(false)
	})
})


it('both onboarding saves of a created account run inside the restore write window, and the window is closed after each', async () => {
	const Modal = require('./LoadingPage').default
	const A = { profiles: [{ keyID: '0x' + 'a1'.repeat(20), privateKeyArmor: '0x' + '11'.repeat(32) }], beamio: { accountName: 'accounta' } }
	mockRecord = A
	render(<Modal home={() => { mockCalls.home += 1 }} bootResolved bootCoNETData={A} requireWalletRecover={false}
		onRestoreWriteStart={() => { mockWindow.open = true }}
		onRestoreWriteEnd={async (ok: boolean) => { mockWindow.open = false; mockWindow.ends.push(ok) }} />)
	await settle()
	await press('get_started')
	await press('stub-created')
	await press('stub-saved-code')
	expect(mockWindow.persists.length).toBeGreaterThanOrEqual(1)
	expect(mockWindow.persists.every((inside) => inside)).toBe(true)
	const before = mockWindow.persists.length
	await press('stub-enter-home')
	expect(mockWindow.persists.length).toBeGreaterThan(before)
	expect(mockWindow.persists.every((inside) => inside)).toBe(true)
	expect(mockWindow.ends.length).toBe(2)
	expect(mockWindow.open).toBe(false)
})
