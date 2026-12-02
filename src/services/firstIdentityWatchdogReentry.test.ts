/**
 * @jest-environment node
 *
 * 0.53.75 (project decision 2026-12-02; Samsung QA build evidence): a confirmed first identity whose shell declares identity.first.status.v1 keeps
 * "setting up" on screen while the start runs again about every 30 s. Each of those re-entries armed the no-event watchdog again, and arming clears and
 * re-counts, so the 5-minute time was never reached and "identity pending" never showed. A re-entry must not restart the time. An event, or the ready
 * identity, clears the watchdog; a silence to the end lands on "identity pending". Only the start re-entry is guarded: an event still restarts the time.
 * SYNTHETIC values only. Fake timers.
 */
import { createFirstIdentityWatchdog } from './firstIdentityWatchdog'
import { createFirstIdentityReaction, type FirstIdentityReactionDeps } from './firstIdentityReaction'
import { FIRST_IDENTITY_NO_EVENT_TIMEOUT_MS } from './firstIdentityStatus'
import { resetShellChatStartLoopGuard, startShellChatFromNativeIdentity, type ShellChatStartDeps } from './shellChatStart'
import type { NativeIdentityPublic } from './nativeIdentityPublic'
import { getFirstIdentitySetup, setFirstIdentitySetup } from './shellFirstIdentitySetup'
import { getShellChatUiState, setShellChatUiState } from './shellChatUiState'
import fs from 'fs'
import path from 'path'

const T = FIRST_IDENTITY_NO_EVENT_TIMEOUT_MS
/** the start runs again about every 30 s while "setting up" is shown */
const RE_ENTRY_MS = 30_000

const EOA = '0x9858effd232b4033e47d90003d41ec34ecaeda94'
const NO_PGP: NativeIdentityPublic = { kind: 'ok', eoa: EOA, accountKey: `${EOA}:default`, pgpReady: false }
const FIRST = { kind: 'evaluated' as const, state: 'first_identity' as const, failureCode: null, offerEntry: true, legacy: 'ABSENT' as const, chain: 'unregistered' as const }
const NODES = [{ domain: 'NODEA', armoredPublicKey: 'a' }]

beforeEach(() => {
	jest.useFakeTimers()
	resetShellChatStartLoopGuard()
	setFirstIdentitySetup('idle')
	setShellChatUiState('browser_chat', 'test reset')
})
afterEach(() => jest.useRealTimers())

function startDeps(overrides: Partial<ShellChatStartDeps>): ShellChatStartDeps {
	return {
		readIdentity: async () => NO_PGP,
		getNodes: async () => NODES,
		setAllNodes: () => undefined,
		setGossip: () => undefined,
		mailboxDomainsFor: () => new Set<string>(),
		pickEntries: async (c) => c,
		onListenPlanned: () => undefined,
		onController: () => undefined,
		startListen: async () => true,
		onLine: () => undefined,
		onActivity: () => undefined,
		log: () => undefined,
		retry: () => undefined,
		readPersistedEoa: () => EOA,
		setIdentityPending: () => undefined,
		setFirstIdentity: () => undefined,
		evaluatePgp: async () => FIRST,
		restorePgp: async () => ({ ok: false, code: 'unavailable', failure: null }),
		showPgpFailure: () => undefined,
		showChatUnavailable: () => undefined,
		showIdentityPending: () => undefined,
		...overrides,
	} as ShellChatStartDeps
}

/**
 * The page wiring of one first-identity start, as chat.ts builds it: the start arms the watchdog through the same arm call the
 * events use, and asks the watchdog whether it is armed. The silence end does what chat.ts does (setup idle, identity pending).
 */
function harness() {
	let arms = 0
	const onTimeout = jest.fn(() => {
		setFirstIdentitySetup('idle')
		setShellChatUiState('identity_pending', 'first_identity_watchdog')
	})
	const wd = createFirstIdentityWatchdog(onTimeout)
	const deps = startDeps({
		firstIdentityStatusDeclared: async () => true,
		setFirstIdentitySetup: (v) => setFirstIdentitySetup(v ? 'setting_up' : 'idle'),
		armFirstIdentityWatchdog: () => {
			arms += 1
			wd.arm(T)
		},
		firstIdentityWatchdogArmed: () => wd.armed(),
	})
	const reactionDeps: FirstIdentityReactionDeps = {
		setSetup: (v) => setFirstIdentitySetup(v),
		capFailed: () => 'retry',
		ladderDelayMs: () => 30_000,
		setTimer: () => undefined,
		clearTimer: () => undefined,
		hasTimer: () => false,
		startNow: () => undefined,
		showPending: () => undefined,
		retryExhausted: () => undefined,
		setWatchdog: (ms) => wd.arm(ms),
		clearWatchdog: () => wd.clear(),
		log: () => undefined,
	}
	return {
		wd,
		onTimeout,
		armCount: () => arms,
		start: () => startShellChatFromNativeIdentity(deps),
		apply: createFirstIdentityReaction(reactionDeps),
	}
}

describe('firstIdentityWatchdog re-entry (0.53.75)', () => {
	it('firstIdentityWatchdog re-entry does not extend the deadline', async () => {
		const h = harness()
		await expect(h.start()).resolves.toBe('pgp_first_identity')
		// the start runs again every 30 s (t = 30 s .. 270 s): none of them restarts the time
		for (let i = 0; i < 9; i++) {
			jest.advanceTimersByTime(RE_ENTRY_MS)
			await expect(h.start()).resolves.toBe('pgp_first_identity')
		}
		expect(h.armCount()).toBe(1)
		// the deadline is 300 s after the FIRST arm, not after the last re-entry
		jest.advanceTimersByTime(T - 9 * RE_ENTRY_MS - 1)
		expect(h.onTimeout).not.toHaveBeenCalled()
		jest.advanceTimersByTime(1)
		expect(h.onTimeout).toHaveBeenCalledTimes(1)
		expect(h.wd.armed()).toBe(false)
	})

	it('silence to the end lands on identity pending: the setup is idle and the chat UI state is identity_pending', async () => {
		const h = harness()
		await h.start()
		jest.advanceTimersByTime(T)
		expect(getFirstIdentitySetup()).toBe('idle')
		expect(getShellChatUiState()).toBe('identity_pending')
	})

	it('a terminal event clears it; the next start arms it again for a full time', async () => {
		const h = harness()
		await h.start()
		jest.advanceTimersByTime(100_000)
		h.apply({ state: 'registered' })
		expect(h.wd.armed()).toBe(false)
		jest.advanceTimersByTime(10 * T)
		expect(h.onTimeout).not.toHaveBeenCalled()
		await h.start()
		expect(h.wd.armed()).toBe(true)
		jest.advanceTimersByTime(T - 1)
		expect(h.onTimeout).not.toHaveBeenCalled()
		jest.advanceTimersByTime(1)
		expect(h.onTimeout).toHaveBeenCalledTimes(1)
	})

	it('an event still restarts the time (only the start re-entry is guarded)', async () => {
		const h = harness()
		await h.start()
		jest.advanceTimersByTime(T - 1000)
		h.apply({ state: 'registering' })
		jest.advanceTimersByTime(T - 1000)
		expect(h.onTimeout).not.toHaveBeenCalled()
		jest.advanceTimersByTime(1000)
		expect(h.onTimeout).toHaveBeenCalledTimes(1)
	})
})

describe('the wiring (source, 0.53.75)', () => {
	const read = (rel: string): string => fs.readFileSync(path.join(__dirname, rel), 'utf8')
	it('shellChatStart arms only when the watchdog is not armed yet', () => {
		const src = read('shellChatStart.ts')
		expect(src).toContain('if (!deps.firstIdentityWatchdogArmed?.()) deps.armFirstIdentityWatchdog?.()')
		expect(src.indexOf('deps.firstIdentityWatchdogArmed?.()')).toBeLessThan(src.indexOf('deps.armFirstIdentityWatchdog?.()'))
	})
	it('chat.ts passes the watchdog state and clears the watchdog when the identity is ready', () => {
		const chat = read('chat.ts')
		expect(chat).toContain('firstIdentityWatchdogArmed: () => firstIdentityWatchdog.armed(),')
		const at = chat.indexOf('markChatUiReady: async')
		expect(at).toBeGreaterThan(-1)
		expect(chat.slice(at, at + 400)).toContain('clearFirstIdentityWatchdog()')
	})
})
