/**
 * @jest-environment node
 *
 * The listen-only Android client (no chat channel in the shell) never loads the history, so its load outcome is
 * 'unknown'. It is not the generic fallback 'complete': an empty read from it must not be shown as "no history".
 */
import { createAndroidNativeChatClient } from './androidNativeChatClient'
import { loadOutcomeOfClient } from './historyLoadOutcome'
import type { NativeChatConfig } from './nativeConetChatTransport'

;(globalThis as unknown as { window: EventTarget }).window = new EventTarget()

describe('listen-only Android client: history load outcome', () => {
	const config = {} as NativeChatConfig

	it('reports unknown, never complete, so the page does not take its empty read for "no history"', async () => {
		const client = createAndroidNativeChatClient(config)
		expect(loadOutcomeOfClient(client)).toBe('unknown')
		expect(await client.history.read({} as never)).toEqual([])
		expect(loadOutcomeOfClient(client)).toBe('unknown')
	})

	it('a generic client that reports no outcome still counts as complete (the global fallback is unchanged)', () => {
		expect(loadOutcomeOfClient({ history: {} })).toBe('complete')
	})
})
