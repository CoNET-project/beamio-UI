/**
 * 0.53.39 (item 3): the state of a save that did not complete (the record was refused or could not be written). It holds
 * only a flag and a retry callback; it never holds the record or any secret. The notice is shown by the existing ShellSyncNotice position.
 */
import { useSyncExternalStore } from 'react'

let failed = false
let failedName: string | null = null
let retryFn: (() => Promise<boolean>) | null = null
const listeners = new Set<() => void>()

/**
 * 0.53.102: the fixed set of failure names the save path can produce, shown as a small code on the notice (a name only: no message, no value,
 * no path). Any other failure is shown as `unknown`. Closed set: a new name is a change to this list.
 */
const PERSIST_FAILURE_NAMES: ReadonlySet<string> = new Set([
	'pgp_field_not_allowed',
	'pgp_private_in_payload',
	'page_idb_unknown',
	'page_record_overwrite_refused',
	'too_large',
	'chats_floor',
	'explicit_restore_owner_scope_mismatch',
])

/** The printable name of a save failure: the leading code of an Error message when it is in the fixed set, otherwise `unknown`. */
export function persistFailureName(err: unknown): string {
	if (!(err instanceof Error)) return 'unknown'
	const head = String(err.message ?? '').split(':')[0]?.trim() ?? ''
	return PERSIST_FAILURE_NAMES.has(head) ? head : 'unknown'
}

const emit = (): void => {
	listeners.forEach((l) => l())
}

/** The save did not complete: the data on disk is unchanged. `name` is the printable failure name (persistFailureName), or none. */
export function setPersistFailed(name?: string): void {
	const next = name !== undefined && PERSIST_FAILURE_NAMES.has(name) ? name : name !== undefined ? 'unknown' : null
	if (failed && next === failedName) return
	failed = true
	failedName = next
	emit()
}

/** The save completed: the notice goes away. */
export function clearPersistFailed(): void {
	if (!failed) return
	failed = false
	failedName = null
	emit()
}

export function isPersistFailed(): boolean {
	return failed
}

/** The printable failure name of the current notice, or null when none was given. */
export function persistFailedName(): string | null {
	return failedName
}

export function usePersistFailedName(): string | null {
	return useSyncExternalStore(subscribePersistNotice, persistFailedName, persistFailedName)
}

/** The writer registers how to save again: it resolves once the save has settled (true: written, false: not written). Null when nothing can retry. */
export function setPersistRetry(fn: (() => Promise<boolean>) | null): void {
	retryFn = fn
}

/** H47: a retry is in flight (the notice shows Retrying… and its button is disabled). */
let retryInFlight: Promise<boolean> | null = null
let retrying = false

/**
 * Runs the registered retry once and waits for its settlement. A second call while one is in flight returns the same promise: no second save.
 * Resolves false when none is registered, when the save throws, or when it is not written. The notice clears only through clearPersistFailed.
 */
export function retryPersist(): Promise<boolean> {
	if (retryInFlight) return retryInFlight
	const fn = retryFn
	if (!fn) return Promise.resolve(false)
	retrying = true
	emit()
	const run = async (): Promise<boolean> => {
		try {
			return (await fn()) === true
		} catch {
			return false
		}
	}
	const pending: Promise<boolean> = run().then((ok) => {
		retrying = false
		retryInFlight = null
		emit()
		return ok
	})
	retryInFlight = pending
	return pending
}

export function isPersistRetrying(): boolean {
	return retrying
}

export function usePersistRetrying(): boolean {
	return useSyncExternalStore(subscribePersistNotice, isPersistRetrying, isPersistRetrying)
}

export function subscribePersistNotice(listener: () => void): () => void {
	listeners.add(listener)
	return () => {
		listeners.delete(listener)
	}
}

/** For tests: back to the start state. */
export function resetPersistNotice(): void {
	failed = false
	failedName = null
	retryFn = null
	retryInFlight = null
	retrying = false
	emit()
}

export function usePersistNoticeFailed(): boolean {
	return useSyncExternalStore(subscribePersistNotice, isPersistFailed, isPersistFailed)
}
