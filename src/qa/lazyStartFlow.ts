export type LazyStartResult = 'started' | 'blocked' | 'failed'

/** Owns one asynchronous setup-to-app handoff and ignores a loader that returns after cancellation. */
export function createLazyStartFlow<T>(
	load: () => Promise<T>,
	canCommit: () => boolean,
	start: (loaded: T) => void,
): { proceed(): Promise<LazyStartResult>; cancel(): void } {
	let cancelled = false
	let loading = false
	let started = false
	return {
		cancel(): void { cancelled = true },
		async proceed(): Promise<LazyStartResult> {
			if (cancelled || loading || started || !canCommit()) return 'blocked'
			loading = true
			try {
				const loaded = await load()
				if (cancelled || started || !canCommit()) return 'blocked'
				started = true
				start(loaded)
				return 'started'
			} catch {
				return 'failed'
			} finally {
				loading = false
			}
		},
	}
}
