/**
 * @jest-environment node
 *
 * D556 item 3: the relay key check is wired into the pages, not only into the controller. A static check of the call sites, in the
 * order A1-1 fixes: signature verified (earlier) -> busy -> relay key check -> ring.
 */
import { readFileSync } from 'fs'
import { resolve } from 'path'

const read = (file: string) => readFileSync(resolve(__dirname, '../..', file), 'utf8')

describe('relay key check call sites', () => {
	const app = read('src/App.tsx')

	test('App refuses an offer whose relay keys fail the check, after the busy decision and before any ring', () => {
		const busy = app.indexOf('} else if (busyHere) {')
		const check = app.indexOf('await declineWhenRelayCheckFails(signal as never')
		const ring = app.indexOf('rememberIncomingVoiceOffer(signal)\n\t\t\t\t\t\tconst provenAddress')
		expect(busy).toBeGreaterThan(0)
		expect(check).toBeGreaterThan(busy)
		expect(ring).toBeGreaterThan(check)
		const branch = app.slice(check, ring)
		expect(branch).toContain("'declined'")
		expect(branch).toContain("status: 'declined'")
		expect(branch).not.toContain('reportNativeIncomingSystemCall')
	})

	test('the chat page ends the caller as connection_lost when the controller reports the failed check, and keeps that text', () => {
		const chat = read('src/pages/chat/chat.tsx')
		expect(chat).toContain("onRelayCheckFailed: browserCall ? identity => { acceptBrowserVoiceTerminal({ ...identity, cause: 'connection_lost' }) } : undefined")
		expect(chat).toContain('if (controller.relayCheckFailed) return')
	})
})
