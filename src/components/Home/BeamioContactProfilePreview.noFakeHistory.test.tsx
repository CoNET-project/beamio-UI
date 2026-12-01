/**
 * C18: the contact profile page must not show fixed sample "Between you" records.
 * The block was hard-coded ("You paid 1.00 USDC", "You requested 1.00 USDC · Paid", a dead "See all") for every contact,
 * so every profile showed a payment history that never existed. Synthetic fixture only; no network, no wallet.
 */
import { render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import BeamioContactProfilePreview from './BeamioContactProfilePreview'

jest.mock('@/locale/beamioLocale', () => ({ tu: (key: string) => key }))
jest.mock('@/components/IpfsImg', () => ({ IpfsImg: () => null }))
jest.mock('@/components/input/useAutoFocus', () => ({ useAutoFocus: () => ({ current: null }) }))
jest.mock('@/utils/cashTreesNativeNfc', () => ({ openExternalUrl: jest.fn() }))
jest.mock('@/components/ShellChatUnavailableNotice', () => ({ ShellChatGate: ({ children }: { children: unknown }) => children }))
jest.mock('@/pages/chat/index', () => () => null)
jest.mock('@/pages/Pay/send/index', () => () => null)
jest.mock('@/services/beamio', () => ({
	getFollowStatus: jest.fn(async () => ({
		isFollowing: false,
		followers: [],
		following: [],
		isFollowedBy: false,
		followerCount: 0,
		followingCount: 0,
	})),
	removeFollowing: jest.fn(async () => true),
	addFollowing: jest.fn(async () => true),
	AuthorizationSign: jest.fn(async () => ''),
}))
jest.mock('@/providers/DaemonProvider', () => ({
	useDaemonContext: () => ({
		profiles: [{ keyID: '0xkey', privateKeyArmor: 'armor' }],
		usdcbalance: 0,
		beamio: {},
		chatHomeItem: null,
		setChatHomeItem: jest.fn(),
		setScanData: jest.fn(),
		setHistoryPayData: jest.fn(),
	}),
}))

const CONTACT = {
	address: '0x1111111111111111111111111111111111111111',
	created_at: 1764547200,
	first_name: 'Alice',
	last_name: 'Tester',
	image: '',
	username: 'alice',
	follow_count: '0',
	follower_count: '0',
}

const renderProfile = () =>
	render(
		<MemoryRouter>
			<BeamioContactProfilePreview item={CONTACT} close={jest.fn()} />
		</MemoryRouter>,
	)

describe('contact profile: no fixed sample payment history', () => {
	it('renders the real profile actions and no "Between you" history block', async () => {
		renderProfile()
		// the page itself is up: its primary actions are present
		await waitFor(() => expect(screen.getByText('pay')).toBeTruthy())
		expect(screen.getByText('chat')).toBeTruthy()
		// no fixed history heading, no dead "See all", no fixed history rows or amounts
		expect(screen.queryByText('Between you')).toBeNull()
		expect(screen.queryByText('See all')).toBeNull()
		expect(screen.queryByText('You paid 1.00 USDC')).toBeNull()
		expect(screen.queryByText('You requested 1.00 USDC')).toBeNull()
		expect(screen.queryByText(/Direct send/)).toBeNull()
		expect(screen.queryByText(/Payment link/)).toBeNull()
		expect(screen.queryByText(/1\.00 USDC/)).toBeNull()
	})
})
