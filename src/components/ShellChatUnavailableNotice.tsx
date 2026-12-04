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
import { getPgpRestoreFailure, subscribePgpRestoreFailure, type PgpRestoreFailure } from '../services/pgpRestore'
import PgpRestoreFailedNotice from './PgpRestoreFailedNotice'
import { getShellFirstIdentity, getShellIdentityPending, subscribeShellFirstIdentity, subscribeShellIdentityPending } from '../services/shellIdentitySource'
import PgpFirstIdentityNotice from './PgpFirstIdentityNotice'
import { ShellIdentityClosedNotice, ShellRetryExhaustedNotice, useIdentityClosedState, useShellRetryExhausted } from './ShellIdentityClosedNotice'
import { getShellPgpTemporary, getShellPgpTemporaryStopped, subscribeShellPgpTemporary } from '../services/shellPgpTemporary'
import { requestShellRetryNow } from '../services/shellChatRetryCap'
import { getFirstIdentitySetup, subscribeFirstIdentitySetup, type FirstIdentitySetup } from '../services/shellFirstIdentitySetup'
import { useHelloWindowOpen, useVisibleReadPoll } from '../hooks/useHelloWait'
import { getNativeIdentityCapability, requestNativeIdentityRetry, subscribeNativeIdentityCapability } from '../services/nativeIdentityProbeRetry'
import HomeBridgeHandoffNotice from './Home/HomeBridgeHandoffNotice'
import { useHomeHandoffView } from '../services/homeBridgeHandoff'
import { getHomeHandoffGeneration } from '../services/homeBridgeHandoff'
import { getShellChatWarmupPreview, shellChatWarmupPreviewMatches, subscribeShellChatWarmupPreview } from '../services/shellChatWarmupPreview'
import { shellPublicEoaOrEmpty } from '../services/nativeIdentityPublic'
import IdentityEntryPrompt from './IdentityEntryPrompt'
import { getCachedHello, onHelloValid, probeNativeCapabilities } from '../services/nativeChatRouteRegister'
import { LOCAL_FIRST_CHAT_CAPABILITY } from '../services/shellChatState'
import { isShellContext } from '../services/shellContext'
import { openExternalUrl } from '../utils/cashTreesNativeNfc'
import { APP_STORE_URL, GOOGLE_PLAY_URL } from '../services/callUpgradePrompt'

type LocalFirstHandshake = 'checking' | 'update' | 'ready'

function localFirstHandshakeOf(answer: { answered: boolean; capabilities: string[] } | null): LocalFirstHandshake {
	if (!answer) return 'checking'
	return answer.answered && answer.capabilities.includes(LOCAL_FIRST_CHAT_CAPABILITY) ? 'ready' : 'update'
}

function usePgpTemporary(): boolean {
	return useSyncExternalStore(subscribeShellPgpTemporary, getShellPgpTemporary, getShellPgpTemporary)
}

/**
 * -6 / (1.1): the PGP source is temporarily unavailable. The chat retries on its own on the 30 s, 2 min, 10 min ladder;
 * when that is spent the notice stays and offers a manual retry. The copy is locale keys.
 */
export function ShellPgpTemporaryNotice() {
	const stopped = useSyncExternalStore(subscribeShellPgpTemporary, getShellPgpTemporaryStopped, getShellPgpTemporaryStopped)
	// the window is used up: a read-only ask every 30 s while this notice is visible and the app is in the foreground
	useVisibleReadPoll(stopped, undefined, requestShellRetryNow)
	return (
		<div role="status" className="flex min-h-0 flex-1 flex-col items-center justify-center bg-[#071126] px-6 text-center text-white">
			<div className="w-full max-w-md rounded-3xl border border-white/15 bg-white/10 p-6 shadow-2xl backdrop-blur-xl">
				<p className="mt-3 text-sm leading-6 text-white/75">{tu(stopped ? 'pgp.temporary.stopped' : 'pgp.temporary.body')}</p>
				{stopped && (
					<button type="button" onClick={() => requestShellRetryNow()} className="mt-5 rounded-xl bg-[#2f80ed] px-4 py-2 text-sm font-medium text-white">
						{tu('pgp.temporary.retry')}
					</button>
				)}
			</div>
		</div>
	)
}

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

export function usePgpRestoreFailure(): PgpRestoreFailure | null {
	const [code, setCode] = useState<PgpRestoreFailure | null>(() => getPgpRestoreFailure())
	useEffect(() => subscribePgpRestoreFailure(setCode), [])
	return code
}

export function useShellFirstIdentity(): boolean {
	const [first, setFirst] = useState<boolean>(() => getShellFirstIdentity())
	useEffect(() => subscribeShellFirstIdentity(setFirst), [])
	return first
}

export function useFirstIdentitySetup(): FirstIdentitySetup {
	return useSyncExternalStore(subscribeFirstIdentitySetup, getFirstIdentitySetup, getFirstIdentitySetup)
}

/** QA builds: the SDK is setting up the first chat identity. No button: nothing is asked of the user. */
export function FirstIdentitySettingUpNotice() {
	return (
		<div role="status" aria-busy="true" data-testid="first-identity-setting-up" className="flex min-h-0 flex-1 flex-col items-center justify-center bg-[#071126] px-6 text-center text-white">
			<div className="w-full max-w-md rounded-3xl border border-white/15 bg-white/10 p-6 shadow-2xl backdrop-blur-xl">
				<h1 className="text-xl font-semibold">{tu('chat.identity_setting_up.title')}</h1>
				<p className="mt-2 text-sm leading-6 text-white/85">{tu('chat.identity_setting_up.body')}</p>
			</div>
		</div>
	)
}

/** QA builds: the first chat identity could not be set up (a final answer). No button, no retry, nothing is overwritten. */
export function FirstIdentityFailedNotice() {
	return (
		<div role="status" data-testid="first-identity-failed" className="flex min-h-0 flex-1 flex-col items-center justify-center bg-[#071126] px-6 text-center text-white">
			<div className="w-full max-w-md rounded-3xl border border-white/15 bg-white/10 p-6 shadow-2xl backdrop-blur-xl">
				<p className="text-sm leading-6 text-white/85">{tu('chat.first_identity_failed.body')}</p>
			</div>
		</div>
	)
}

export function useShellIdentityPending(): boolean {
	const [pending, setPending] = useState<boolean>(() => getShellIdentityPending())
	useEffect(() => subscribeShellIdentityPending(setPending), [])
	return pending
}

/**no identity source after a restart. The page shows "retry later" and guesses nothing. */
/** The chat identity is pending (first-identity rule): the copy says so; it is not an app-update notice. */
export function ShellIdentityPendingNotice() {
	return (
		<div role="status" className="flex min-h-0 flex-1 flex-col items-center justify-center bg-[#071126] px-6 text-center text-white">
			<div className="w-full max-w-md rounded-3xl border border-white/15 bg-white/10 p-6 shadow-2xl backdrop-blur-xl">
				<h1 className="text-xl font-semibold">{tu('chat.identity_pending.title')}</h1>
				<p className="mt-2 text-sm leading-6 text-white/85">{tu('chat.identity_pending.body')}</p>
			</div>
		</div>
	)
}

export function ShellIdentityRetryNotice() {
	return (
		<div role="status" className="flex min-h-0 flex-1 flex-col items-center justify-center bg-[#071126] px-6 text-center text-white">
			<div className="w-full max-w-md rounded-3xl border border-white/15 bg-white/10 p-6 shadow-2xl backdrop-blur-xl">
				<h1 className="text-xl font-semibold">{tu('chat.restore_retry.body')}</h1>
			</div>
		</div>
	)
}

/**
 * Renders the chat in place of the notice unless the shell says otherwise. Order: a closed identity module, then
 * stopped automatic retries, then the unavailable state, then the identity and restore notices.
 */
export function ShellChatGate({ children }: { children: ReactNode }) {
	const onChatRoute = typeof window !== 'undefined' && window.location.pathname.toLowerCase() === '/chat'
	const [localFirst, setLocalFirst] = useState<LocalFirstHandshake>(() => localFirstHandshakeOf(getCachedHello()))
	useEffect(() => {
		if (!isShellContext() || !onChatRoute) return
		let mounted = true
		const unsubscribe = onHelloValid((answer) => {
			if (mounted) setLocalFirst(localFirstHandshakeOf(answer))
		})
		void probeNativeCapabilities().then((answer) => {
			if (mounted) setLocalFirst(localFirstHandshakeOf(answer))
		})
		return () => { mounted = false; unsubscribe() }
	}, [onChatRoute])
	useSyncExternalStore(subscribeShellChatWarmupPreview, getShellChatWarmupPreview, () => null)
	const homeHandoff = useHomeHandoffView()
	const state = useShellChatUiState()
	const pgp = usePgpRestoreFailure()
	const pgpTemporary = usePgpTemporary()
	const pgpTemporaryStopped = useSyncExternalStore(subscribeShellPgpTemporary, getShellPgpTemporaryStopped, getShellPgpTemporaryStopped)
	const closed = useIdentityClosedState()
	const retriesStopped = useShellRetryExhausted()
	useVisibleReadPoll(retriesStopped, undefined, requestShellRetryNow)
	useVisibleReadPoll(pgpTemporaryStopped, undefined, requestShellRetryNow)
	const handoffOwner = homeHandoff.kind === 'pending' || homeHandoff.kind === 'syncing' || homeHandoff.kind === 'failed' || homeHandoff.kind === 'awaiting_init'
	const warmupOwner = handoffOwner ? homeHandoff.eoa : shellPublicEoaOrEmpty()
	const warmupGeneration = handoffOwner ? homeHandoff.generation : getHomeHandoffGeneration()
	const warmupPreview = shellChatWarmupPreviewMatches(warmupOwner, warmupGeneration)
	const gateState = handoffOwner ? 'handoff' : closed ? 'identity_closed' : retriesStopped ? 'retry_exhausted' : pgp ? 'pgp_failed' : pgpTemporary ? 'pgp_temporary' : state === 'chat_unavailable' ? 'chat_unavailable' : null
	const showGateStatus = !!gateState && gateState !== 'handoff' && gateState !== 'identity_closed' && (!warmupPreview || ['retry_exhausted', 'pgp_failed'].includes(gateState))
	const retryAllowed = gateState === 'pgp_temporary' || gateState === 'retry_exhausted' || (gateState === 'chat_unavailable' && getNativeIdentityCapability() !== 'missing')
	return (
		<>
			{isShellContext() && onChatRoute && localFirst === 'update' && (
				<div role="status" data-testid="chat-local-first-update" data-capability={LOCAL_FIRST_CHAT_CAPABILITY} className="mx-auto w-full max-w-3xl px-4 py-2 text-sm text-slate-700">
					<span>{tu('chat.local_first.update')}</span>
					<button type="button" className="ml-3 underline" onClick={() => {
						const ios = !!(window as Window & { CashTreesIOS?: unknown }).CashTreesIOS
						openExternalUrl(ios ? APP_STORE_URL : GOOGLE_PLAY_URL)
					}}>{tu('chat.local_first.update_action')}</button>
				</div>
			)}
			{handoffOwner && !warmupPreview && <HomeBridgeHandoffNotice />}
			{closed && <ShellIdentityClosedNotice inline />}
			{showGateStatus && (
				<div role="status" aria-live="polite" data-testid="chat-page-gate-status" data-state={gateState} data-warmup-preview={warmupPreview ? 'true' : 'false'} className="mx-auto w-full max-w-3xl px-4 py-2 text-sm text-slate-700">
					<span>{gateState === 'pgp_temporary' ? tu('pgp.temporary.body') : gateState === 'pgp_failed' ? tu('chat.restore_retry.body') : gateState === 'chat_unavailable' ? tu('native_not_ready_hint') : tu('pgp.temporary.stopped')}</span>
					{retryAllowed && <button type="button" className="ml-3 underline" onClick={() => gateState === 'chat_unavailable' ? requestNativeIdentityRetry() : requestShellRetryNow()}>{tu('native_not_ready_retry_action')}</button>}
				</div>
			)}
			<IdentityEntryPrompt inline />
			{children}
		</>
	)
}
