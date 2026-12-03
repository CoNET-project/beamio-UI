/** Finish local media and UI in this turn. Delivery may time out, independently of the call page. */
export function finishVoiceCallLocally(teardown: () => void, deliverEnd: () => Promise<void>): void {
	teardown()
	void Promise.resolve().then(deliverEnd).catch(() => {
		/* Best-effort; the relay watchdog covers lost peer notification. */
	})
}
