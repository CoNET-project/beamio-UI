/**
 * Static wiring check (2026-11-20): a looked-up tag that differs from the declared tag after ringing revokes the ring.
 * The App and the chat page close their layers and the App records the call as cancelled. Reads the sources only.
 */
import { readFileSync } from 'fs'
import { join } from 'path'

const read = (rel: string) => readFileSync(join(__dirname, '..', rel), 'utf8')

describe('late tag mismatch revokes the ring (static)', () => {
	test('App: the ring branch calls the pure revoke helper and returns when revoked (behaviour is in voiceRingRevoke.test.ts)', () => {
		const app = read('App.tsx')
		const at = app.indexOf('revokeRingForLateTag(signal, tag, {')
		expect(at).toBeGreaterThan(-1)
		const block = app.slice(at, at + 1100)
		expect(block).toContain('dismissNative: (callId, sessionId) => dismissRevokedIncomingCall(callId, sessionId)')
		expect(block).toContain('markTerminal: (callId, sessionId) => markVoiceCallTerminal(callId, sessionId)')
		expect(block).toContain('forget: (callId, sessionId) => forgetIncomingVoiceOffer(callId, sessionId)')
		expect(block).toContain("new CustomEvent('beamio-incoming-ring-revoked'")
		expect(app).toContain("if (revoked) {")
		expect(app).toContain("window.addEventListener('beamio-incoming-ring-revoked', onRingRevoked)")
		expect(app).toContain("status: 'declined'")
	})
	test('chat page: a forgotten offer clears its layer through the in-memory notification', () => {
		const chat = read('pages/chat/chat.tsx')
		const session = read('utils/voiceCallSession.ts')
		const forget = session.slice(session.indexOf('export function forgetIncomingVoiceOffer'), session.indexOf('const nativeIncomingVoiceRetryTimers'))
		expect(forget).toContain('incomingVoiceOffersByHandle.delete(signal.sessionId)')
		// the in-memory notification goes through notifyIncomingVoiceOfferChanged (a microtask dispatch); the dispatch itself is checked in that helper
		expect(forget).toContain('notifyIncomingVoiceOfferChanged()')
		const notify = session.slice(session.indexOf('function notifyIncomingVoiceOfferChanged'), session.indexOf('export function rememberedRingingV4Offers'))
		expect(notify).toContain('window.dispatchEvent(new Event(INCOMING_VOICE_OFFER_AVAILABLE))')
		const receive = chat.slice(chat.indexOf('// App admits offers globally'), chat.indexOf('const acceptVoiceCall ='))
		expect(receive).toContain('window.addEventListener(INCOMING_VOICE_OFFER_AVAILABLE, refresh)')
		// no admitted offer is left to ring: the previous proto-4 offer is cleared (the in-memory store is read by the refresh, not here)
			expect(receive).toMatch(/setIncomingVoiceOffer\(previous => previous\?\.proto === 4 \? null : previous\)/)
		expect(receive).not.toContain('reportNativeIncomingSystemCall')
	})
})
