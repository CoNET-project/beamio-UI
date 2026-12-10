/**
 * @jest-environment node
 *
 * D556 item 3: the relay key check is wired into the pages, not only into the controller. A static check of the call sites, in the
 * order P6: signature verified (earlier) -> busy -> caller key -> relay key check -> ring.
 */
import { readFileSync } from 'fs'
import { resolve } from 'path'

const read = (file: string) => readFileSync(resolve(__dirname, '../..', file), 'utf8')

describe('relay key check call sites', () => {
	const app = read('src/App.tsx')

	test('App detaches caller key and relay checks from the inbound queue after the busy decision', () => {
		const busy = app.indexOf('} else if (busyHere) {')
		const check = app.indexOf('void checkIncomingVoiceOffer({')
		const ring = app.indexOf('rememberIncomingVoiceOffer(signal)', check)
		const consume = app.indexOf('consumeV4Voice()', ring)
		expect(busy).toBeGreaterThan(0)
		expect(check).toBeGreaterThan(busy)
		expect(ring).toBeGreaterThan(check)
		const branch = app.slice(check, ring)
		expect(branch).toContain('resolveTrustedRoute')
		expect(branch).toContain('offerRelaysAreInfrastructure')
		expect(branch).toContain("persistIncomingVoiceRecord(signal, 'failed', 'key_mismatch')")
		expect(branch).toContain("persistIncomingVoiceRecord(signal, 'declined')")
		expect(branch).not.toContain('reportNativeIncomingSystemCall')
		expect(branch).toContain("'key_mismatch'")
		expect(branch).not.toMatch(/await\s+checkIncomingVoiceOffer/)
		expect(branch).toContain(').then(async outcome =>')
		expect(consume).toBeGreaterThan(ring)
		expect(app.slice(consume, consume + 80)).toContain('continue')
	})

	test('the chat page ends the caller as connection_lost when the controller reports the failed check, and keeps that text', () => {
		const chat = read('src/pages/chat/chat.tsx')
		expect(chat).toContain("onRelayCheckFailed: browserCall ? identity => { acceptBrowserVoiceTerminal({ ...identity, cause: 'connection_lost' }) } : undefined")
		expect(chat).toContain('if (controller.relayCheckFailed) return')
	})
})
