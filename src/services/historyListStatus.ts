/**
 * What the chat list shows while the full history read of a shell settles. 'loading' until the read has settled; 'settled' when the whole
 * history is merged or confirmed empty; 'error' when it could not be read or merged in full (the list offers a retry; it is not an empty
 * history). A browser is always 'settled' (its list is unchanged).
 */
import type { CorpusReadStatus } from './historyCorpusRead'
import { isShellContext } from './shellContext'
import { publishNativePwaLog } from '@/utils/cashTreesNativePwaLog'

let status: CorpusReadStatus = 'loading'
const listeners = new Set<(s: CorpusReadStatus) => void>()

export function getHistoryListStatus(): CorpusReadStatus {
	return isShellContext() ? status : 'settled'
}
export function setHistoryListStatus(next: CorpusReadStatus): void {
	if (next === status) return
	status = next
	// a change of what the list shows reaches the native log (a device capture shows when "Loading conversations…" ended)
	publishNativePwaLog('info', `[history] list status ${next}`)
	for (const l of [...listeners]) l(next)
}
export function subscribeHistoryListStatus(l: (s: CorpusReadStatus) => void): () => void {
	listeners.add(l)
	return () => {
		listeners.delete(l)
	}
}
const retryListeners = new Set<() => void>()
/** The list's retry button. */
export function requestHistoryRetry(): void {
	for (const l of [...retryListeners]) l()
}
export function onHistoryRetryRequested(l: () => void): () => void {
	retryListeners.add(l)
	return () => {
		retryListeners.delete(l)
	}
}
/** What a retry does: the history is loaded again, and the full read starts over. */
export function connectHistoryRetry(load: () => unknown, retry: () => void): () => void {
	return onHistoryRetryRequested(() => {
		void load()
		retry()
	})
}
export function resetHistoryListStatusForTest(): void {
	status = 'loading'
	listeners.clear()
	retryListeners.clear()
}
