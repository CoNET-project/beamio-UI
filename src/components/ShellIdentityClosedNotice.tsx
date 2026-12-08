/**
 * the chat notices of a shell whose identity module is closed, and of a start whose automatic retries stopped.
 *
 * - Closed (`init` answered clear_failed or unregister_refused): no automatic retry and no user clear entry (J752 B). When the closed
 *   state came from an account import, the button goes back to the native import page instead (the native layer confirms there).
 * - Retries stopped (the sixth consecutive failed start): "chat is unavailable" with a manual retry.
 *
 * The copy is a placeholder pending final wording. SYNTHETIC values only.
 */
import { useEffect, useState } from 'react'
import { tu } from '../locale/beamioLocale'
import { useVisibleReadPoll } from '../hooks/useHelloWait'
import { getIdentityClosed, subscribeIdentityClosed, type IdentityClosedState } from '../services/shellIdentityClosed'
import { getShellRetryExhausted, requestShellRetryNow, subscribeShellRetryExhausted } from '../services/shellChatRetryCap'
import { requestShellImportRestoreEntry } from '../services/restoreRetryEntry'

export function useIdentityClosedState(): IdentityClosedState {
	const [state, setState] = useState<IdentityClosedState>(() => getIdentityClosed())
	useEffect(() => subscribeIdentityClosed(setState), [])
	return state
}

export function useShellRetryExhausted(): boolean {
	const [value, setValue] = useState<boolean>(() => getShellRetryExhausted())
	useEffect(() => subscribeShellRetryExhausted(setValue), [])
	return value
}

/**
 * The closed notice. The user has no clear entry here (J752 B); the import retry entry stays.
 */
export function ShellIdentityClosedNotice() {
	const closed = useIdentityClosedState()
	const [restoreLaunchFailed, setRestoreLaunchFailed] = useState(false)
	if (!closed) return null
	const fromImport = closed.source === 'import'

	return (
		<div role="status" className="flex min-h-0 flex-1 flex-col items-center justify-center bg-[#071126] px-6 text-center text-white">
			<div className="w-full max-w-md rounded-3xl border border-white/15 bg-white/10 p-6 shadow-2xl backdrop-blur-xl">
				<h1 className="text-xl font-semibold">{tu('chat.clear_failed.body')}</h1>
				{restoreLaunchFailed && fromImport && (
					<p role="alert" className="mt-3 text-sm leading-6 text-amber-200">{tu('chat.import_retry.unavailable')}</p>
				)}
				<div className="mt-5 flex flex-wrap justify-center gap-3">
					{fromImport && (
						<button
							type="button"
							onClick={() => setRestoreLaunchFailed(!requestShellImportRestoreEntry())}
							className="rounded-full bg-white px-5 py-2.5 text-sm font-semibold text-[#071126]"
						>
							{tu('chat.import_retry.entry')}
						</button>
					)}
				</div>
			</div>
		</div>
	)
}

/** The start stopped its automatic retries. The button is the manual retry. */
export function ShellRetryExhaustedNotice() {
	// the automatic retries are used up (the window, not a count): a read-only ask every 30 s while this is visible and the app is in the foreground
	useVisibleReadPoll(true, undefined, requestShellRetryNow)
	return (
		<div role="status" className="flex min-h-0 flex-1 flex-col items-center justify-center bg-[#071126] px-6 text-center text-white">
			<div className="w-full max-w-md rounded-3xl border border-white/15 bg-white/10 p-6 shadow-2xl backdrop-blur-xl">
				<h1 className="text-xl font-semibold">{tu('chat.try_later.title')}</h1>
				<p className="mt-3 text-sm leading-6 text-white/75">{tu('chat.retry_exhausted.body')}</p>
				<div className="mt-5 flex justify-center">
					<button
						type="button"
						onClick={() => requestShellRetryNow()}
						className="rounded-full bg-white px-5 py-2.5 text-sm font-semibold text-[#071126]"
					>
						{tu('retry')}
					</button>
				</div>
			</div>
		</div>
	)
}
