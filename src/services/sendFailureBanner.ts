/**
 * The send-failure banner of the chat page (sendStatus rule, beamio-conet-chat-protocol.mdc core principle 24).
 *
 * A banner that a failed send raised remembers its own text. A later successful send clears the banner only while the banner on screen still IS that text:
 * an unrelated error (for example chat.send.not_saved) is never cleared, and a banner the user dismissed leaves nothing to clear.
 * Pure: the page keeps one instance in a ref and passes the banner text it reads through `clearIfOurs`.
 */
export interface SendFailureBanner {
	/** a send failure produced this banner: remember its text and return it for display */
	raise(text: string): string
	/** the banner text to show after a successful send: the failure banner is removed when it is still on screen, anything else is kept */
	clearIfOurs(current: string | null): string | null
	/** the user dismissed the banner: nothing is left to clear */
	dismiss(): void
}

export function createSendFailureBanner(): SendFailureBanner {
	let raised: string | null = null
	return {
		raise(text) {
			raised = text
			return text
		},
		clearIfOurs(current) {
			return raised !== null && current === raised ? null : current
		},
		dismiss() {
			raised = null
		},
	}
}
