import { act, render, screen } from '@testing-library/react'
import { ShellChatGate } from './ShellChatUnavailableNotice'
import { getShellOfflineNotice, setShellOfflineNotice } from '../services/shellOfflineNotice'
import { setShellRetryExhausted } from '../services/shellChatRetryCap'
import { startShellChatFromNativeIdentity, type ShellChatStartDeps } from '../services/shellChatStart'
import type { NativeIdentityPublic } from '../services/nativeIdentityPublic'
import type { PgpRestoreOutcome } from '../services/nativePgpRestore'

jest.mock('../locale/beamioLocale', () => ({ tu: (key: string) => key }))
jest.mock('../services/chat', () => ({ regeneratePgpKeyByUser: jest.fn() }))

afterEach(() => act(() => {
	setShellOfflineNotice(false)
	setShellRetryExhausted(false)
}))

// Offline copy: the offline copy shows at once in the existing retry position, replacing the chat; it is not a retry count.
describe('ShellChatGate for offline case (no local data, offline)', () => {
	// S4 (H27 c3): rewritten (was: the copy replaces the chat). The copy shows above the chat, and the chat stays mounted.
	it('shows the offline copy at once, above the chat; the chat stays mounted and no button is added', () => {
		render(<ShellChatGate><div data-testid="chat" /></ShellChatGate>)
		expect(screen.getByTestId('chat')).toBeTruthy()
		act(() => setShellOfflineNotice(true))
		expect(screen.getByText('chat.offline_retry.body')).toBeTruthy()
		expect(screen.getByTestId('chat')).toBeTruthy()
		expect(screen.queryAllByRole('button')).toHaveLength(0)
	})
	it('clears back to the chat', () => {
		render(<ShellChatGate><div data-testid="chat" /></ShellChatGate>)
		act(() => setShellOfflineNotice(true))
		act(() => setShellOfflineNotice(false))
		expect(screen.getByTestId('chat')).toBeTruthy()
		expect(screen.queryByText('chat.offline_retry.body')).toBeNull()
	})
})

// S-1 (D349): the offline copy is withdrawn at every chat start entry. A start that returns early (G0, another account, a legacy
// not_ready snapshot) must not leave a stale copy on the screen. The wiring is the real store, as in chat.ts.
const EOA = '0x9858effd232b4033e47d90003d41ec34ecaeda94'
const OTHER = '0x3333333333333333333333333333333333333333'
const OK: NativeIdentityPublic = {
	kind: 'ok',
	eoa: EOA,
	accountKey: `${EOA}:default`,
	pgpReady: true,
	pgpKeyID: 'syn-pgp-key-0001',
	pgpPublicKeyArmored: '-----BEGIN PGP PUBLIC KEY BLOCK-----\nsynthetic-public-only\n-----END PGP PUBLIC KEY BLOCK-----',
	ownRouteArmoredPublicKey: 'synthetic-route-public-0001',
}
const NO_PGP: NativeIdentityPublic = { ...OK, pgpReady: false, pgpPublicKeyArmored: undefined }

function startDeps(identity: NativeIdentityPublic, overrides: Partial<ShellChatStartDeps> = {}): ShellChatStartDeps {
	const restorePgp = async (): Promise<PgpRestoreOutcome> => ({ ok: false, code: 'unavailable', failure: null })
	return {
		readIdentity: async () => identity,
		getNodes: async () => [{ domain: 'NODEA', armoredPublicKey: 'a' }],
		setAllNodes: () => undefined,
		setGossip: () => undefined,
		mailboxDomainsFor: () => new Set<string>(),
		pickEntries: async (candidates) => candidates,
		onListenPlanned: () => undefined,
		onController: () => undefined,
		startListen: async () => true,
		onLine: () => undefined,
		onActivity: () => undefined,
		log: () => undefined,
		setIdentityPending: () => undefined,
		evaluatePgp: async () => ({ kind: 'unavailable' }),
		restorePgp,
		showChatUnavailable: () => undefined,
		retry: () => undefined,
		setOfflineNotice: setShellOfflineNotice,
		...overrides,
	}
}

describe('S-1: the offline copy is withdrawn at each chat start entry', () => {
	// The offline case: an account with no PGP record whose evaluation fails without failureClass.
	async function enterOfflineCopy(): Promise<void> {
		await act(async () => {
			await startShellChatFromNativeIdentity(startDeps(NO_PGP, { evaluatePgp: async () => ({ kind: 'unclassified_failed' }) }))
		})
		expect(getShellOfflineNotice()).toBe(true)
		expect(screen.getByText('chat.offline_retry.body')).toBeTruthy()
	}
	async function startAgain(identity: NativeIdentityPublic, overrides: Partial<ShellChatStartDeps> = {}): Promise<void> {
		await act(async () => {
			await startShellChatFromNativeIdentity(startDeps(identity, overrides))
		})
	}
	function expectOfflineCopyWithdrawn(): void {
		expect(getShellOfflineNotice()).toBe(false)
		expect(screen.queryByText('chat.offline_retry.body')).toBeNull()
		expect(screen.getByTestId('chat')).toBeTruthy()
	}

	it('no_key (G0) after the offline copy: the copy is withdrawn and the chat shows', async () => {
		render(<ShellChatGate><div data-testid="chat" /></ShellChatGate>)
		await enterOfflineCopy()
		await startAgain({ kind: 'no_key' })
		expectOfflineCopyWithdrawn()
	})

	it('another account than the page after the offline copy: the copy is withdrawn and the chat shows', async () => {
		render(<ShellChatGate><div data-testid="chat" /></ShellChatGate>)
		await enterOfflineCopy()
		await startAgain(OK, { pageAccount: () => OTHER })
		expectOfflineCopyWithdrawn()
	})

	it('a legacy not_ready snapshot after the offline copy: the copy is withdrawn and the chat shows', async () => {
		render(<ShellChatGate><div data-testid="chat" /></ShellChatGate>)
		await enterOfflineCopy()
		await startAgain({ kind: 'not_ready' })
		expectOfflineCopyWithdrawn()
	})
})
