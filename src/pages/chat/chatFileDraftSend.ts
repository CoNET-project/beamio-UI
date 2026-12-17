/**
 * Send gate for file drafts (chat.tsx sendFileDrafts). No React here: the screen supplies the callbacks.
 *
 * - One send at a time: a tap while the drafts wait for the shell's entry nodes is ignored, so nothing is enqueued twice.
 * - The wait is the caller's waitForNodes (waitNodesForAction(SEND_ACTION_WAIT_MS)). While it runs the drafts are flagged as waiting.
 *   The flag is written through the setWaiting the send was started with, i.e. the conversation the drafts belong to.
 * - When the nodes arrive inside the wait, the drafts are sent once through dispatch (no retry loop).
 * - On timeout the drafts stay ready and onTimeout shows the retry text; nothing is sent again automatically.
 * - invalidate() abandons a wait (session switch, account switch, unmount): the flag is cleared on the conversation it was set in,
 *   the result is discarded, nothing is sent, and the drafts stay ready. A late result never sends.
 * - A draft that is already being dispatched is claimed, so a later tap cannot pick it up again.
 */

export type DraftSendOutcome = 'busy' | 'skipped' | 'timeout' | 'abandoned' | 'sent'

export type FileDraftLike = { id: string }

export type WaitingWriter = (ids: string[], waiting: boolean) => void

export type FileDraftSendDeps<D extends FileDraftLike> = {
	/** The latest drafts that are ready to send (status ready and a manifest). */
	readReadyDrafts: () => D[]
	onTimeout: () => void
	dispatch: (drafts: D[]) => Promise<void>
}

export type FileDraftSendGate<D extends FileDraftLike> = {
	/**
	 * waitForNodes is the screen's wait for the shell's entry nodes; setWaiting writes the waiting flag of the conversation
	 * the drafts were listed in (the same writer is used to clear it, even after that conversation was left).
	 */
	send: (waitForNodes: () => Promise<boolean>, setWaiting: WaitingWriter) => Promise<DraftSendOutcome>
	invalidate: () => void
	isWaiting: () => boolean
}

export function createFileDraftSendGate<D extends FileDraftLike>(deps: FileDraftSendDeps<D>): FileDraftSendGate<D> {
	let waiting: { ids: string[]; setWaiting: WaitingWriter } | null = null
	const claimed = new Set<string>()

	return {
		async send(waitForNodes: () => Promise<boolean>, setWaiting: WaitingWriter): Promise<DraftSendOutcome> {
			if (waiting) return 'busy'
			const ready = deps.readReadyDrafts().filter(draft => !claimed.has(draft.id))
			if (!ready.length) return 'skipped'
			const mine = { ids: ready.map(draft => draft.id), setWaiting }
			waiting = mine
			setWaiting(mine.ids, true)
			const nodesReady = await waitForNodes()
			// invalidate() cleared this wait: the result is late and must not send
			if (waiting !== mine) return 'abandoned'
			waiting = null
			setWaiting(mine.ids, false)
			if (!nodesReady) {
				deps.onTimeout()
				return 'timeout'
			}
			const jobs = deps.readReadyDrafts().filter(draft => mine.ids.includes(draft.id) && !claimed.has(draft.id))
			if (!jobs.length) return 'skipped'
			for (const job of jobs) claimed.add(job.id)
			try {
				await deps.dispatch(jobs)
			} finally {
				for (const job of jobs) claimed.delete(job.id)
			}
			return 'sent'
		},
		invalidate(): void {
			if (!waiting) return
			waiting.setWaiting(waiting.ids, false)
			waiting = null
		},
		isWaiting(): boolean {
			return waiting !== null
		},
	}
}

/**
 * Error text for a native capture result that is not ok. The photo picker has its own text: it is never the camera text,
 * and a cancelled pick shows nothing. Camera results keep their existing texts.
 */
export function nativeCaptureErrorText(action: string | undefined, error: string | undefined): string | null {
	if (action === 'photoPicker') {
		return error === 'cancelled' ? null : 'The selected photo or video could not be read. Please try again.'
	}
	return error === 'cancelled' ? 'Camera capture was cancelled.' : 'Camera capture failed. Please try again.'
}
