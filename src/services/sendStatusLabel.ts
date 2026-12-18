/**
 * The bubble status text of an own text message. `Reconnecting…` is the approved text for a send that waits for the entry nodes.
 * An expired wait is `failed` (red, Retry); it never reads as sent.
 */
export function sendStatusLabel(status: string, waitingForNodes: boolean): string {
	if (status === 'sending') return waitingForNodes ? 'Reconnecting…' : 'Sending…'
	if (status === 'sent') return 'Sent'
	return status
}
