/**
 * The fixed failure codes of the history commands (TABLE-history-return-format-j71-20261205-r2, sections 2 and 4).
 * A failed command answers `ok:false` with one of these codes. No free-text error message reaches the page, and a lock is never an error.
 * Pure helpers: used by the worker (history commands) and by the page-side bridge (ChatHistoryBridge).
 */

export const HISTORY_FAILURE_CODES = ['history_read_failed', 'history_load_incomplete', 'history_owner_changed', 'bad_request'] as const
export type HistoryFailureCode = (typeof HISTORY_FAILURE_CODES)[number]

/** historyRead is `read`; historyLoad is `load`; historyLocalOpen and historyLocalLoadOlder are `page`. */
export type HistoryOp = 'read' | 'load' | 'page'

const isFixedCode = (value: string): value is HistoryFailureCode => (HISTORY_FAILURE_CODES as readonly string[]).includes(value)

/**
 * The code of a failed history command. A fixed code is kept as it is. Bad arguments (`cursor_invalid`) are `bad_request`.
 * Anything else is the operation's own failure: `history_load_incomplete` for a load, `history_read_failed` for a read or a page.
 */
export function historyFailureCode(op: HistoryOp, cause: unknown): HistoryFailureCode {
	const message = cause instanceof Error ? cause.message : typeof cause === 'string' ? cause : ''
	if (isFixedCode(message)) return message
	const code = (cause as { code?: unknown } | null | undefined)?.code
	if (message === 'cursor_invalid' || code === 'cursor_invalid') return 'bad_request'
	return op === 'load' ? 'history_load_incomplete' : 'history_read_failed'
}

/** The library's own answer while the subkeys are not delivered: a wait, not an error. */
export const isLockedCause = (cause: unknown): boolean => (cause instanceof Error ? cause.message : cause) === 'locked'
