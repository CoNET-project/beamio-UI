/**
 * Component wiring: renders the real chat index (Home) with its real openChat,
 * onBack, onShowThread, call-host and account-binding logic. Heavy children are replaced:
 * - ./chat (11k-line thread) by a probe that records mounts, props and visibility;
 * - ./components/ChatList by buttons that call the real onOpen with synthetic chats.
 * Synthetic data only. Not covered here: forceClearUnread and the composer inside chat.tsx
 * (not covered here; see the handoff notes).
 */
import React from 'react'
import { render, fireEvent, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

const OWNER1 = '0x' + '1'.repeat(40)
const OWNER2 = '0x' + '2'.repeat(40)
const A = '0x' + 'a'.repeat(40)
const B = '0x' + 'b'.repeat(40)
const C = '0x' + 'c'.repeat(40)

const mockState: { daemon: any } = { daemon: null }
const probe: { mounts: Record<string, number>; unmounts: Record<string, number>; props: Record<string, any> } = {
	mounts: {},
	unmounts: {},
	props: {},
}

jest.mock('@/providers/DaemonProvider', () => ({ useDaemonContext: () => mockState.daemon }))
jest.mock('@/providers/BeamioTagDatabaseProvider', () => ({
	useBeamioTagDatabase: () => ({ resolveTagPlain: () => '', avatarImgUrl: () => '' }),
}))
jest.mock('@/hooks/useScrollCapsuleOpacity', () => ({
	useScrollCapsuleOpacity: () => ({ onScroll: () => {}, setRef: () => {}, setLayerRef: () => {} }),
}))
jest.mock('@/utils/accountNameGuard', () => ({
	deviceCachedBeamioTagFor: () => '',
	homeDisplayLabel: () => '',
}))
jest.mock('@/services/chat', () => ({
	createInboundChatSession: async () => null,
	initMessage: async () => null,
	dedupeChatsByAddress: (x: unknown) => x,
}))
jest.mock('@/utils/voiceCallSession', () => ({
	rememberedRingingV4Offers: () => [],
	sameCallId: (a: unknown, b: unknown) => a === b,
}))
jest.mock('@/utils/beamioAddressProfileRegistry', () => ({
	normalizeAddressKey: (a: unknown) => String(a ?? '').toLowerCase(),
}))
jest.mock('@/locale/beamioLocale', () => ({ tu: (k: string) => k }))
jest.mock('@/services/derivedSigningArmor', () => ({ getSigningPrivateKeyArmor: () => '' }))

jest.mock('./chat', () => {
	const mockReact = require('react')
	const store = (globalThis as any).__probe
	return {
		__esModule: true,
		default: (props: any) => {
			const addr = String(props.chatData.address).toLowerCase()
			mockReact.useEffect(() => {
				store.mounts[addr] = (store.mounts[addr] || 0) + 1
				// The real thread reports its idle call state when it mounts.
				props.onVoiceCallActive?.(false)
				return () => {
					store.unmounts[addr] = (store.unmounts[addr] || 0) + 1
				}
			}, [])
			store.props[addr] = props
			return mockReact.createElement(
				'div',
				{ 'data-chat': addr },
				mockReact.createElement('button', { 'data-testid': `start-${addr}`, onClick: () => props.onVoiceCallActive?.(true) }),
				mockReact.createElement('button', { 'data-testid': `end-${addr}`, onClick: () => props.onVoiceCallActive?.(false) }),
				mockReact.createElement('button', { 'data-testid': `back-${addr}`, onClick: () => props.onBack?.() }),
				mockReact.createElement('button', { 'data-testid': `restore-${addr}`, onClick: () => props.onShowThread?.() }),
			)
		},
	}
})

jest.mock('./components/ChatList', () => {
	const mockReact = require('react')
	return {
		__esModule: true,
		default: (props: any) => {
			const chats: any[] = (globalThis as any).__chats || []
			return mockReact.createElement(
				'div',
				{ 'data-testid': 'chatlist' },
				chats.map(item =>
					mockReact.createElement('button', {
						key: item.address,
						'data-testid': `open-${item.address}`,
						onClick: () => props.onOpen(item),
					}),
				),
			)
		},
		BrowserIncomingChatCall: () => null,
	}
})

// The probe must be visible before the mocked chat module is first required.
;(globalThis as any).__probe = probe
// eslint-disable-next-line @typescript-eslint/no-var-requires
const Home = require('./index').default

const chatRow = (address: string, unreadCount: number) => ({ address, unreadCount, lastReadTs: 1, tag: '', name: '' })

function daemonFor(keyID: string, chats: any[]) {
	return {
		profiles: keyID ? [{ keyID, chats }] : [],
		beamio: null,
		setShowFooter: () => {},
		setMessageCount: () => {},
		allNodes: [],
		chatHomeItem: null,
		setChatHomeItem: () => {},
	}
}

function renderHome() {
	return render(
		<MemoryRouter initialEntries={['/chat']}>
			<Home />
		</MemoryRouter>,
	)
}

function shownOf(address: string): boolean {
	const el = document.querySelector(`[data-chat="${address}"]`) as HTMLElement | null
	if (!el || !el.parentElement) return false
	return el.parentElement.className.includes('contents')
}

function mountedNow(address: string): boolean {
	return !!document.querySelector(`[data-chat="${address}"]`)
}

beforeEach(() => {
	probe.mounts = {}
	probe.unmounts = {}
	probe.props = {}
	;(globalThis as any).__chats = [chatRow(A, 3), chatRow(B, 5), chatRow(C, 0)]
	mockState.daemon = daemonFor(OWNER1, (globalThis as any).__chats)
})

describe('index wiring (real Home, real openChat / onBack / onShowThread)', () => {
	it('a: A→B→C keeps one call on A; A stays mounted and hidden while B or C is shown', () => {
		renderHome()
		fireEvent.click(screen.getByTestId(`open-${A}`))
		expect(probe.mounts[A]).toBe(1)
		fireEvent.click(screen.getByTestId(`start-${A}`))
		fireEvent.click(screen.getByTestId(`back-${A}`))
		expect(screen.getByTestId('chatlist')).toBeTruthy()

		fireEvent.click(screen.getByTestId(`open-${B}`))
		expect(shownOf(B)).toBe(true)
		expect(shownOf(A)).toBe(false)
		expect(probe.unmounts[A] || 0).toBe(0)

		// Back to the list (call still live), then tap C.
		fireEvent.click(screen.getByTestId(`back-${B}`))
		expect(screen.getByTestId('chatlist')).toBeTruthy()
		fireEvent.click(screen.getByTestId(`open-${C}`))
		expect(shownOf(C)).toBe(true)
		expect(shownOf(A)).toBe(false)
		expect(probe.unmounts[A] || 0).toBe(0)
		expect(probe.mounts[A]).toBe(1)
	})

	it('b: back to the list then tapping B opens B, not A', () => {
		renderHome()
		fireEvent.click(screen.getByTestId(`open-${A}`))
		fireEvent.click(screen.getByTestId(`start-${A}`))
		fireEvent.click(screen.getByTestId(`back-${A}`))
		fireEvent.click(screen.getByTestId(`open-${B}`))
		expect(shownOf(B)).toBe(true)
		expect(shownOf(A)).toBe(false)
		expect(probe.props[B].chatData.address).toBe(B)
	})

	it('c: explicit restore from the call host goes back to A, and only then', () => {
		renderHome()
		fireEvent.click(screen.getByTestId(`open-${A}`))
		fireEvent.click(screen.getByTestId(`start-${A}`))
		fireEvent.click(screen.getByTestId(`back-${A}`))
		fireEvent.click(screen.getByTestId(`open-${B}`))
		expect(shownOf(B)).toBe(true)
		fireEvent.click(screen.getByTestId(`restore-${A}`))
		expect(shownOf(A)).toBe(true)
		expect(shownOf(B)).toBe(false)
		expect(probe.unmounts[A] || 0).toBe(0)
	})

	it('d: a late call event from B does not release or move A\'s call', () => {
		renderHome()
		fireEvent.click(screen.getByTestId(`open-${A}`))
		fireEvent.click(screen.getByTestId(`start-${A}`))
		fireEvent.click(screen.getByTestId(`back-${A}`))
		fireEvent.click(screen.getByTestId(`open-${B}`))
		fireEvent.click(screen.getByTestId(`end-${B}`))
		expect(probe.unmounts[A] || 0).toBe(0)
		expect(shownOf(B)).toBe(true)
		expect(shownOf(A)).toBe(false)
	})

	it('e: hang-up keeps the page the user is on; it does not force the list or A', () => {
		renderHome()
		fireEvent.click(screen.getByTestId(`open-${A}`))
		fireEvent.click(screen.getByTestId(`start-${A}`))
		fireEvent.click(screen.getByTestId(`back-${A}`))
		fireEvent.click(screen.getByTestId(`open-${B}`))
		fireEvent.click(screen.getByTestId(`end-${A}`))
		expect(shownOf(B)).toBe(true)
		expect(screen.queryByTestId('chatlist')).toBeNull()
		expect(mountedNow(A)).toBe(false)
	})

	it('e2: hang-up while A is on screen keeps A on screen, same instance', () => {
		renderHome()
		fireEvent.click(screen.getByTestId(`open-${A}`))
		fireEvent.click(screen.getByTestId(`start-${A}`))
		fireEvent.click(screen.getByTestId(`end-${A}`))
		expect(shownOf(A)).toBe(true)
		expect(probe.mounts[A]).toBe(1)
		expect(probe.unmounts[A] || 0).toBe(0)
	})

	it('g: the thread on screen is the one tapped (recipient is B, not A)', () => {
		renderHome()
		fireEvent.click(screen.getByTestId(`open-${A}`))
		fireEvent.click(screen.getByTestId(`start-${A}`))
		fireEvent.click(screen.getByTestId(`back-${A}`))
		fireEvent.click(screen.getByTestId(`open-${B}`))
		const shownAddrs = [A, B, C].filter(x => shownOf(x))
		expect(shownAddrs).toEqual([B])
		expect(probe.props[B].chatData.address).toBe(B)
	})

	it('account binding: after an account switch the old call host is no longer mounted', () => {
		const view = renderHome()
		fireEvent.click(screen.getByTestId(`open-${A}`))
		fireEvent.click(screen.getByTestId(`start-${A}`))
		fireEvent.click(screen.getByTestId(`back-${A}`))
		fireEvent.click(screen.getByTestId(`open-${B}`))
		expect(mountedNow(A)).toBe(true)
		// Switch to another account.
		mockState.daemon = daemonFor(OWNER2, (globalThis as any).__chats)
		view.rerender(
			<MemoryRouter initialEntries={['/chat']}>
				<Home />
			</MemoryRouter>,
		)
		expect(mountedNow(A)).toBe(false)
		expect(probe.unmounts[A]).toBe(1)
	})

	it('account binding: clearing the account also drops the old call host', () => {
		const view = renderHome()
		fireEvent.click(screen.getByTestId(`open-${A}`))
		fireEvent.click(screen.getByTestId(`start-${A}`))
		mockState.daemon = daemonFor('', (globalThis as any).__chats)
		view.rerender(
			<MemoryRouter initialEntries={['/chat']}>
				<Home />
			</MemoryRouter>,
		)
		expect(mountedNow(A)).toBe(false)
	})
})
