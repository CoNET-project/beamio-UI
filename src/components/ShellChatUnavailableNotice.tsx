/**
 * The unified "chat unavailable" state of a shell without the capability (option A). The copy is a draft, to be
 * confirmed by the review. It is not a lock page (that is for `no_key` only) and it holds no key.
 *
 * TEST BENCH (transitional): this is the stage before the native commands exist. It is not the final shell form;
 * the identity entries are re-pointed to the native commands one by one (plan in-shell-no-page-keys, step 2).
 */
import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import { tu } from '../locale/beamioLocale'
import { getShellChatUiState, subscribeShellChatUiState } from '../services/shellChatUiState'
import type { UiState } from '../services/shellChatState'
import { getShellOfflineNotice, subscribeShellOfflineNotice } from '../services/shellOfflineNotice'
import { ShellIdentityClosedNotice, ShellRetryExhaustedNotice, useIdentityClosedState, useShellRetryExhausted } from './ShellIdentityClosedNotice'
import { requestShellRetryNow } from '../services/shellChatRetryCap'
import { useHelloWindowOpen, useVisibleReadPoll } from '../hooks/useHelloWait'
import { getNativeIdentityCapability, requestNativeIdentityRetry, subscribeNativeIdentityCapability } from '../services/nativeIdentityProbeRetry'
import HomeBridgeHandoffNotice from './Home/HomeBridgeHandoffNotice'
import { useHomeHandoffView } from '../services/homeBridgeHandoff'

/**
 * `onBack`is given where the notice replaces a full-screen page (Android): the user must be able to leave it.
 */
export default function ShellChatUnavailableNotice({ onBack }: { onBack?: () => void } = {}) {
	// While the native hello is unanswered the hint says the native side is not ready yet, with a manual retry.
	const identity = useSyncExternalStore(subscribeNativeIdentityCapability, getNativeIdentityCapability, getNativeIdentityCapability)
	// "not declared" (the update text) needs a valid hello without the capability. No answer yet is waiting, never "please update".
	const missing = identity === 'missing'
	const unanswered = !missing
	const windowOpen = useHelloWindowOpen()
	useVisibleReadPoll(unanswered && !windowOpen)
	return (
		<div role="status" className="flex min-h-0 flex-1 flex-col items-center justify-center bg-[#071126] px-6 text-center text-white">
			<div className="w-full max-w-md rounded-3xl border border-white/15 bg-white/10 p-6 shadow-2xl backdrop-blur-xl">
				{missing ? <h1 className="text-xl font-semibold">{tu('shell_chat_unavailable_title')}</h1> : null}
				<p className="mt-3 text-sm leading-6 text-white/75">{tu(missing ? 'shell_chat_unavailable_body' : windowOpen ? 'native_preparing_wallet' : 'native_not_ready_hint')}</p>
				{unanswered ? (
					<button
						type="button"
						onClick={() => requestNativeIdentityRetry()}
						className="mt-5 rounded-xl bg-[#2f80ed] px-4 py-2 text-sm font-medium text-white"
					>
						{tu('native_not_ready_retry_action')}
					</button>
				) : null}
				{onBack ? (
					<button
						type="button"
						onClick={onBack}
						className="mt-5 rounded-full bg-white px-5 py-2.5 text-sm font-semibold text-[#071126]"
					>
						{tu('back')}
					</button>
				) : null}
			</div>
		</div>
	)
}

export function useShellChatUiState(): UiState {
	const [state, setState] = useState<UiState>(() => getShellChatUiState())
	useEffect(() => subscribeShellChatUiState(setState), [])
	return state
}

export function useShellOfflineNotice(): boolean {
	const [offline, setOffline] = useState<boolean>(() => getShellOfflineNotice())
	useEffect(() => subscribeShellOfflineNotice(setOffline), [])
	return offline
}

/** Offline copy: the offline copy in the same retry position (same markup); shown at once, not counted as a retry. */
export function ShellOfflineRetryNotice() {
	return (
		<div role="status" className="flex min-h-0 flex-1 flex-col items-center justify-center bg-[#071126] px-6 text-center text-white">
			<div className="w-full max-w-md rounded-3xl border border-white/15 bg-white/10 p-6 shadow-2xl backdrop-blur-xl">
				<h1 className="text-xl font-semibold">{tu('chat.offline_retry.body')}</h1>
			</div>
		</div>
	)
}

/**
 * S4 (H27 c3): the six in-page states. The chat mounts and the notice shows above it (with its own retry where it has one). The one
 * full-page state kept is the home handoff (HomeBridgeHandoffNotice): the old native history must not render while the handoff is pending.
 * Order of the in-page notices: a closed identity module, then stopped automatic retries, then the offline copy, then the unavailable state.
 * Account mismatch and the native lock have no in-page notice yet (see the receipt: their state and copy are not approved).
 */
export function ShellChatGate({ children }: { children: ReactNode }) {
	const homeHandoff = useHomeHandoffView()
	const state = useShellChatUiState()
	const closed = useIdentityClosedState()
	const retriesStopped = useShellRetryExhausted()
	const offline = useShellOfflineNotice()
	if (homeHandoff.kind === 'pending' || homeHandoff.kind === 'syncing' || homeHandoff.kind === 'failed' || homeHandoff.kind === 'awaiting_init') return <HomeBridgeHandoffNotice />
	const inPage = closed ? <ShellIdentityClosedNotice />
		: retriesStopped ? <ShellRetryExhaustedNotice />
		: offline ? <ShellOfflineRetryNotice />
		: state === 'chat_unavailable' ? <ShellChatUnavailableNotice />
		: null
	if (inPage === null) return <>{children}</>
	return (
		<>
			<div data-testid="shell-chat-inpage-notice" className="shrink-0">{inPage}</div>
			{children}
		</>
	)
}
