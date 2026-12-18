/**
 * Status-label rule: while a text waits for the entry nodes the bubble reads `Reconnecting…` (approved text, U+2026).
 * A wait that expired is a failure (failed, red, Retry), never success.
 */
import { sendStatusLabel } from './sendStatusLabel'

describe('bubble status label while waiting for nodes', () => {
	it('a sending message that waits for the entry nodes reads Reconnecting… with U+2026', () => {
		expect(sendStatusLabel('sending', true)).toBe('Reconnecting…')
	})

	it('a sending message that is really in flight keeps Sending…', () => {
		expect(sendStatusLabel('sending', false)).toBe('Sending…')
	})

	it('an expired wait is failed, never sent', () => {
		expect(sendStatusLabel('failed', false)).toBe('failed')
		expect(sendStatusLabel('sent', false)).toBe('Sent')
	})
})
