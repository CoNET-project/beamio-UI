export function createOneShotStarter(loadApplication: () => void): () => boolean {
	let started = false
	return () => {
		if (started) return false
		// Lock before evaluation: a partial module-evaluation failure must not be retried.
		started = true
		loadApplication()
		return true
	}
}

const startOriginalApplication = createOneShotStarter(() => require('../index'))

/** Synchronously evaluates the original application entry only after the QA gate rechecks its owner. */
export function startExistingPwaOnce(): boolean {
	// Deliberately a synchronous require inside the called function. Do not replace with
	// `await import('../index')`: that would evaluate the existing startup before its caller's post-load check.
	return startOriginalApplication()
}
