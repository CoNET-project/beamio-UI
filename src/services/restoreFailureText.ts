/**
 * The in-page failure line of the restore page (P3, decided J16／J20; outline r7 §3.5).
 *
 * A failed restore shows the system error text (name and message only, one line, no URL, no stack, length limited), and a failed local
 * write also shows the storage hint after it. Internal codes thrown by the restore flow itself keep the existing fixed line. This is
 * used in the browser; the shell uses restoreShellFailureLine (J54: system text, then the fixed line, no hint).
 *
 * Pure functions, so the rule can be tested without React.
 */

/** Codes the restore flow throws itself. They are never shown as copy. */
const INTERNAL_CODE = /^(restore_[a-z_]+|secret_would_be_lost|explicit_restore_[a-z_]+|wallet_owner_route_[a-z_]+|\[persistAndVerifyLocalWallet\])/

export const RESTORE_FAILURE_MAX_CHARS = 160

export const RESTORE_STORAGE_HINT_KEY = 'restore_storage_full_hint'
export const RESTORE_FIXED_LINE_KEY = 'something_went_wrong_while_restoring_your_wallet'

function messageOf(ex: unknown): string {
	if (typeof ex === 'string') return ex
	if (ex && typeof ex === 'object' && typeof (ex as { message?: unknown }).message === 'string') {
		return (ex as { message: string }).message
	}
	return ''
}

function nameOf(ex: unknown): string {
	if (ex && typeof ex === 'object' && typeof (ex as { name?: unknown }).name === 'string') {
		const name = (ex as { name: string }).name.trim()
		return /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(name) ? name : ''
	}
	return ''
}

/**
 * The shown system error text: `name: message`, taken from the first line only (a stack or a second line is dropped), with every URL removed,
 * whitespace collapsed and the length limited. Empty when nothing usable is left.
 */
export function systemErrorText(ex: unknown): string {
	const firstLine = messageOf(ex).split(/\r?\n/)[0] ?? ''
	const withoutUrl = firstLine.replace(/\b(?:https?|wss?|ftp|file):\/\/\S+/gi, ' ')
	const message = withoutUrl.replace(/\s+/g, ' ').trim()
	const name = nameOf(ex)
	const text = name && message ? `${name}: ${message}` : message || name
	if (!text) return ''
	return text.length > RESTORE_FAILURE_MAX_CHARS ? `${text.slice(0, RESTORE_FAILURE_MAX_CHARS - 1)}…` : text
}

/**
 * The in-page line for a failed restore.
 * - an internal code → the existing fixed line, no hint;
 * - a system error → its text; a failed local write (`localWrite`) also gets the storage hint after the text.
 */
export function restoreFailureLine(ex: unknown, opts: { localWrite: boolean }, tu: (key: string) => string): string {
	const fixed = tu(RESTORE_FIXED_LINE_KEY)
	if (INTERNAL_CODE.test(messageOf(ex).trim())) return fixed
	const original = systemErrorText(ex)
	if (!opts.localWrite) return original || fixed
	const hint = tu(RESTORE_STORAGE_HINT_KEY)
	return original ? `${original} ${hint}` : `${fixed} ${hint}`
}

/**
 * The in-page line for a failed restore in the shell (J54, PM 2026-12-05): the system error text, then the existing fixed line.
 * No storage hint and no new copy. An internal code shows the fixed line only. The text is the same systemErrorText as the browser's
 * (name and message, one line, no URL, length limited).
 */
export function restoreShellFailureLine(ex: unknown, tu: (key: string) => string): string {
	const fixed = tu(RESTORE_FIXED_LINE_KEY)
	if (INTERNAL_CODE.test(messageOf(ex).trim())) return fixed
	const original = systemErrorText(ex)
	return original ? `${original} ${fixed}` : fixed
}
