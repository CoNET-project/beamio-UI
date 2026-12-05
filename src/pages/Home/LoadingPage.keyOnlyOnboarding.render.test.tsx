/**
 * The real onboarding modal (LoadingPage, with the real splash, the real create page and the real restore page) for a browser record that holds only a
 * private key and no readable recovery phrase, with and without a completed BeamioTag. Both ways forward must be there, the create goes through createRecover
 * without reusing the stored key, the tag of the stored account is not carried into the create page, and going back never leaves an empty page or enters the app.
 * Doubles: the app context, the router, workers and crypto modules that cannot load under jsdom, the record read and the two account calls.
 */
const nodeUtil = require('util')
Object.assign(globalThis, { TextEncoder: nodeUtil.TextEncoder, TextDecoder: nodeUtil.TextDecoder })
window.matchMedia = window.matchMedia || ((q: string) => ({ matches: false, media: q, onchange: null, addListener: () => undefined, removeListener: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false }) as unknown as MediaQueryList)
class ObserverStub { observe() {} unobserve() {} disconnect() {} }
Object.assign(window, { ResizeObserver: (window as any).ResizeObserver || ObserverStub, IntersectionObserver: (window as any).IntersectionObserver || ObserverStub })

import React from 'react'
import { render, screen, act, fireEvent, cleanup } from '@testing-library/react'

const mockCalls: { createRecover: unknown[][]; home: number; navigate: number } = { createRecover: [], home: 0, navigate: 0 }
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
	createRecover: async (...args: unknown[]) => { mockCalls.createRecover.push(args); return null },
}))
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
const A = '0x' + 'a1'.repeat(20)
const record = (tag: boolean) => ({ profiles: [{ keyID: A, privateKeyArmor: '0x' + '11'.repeat(32), chats: [] }], ...(tag ? { beamio: { accountName: 'accounta' } } : {}) })
const settle = async (rounds = 5) => { for (let i = 0; i < rounds; i += 1) await act(async () => { await new Promise((r) => setTimeout(r, 120)) }) }
const home = () => { mockCalls.home += 1 }

async function mount(tag: boolean, props: Record<string, unknown> = {}) {
	const Modal = require('./LoadingPage').default
	mockRecord = record(tag)
	render(<Modal home={home} bootResolved bootCoNETData={mockRecord} requireWalletRecover={false} {...props} />)
	await settle()
}
const bothEntries = () => {
	expect(screen.queryByText('get_started')).not.toBeNull()
	expect(screen.queryByText('unlock_wallet')).not.toBeNull()
}
const stayedInOnboarding = () => {
	expect((document.body.textContent || '').trim().length).toBeGreaterThan(0)
	expect(document.querySelectorAll('button').length).toBeGreaterThan(0)
	expect(mockCalls.home).toBe(0)
	expect(mockCalls.navigate).toBe(0)
}
const press = async (el: Element) => { await act(async () => { fireEvent.click(el) }); await settle() }
/** every way back the open sub page offers: its own back control(s), found by their accessible name */
const backControl = (): HTMLElement => {
	const found = Array.from(document.querySelectorAll('button')).find((b) => /^(back|go back|close)$/i.test(b.getAttribute('aria-label') || '') || /^(back|common\.back)$/i.test((b.textContent || '').trim()))
	if (!found) throw new Error('no back control; buttons: ' + JSON.stringify(Array.from(document.querySelectorAll('button')).map((b) => [b.getAttribute('aria-label'), (b.textContent || '').trim().slice(0, 30)])))
	return found as HTMLElement
}

beforeEach(() => { mockCalls.createRecover.length = 0; mockCalls.home = 0; mockCalls.navigate = 0; window.history.replaceState(null, '', '/app/') })
afterEach(() => cleanup())

describe.each([['with a completed BeamioTag', true], ['without a BeamioTag', false]])('a browser record with only a private key, %s', (_label, tag) => {
	it('the onboarding offers both a new account and unlock', async () => {
		await mount(tag)
		bothEntries()
		stayedInOnboarding()
	})

	it('unlock, then back: the two entries again; never an empty page, never the app', async () => {
		await mount(tag)
		await press(screen.getByText('unlock_wallet'))
		stayedInOnboarding()
		await press(backControl())
		bothEntries()
		stayedInOnboarding()
	})

	it('new account, then back: the two entries again; the create page does not carry the stored tag', async () => {
		await mount(tag)
		await press(screen.getByText('get_started'))
		const input = document.getElementById('create-beamio-tag-input') as HTMLInputElement
		expect(input).not.toBeNull()
		expect(input.value).toBe('')
		expect(document.body.textContent).not.toContain('accounta')
		await press(backControl())
		bothEntries()
		stayedInOnboarding()
	})

	it('creating goes through createRecover with a new key (the stored key is not required or reused)', async () => {
		await mount(tag)
		await press(screen.getByText('get_started'))
		const input = document.getElementById('create-beamio-tag-input') as HTMLInputElement
		await act(async () => { fireEvent.change(input, { target: { value: 'synthbob' } }) })
		await act(async () => { fireEvent.blur(input) })
		await settle()
		await act(async () => { fireEvent.change(document.getElementById('create-wallet-password') as HTMLInputElement, { target: { value: 'Synthetic-Password-123456' } }) })
		await press(document.querySelector('[role="checkbox"]') as Element)
		await act(async () => { fireEvent.keyDown(document.getElementById('create-wallet-password') as HTMLInputElement, { key: 'Enter' }) })
		await settle(12)
		expect(mockCalls.createRecover).toHaveLength(1)
		expect(mockCalls.createRecover[0]![0]).toBe('synthbob')
		// D stage 2: this create comes from the onboarding modal (the hold page's restore is not in this flow), so it carries onboardingScope
		expect(mockCalls.createRecover[0]![2]).toEqual({ mustReuseKey: false, onboardingScope: true })
		expect(mockCalls.home).toBe(0)
	})
})

describe('the order of the other start branches is unchanged', () => {
	it('a restore link with a BeamioTag still opens the restore page first', async () => {
		window.history.replaceState(null, '', '/app/?beamioTag=linkedtag')
		await mount(true)
		expect(screen.queryByText('get_started')).toBeNull()
		stayedInOnboarding()
		await press(backControl())
		bothEntries()
		stayedInOnboarding()
	})
})
