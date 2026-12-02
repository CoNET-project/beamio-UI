/**
 * Send notices of the chat page are shown under their own message bubble (project decision 2026-12-02: a send error is not a banner at the bottom).
 * The page keeps one map from message id to its notice; these functions are pure, so the rule is tested without rendering the page.
 */
export type BubbleNotes = Readonly<Record<string, string>>

/** the notice of a message: set (or replaced) for that message only */
export function withBubbleNote(notes: BubbleNotes, id: string, text: string): BubbleNotes {
	return notes[id] === text ? notes : { ...notes, [id]: text }
}

/** the notice of a message removed; the same map when there is none */
export function withoutBubbleNote(notes: BubbleNotes, id: string): BubbleNotes {
	if (!(id in notes)) return notes
	const next: Record<string, string> = { ...notes }
	delete next[id]
	return next
}

/**
 * the sendError a failed message keeps: the code of the attempt, or `send_failed` when the attempt gave none (the bubble then shows "Not delivered. Tap the message to retry.")
 */
export function failureCodeOf(code: string | undefined | null): string {
	return code ? code : 'send_failed'
}
