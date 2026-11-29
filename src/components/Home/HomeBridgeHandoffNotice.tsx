import { useSyncExternalStore } from 'react'
import { tu } from '@/locale/beamioLocale'
import { requestShellImportRestoreEntry } from '@/services/restoreRetryEntry'
import {
	retryHomeBridgeHandoff,
	retryHomeHandoffChatInit,
	subscribeHomeHandoffView,
	getHomeHandoffView,
	type HomeHandoffView,
} from '@/services/homeBridgeHandoff'

/** Keeps the current PWA wallet visible as pending until its own shell write and chat init are confirmed. */
export default function HomeBridgeHandoffNotice() {
	const view = useSyncExternalStore(subscribeHomeHandoffView, getHomeHandoffView, getHomeHandoffView)
	if (view.kind === 'idle' || view.kind === 'ready') return null
	return (
		<div role="status" className="mx-auto w-full max-w-xl px-4 py-3 text-center text-sm text-slate-800" data-handoff-generation={view.generation}>
			<HandoffCopy view={view} />
			{view.kind === 'failed' && view.code.startsWith('init:') ? (
				<div className="mt-2 flex flex-wrap justify-center gap-2">
					{view.origin === 'import' ? (
						<button type="button" className="rounded-xl bg-white px-4 py-2 font-medium text-[#071126]" onClick={() => requestShellImportRestoreEntry()}>
							{tu('chat.import_retry.entry')}
						</button>
					) : null}
					<button type="button" className="rounded-xl bg-[#2f80ed] px-4 py-2 font-medium text-white" onClick={() => retryHomeHandoffChatInit()}>
						{tu('home_handoff_start_retry')}
					</button>
				</div>
			) : view.kind === 'failed' ? (
				<button type="button" className="mt-2 rounded-xl bg-[#2f80ed] px-4 py-2 font-medium text-white" onClick={() => void retryHomeBridgeHandoff()}>
					{tu('home_handoff_retry')}
				</button>
			) : null}
		</div>
	)
}

function HandoffCopy({ view }: { view: Exclude<HomeHandoffView, { kind: 'idle' | 'ready' }> }) {
	if (view.kind === 'awaiting_init' || (view.kind === 'failed' && view.code.startsWith('init:'))) {
		return <><h2 className="font-semibold">{tu('home_handoff_starting.title')}</h2><p className="mt-1">{tu('home_handoff_starting.body')}</p></>
	}
	return <><h2 className="font-semibold">{tu('home_handoff_pending.title')}</h2><p className="mt-1">{tu('home_handoff_pending.body')}</p></>
}
