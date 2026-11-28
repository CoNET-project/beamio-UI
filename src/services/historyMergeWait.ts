/** The page's state update runs after the batch is queued: the check is repeated for a short while before the merge counts as not done. */
export async function waitForHistoryMerge(merged: () => boolean, tries = 20, stepMs = 50): Promise<boolean> {
	for (let i = 0; i < tries; i += 1) {
		if (merged()) return true
		await new Promise<void>((resolve) => setTimeout(resolve, stepMs))
	}
	return merged()
}
