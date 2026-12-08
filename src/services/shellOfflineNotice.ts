/**
 * Offline copy: the offline copy flag. On when a start's PGP evaluation answers `failed` without failureClass (no local data and
 * offline or IPFS fault); it shows in the existing retry position at once. Off on any other answer and when the identity is ready.
 */
let offline = false
const listeners = new Set<(value: boolean) => void>()

export function getShellOfflineNotice(): boolean {
	return offline
}

export function setShellOfflineNotice(next: boolean): void {
	if (next === offline) return
	offline = next
	for (const listener of [...listeners]) listener(next)
}

export function subscribeShellOfflineNotice(listener: (value: boolean) => void): () => void {
	listeners.add(listener)
	return () => {
		listeners.delete(listener)
	}
}
