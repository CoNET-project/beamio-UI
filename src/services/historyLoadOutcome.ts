/**
 * Whether the client's last full history load handed over the whole history.
 * 'unknown': no full load has answered yet. 'incomplete': it failed (a native module answers `sync_failed` when the history was not
 * read in full). 'complete': it answered without a failure. A load of one peer says nothing about the whole history.
 */
export type HistoryLoadOutcome = 'unknown' | 'complete' | 'incomplete'

export interface HistoryLoadOutcomeSource {
	loadOutcome?: () => HistoryLoadOutcome
	onLoadOutcome?: (cb: (outcome: HistoryLoadOutcome) => void) => () => void
}

export function createLoadOutcomeTracker(): Required<HistoryLoadOutcomeSource> & { note: (outcome: HistoryLoadOutcome) => void } {
	let current: HistoryLoadOutcome = 'unknown'
	const listeners = new Set<(outcome: HistoryLoadOutcome) => void>()
	return {
		loadOutcome: () => current,
		onLoadOutcome(cb) {
			listeners.add(cb)
			return () => {
				listeners.delete(cb)
			}
		},
		note(outcome) {
			current = outcome
			for (const cb of [...listeners]) {
				try {
					cb(outcome)
				} catch {
					/* one subscriber's failure does not stop the others */
				}
			}
		},
	}
}
