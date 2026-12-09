/**
 * (approach a′): the account effects run for an entered account. An account without a readable address makes no AA ensure
 * (the GET to /api/ensureAAForEOAOnConet) and no bind call (the stashed referrer and share-referee binds). The control cases show
 * that a valid account does make these calls, so the zero-call result is not a broken harness. The home footer and its search stay
 * visible. The real hook runs; only the write functions and the browser fetch are mocked. SYNTHETIC values only.
 */
import { act, render, renderHook, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { useAccountBindEffects } from './useAccountBindEffects'
import { ensureConetAaForProfileAndPersist } from '@/utils/ensureConetAa'
import { bindStashedAgentInviteReferrerIfNeeded } from '@/utils/agentInviteReferrerBind'
import { bindStashedShareRefereesIfNeeded } from '@/utils/discoverShareClickEvent'
import Footer from '@/components/Footer'

jest.mock('@/utils/ensureConetAa', () => ({ ensureConetAaForProfileAndPersist: jest.fn(async () => undefined) }))
jest.mock('@/utils/agentInviteReferrerBind', () => ({ bindStashedAgentInviteReferrerIfNeeded: jest.fn(async () => undefined) }))
jest.mock('@/utils/discoverShareClickEvent', () => ({ bindStashedShareRefereesIfNeeded: jest.fn(async () => undefined) }))
jest.mock('@/utils/discoverShareReferrerStash', () => ({ DISCOVER_SHARE_REFERRER_STASHED_EVENT: 'test:discover-share-referrer-stashed' }))
jest.mock('@/utils/agentInviteIntroducerStash', () => ({ AGENT_INVITE_INTRODUCER_STASHED_EVENT: 'test:agent-invite-stashed' }))
// The chat lock is a mock with a settable state, so the lock-dependent effects can be run through lock and unlock.
jest.mock('@/services/passcode/chatAccessGuard', () => {
	let locked = false
	const listeners = new Set<() => void>()
	return {
		getChatAccessState: () => ({ locked }),
		subscribeChatAccess: (cb: () => void) => {
			listeners.add(cb)
			return () => {
				listeners.delete(cb)
			}
		},
		__setLocked: (next: boolean) => {
			locked = next
			for (const cb of [...listeners]) cb()
		},
	}
})
jest.mock('@/utils/resolveSigningPrivateKeyArmor', () => ({
	resolveSigningPrivateKeyArmor: (p?: { privateKeyArmor?: string }) =>
		require('@/services/passcode/chatAccessGuard').getChatAccessState().locked ? '' : (p?.privateKeyArmor ?? '').trim(),
}))
jest.mock('@/providers/DaemonProvider', () => ({
	useDaemonContext: () => ({
		hasNewVersion: false,
		darkModle: false,
		isInitialLoading: false,
		messageCount: 0,
		setMessageCount: jest.fn(),
		setShowFooter: jest.fn(),
		setChatSearchOpen: jest.fn(),
	}),
}))
jest.mock('@/locale/beamioLocale', () => ({ tu: (key: string) => key }))
jest.mock('@/services/beamio', () => ({}))
jest.mock('@/utils/globals', () => ({}))

// Synthetic test values: a second address for the AA, and a placeholder key string (the resolver mock returns it).
// EOA is the address derived from the public BIP-39 test vector (abandon … about), so the account fixtures below are valid accounts.
const EOA = '0x9858effd232b4033e47d90003d41ec34ecaeda94'
const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
const AA = '0x2222222222222222222222222222222222222222'
const KEY = `0x${'11'.repeat(32)}`

/** A valid account with no AA recorded yet. */
const accountNoAaProfile = () => [{ keyID: EOA, mnemonicPhrase: PHRASE, privateKeyArmor: KEY }]
/** The same account with an AA that differs from the EOA: the share-referee bind is the path that runs. */
const accountWithAaProfile = () => [{ keyID: EOA, aaAccount: AA, mnemonicPhrase: PHRASE, privateKeyArmor: KEY }]

const ensureAa = ensureConetAaForProfileAndPersist as unknown as jest.Mock
const bindInvite = bindStashedAgentInviteReferrerIfNeeded as unknown as jest.Mock
const bindShare = bindStashedShareRefereesIfNeeded as unknown as jest.Mock
const chatLockGuard = () => require('@/services/passcode/chatAccessGuard') as { __setLocked: (next: boolean) => void }

function runHook(profiles: unknown[]) {
	return renderHook(() =>
		useAccountBindEffects({
			isInitialLoading: false,
			profiles: profiles as never,
			setProfiles: jest.fn() as never,
		}),
	)
}

describe('the account effects after the chat unlocks', () => {
	beforeEach(() => {
		jest.clearAllMocks()
		chatLockGuard().__setLocked(false)
	})

	afterEach(() => {
		chatLockGuard().__setLocked(false)
	})

	it('locked at entry: no invite or share bind runs; the unlock reruns them for the entered account', () => {
		chatLockGuard().__setLocked(true)
		runHook(accountWithAaProfile())
		expect(bindInvite).not.toHaveBeenCalled()
		expect(bindShare).not.toHaveBeenCalled()
		act(() => chatLockGuard().__setLocked(false))
		expect(bindInvite).toHaveBeenCalledWith(EOA)
		expect(bindShare).toHaveBeenCalledWith(KEY)
	})
})

describe('the account effects of an entered account (a′)', () => {
	let fetchSpy: jest.Mock

	beforeEach(() => {
		jest.clearAllMocks()
		fetchSpy = jest.fn(async () => ({ ok: true, json: async () => ({}) }))
		;(global as unknown as { fetch: jest.Mock }).fetch = fetchSpy
	})

	it('no account address: no AA ensure, no invite bind, no share bind, and no fetch', () => {
		runHook([])
		runHook([{ privateKeyArmor: KEY }])
		expect(ensureAa).not.toHaveBeenCalled()
		expect(bindInvite).not.toHaveBeenCalled()
		expect(bindShare).not.toHaveBeenCalled()
		expect(fetchSpy).not.toHaveBeenCalled()
	})

	it('a valid account without an AA: the AA ensure and the invite bind run', () => {
		runHook(accountNoAaProfile())
		expect(ensureAa).toHaveBeenCalledTimes(1)
		expect(bindInvite).toHaveBeenCalledWith(EOA)
	})

	it('a valid account with a differing AA: the share-referee bind runs', () => {
		runHook(accountWithAaProfile())
		expect(bindShare).toHaveBeenCalledWith(KEY)
	})

	it('the home footer and its search are visible, and the effects run for the account', () => {
		function Home() {
			useAccountBindEffects({
				isInitialLoading: false,
				profiles: accountWithAaProfile() as never,
				setProfiles: jest.fn() as never,
			})
			return <Footer visible />
		}
		render(
			<MemoryRouter initialEntries={['/']}>
				<Home />
			</MemoryRouter>,
		)
		const search = screen.getByRole('button', { name: 'search' }) as HTMLButtonElement
		expect(search.disabled).toBe(false)
		expect(bindShare).toHaveBeenCalledWith(KEY)
	})
})
