// Local browser access only. Ordinary hang-up keeps the generation so a pending
// invitation can still be cancelled. A lock or logout invalidates even retired calls.
let generation = 0
export const browserVoiceAccessGeneration = () => generation

const listeners = new Set<() => void>()
export function onBrowserVoiceAccessLoss(listener: () => void): () => void {
	listeners.add(listener)
	return () => { listeners.delete(listener) }
}

export function invalidateBrowserVoiceAccess(): void {
	generation++
	for (const listener of listeners) {
		try { listener() } catch {
			// Keep tearing down without exposing caller or wallet data.
			console.warn('Browser voice access cleanup failed')
		}
	}
}
