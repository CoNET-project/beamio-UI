/**
 * Static pins for the pre-connect cancel wiring (Chat call protocol §5A). Each pin is a source-text match on a call site, so
 * removing one turns this file red; a pin proves the text is present, not that it runs. The runtime behaviour of the verifier
 * and of the caller's controller is covered by voicePreconnectCancel*.test.ts and voiceCallController.preconnectCancel.test.ts.
 * The send and page wiring (chat page and App) has no runtime test yet: see the receipt.
 */
import * as fs from 'fs'
import * as path from 'path'

const chat = fs.readFileSync(path.join(__dirname, '../pages/chat/chat.tsx'), 'utf8')
const app = fs.readFileSync(path.join(__dirname, '../App.tsx'), 'utf8')

describe('caller: hang-up, ring timeout, dial and shell local hang-up send the cancel', () => {
	test('the hang-up path sends for a page hang-up or a ring timeout of an unanswered V4 outgoing call', () => {
		expect(chat).toContain('preconnectCancelDue({ browserEnd, proto: offerForHangup?.proto')
		expect(chat).toContain('offer: { ...offerForHangup, to: toAddress }')
	})
	test('a browser caller hung up (or timed out) before the answer sends the cancel before the browser early return', () => {
		const sendAt = chat.indexOf('void sendBrowserPreAnswerCancel({')
		const returnAt = chat.indexOf('if (finishBrowserVoiceCall(browserCall, {')
		expect(sendAt).toBeGreaterThan(-1)
		expect(returnAt).toBeGreaterThan(sendAt)
		expect(chat.slice(sendAt, returnAt)).toContain('wasConnected: voiceCallAnsweredRef.current')
	})
	test('the browser ring timer ends the call with timed_out and notifies the peer (the timeout entry)', () => {
		expect(chat).toContain("void endVoiceCallRef.current('timed_out', true)")
	})
	test('the dial path sends once the offer has been handed (after the post result)', () => {
		expect(chat).toContain('if (channel) void sendPreconnectCancelRef.current(')
		expect(chat).toContain('onEndedAfterOffer: offer => void sendPreconnectCancelRef.current(offer, true)')
	})
	test('the shell local hang-up and a relay-failure end (voice_accept_or_relay_failed, B6 §7) share one judgment limited to an unanswered call', () => {
		expect(chat).toContain("(detail.cause === 'local_hangup' || detail.cause === 'voice_accept_or_relay_failed') && !voiceCallAnsweredRef.current")
	})
	test('an answered call never sends the pre-connect cancel on a relay failure: every voice_accept_or_relay_failed test sits in an if-condition that carries !voiceCallAnsweredRef.current', () => {
		const literal = "'voice_accept_or_relay_failed'"
		const sites: number[] = []
		for (let at = chat.indexOf(literal); at > -1; at = chat.indexOf(literal, at + 1)) sites.push(at)
		expect(sites.length).toBeGreaterThan(0)
		for (const at of sites) {
			const ifAt = chat.lastIndexOf('if (', at)
			const condEnd = chat.indexOf(') {', at)
			expect(ifAt).toBeGreaterThan(-1)
			expect(condEnd).toBeGreaterThan(at)
			const condition = chat.slice(ifAt, condEnd)
			expect(condition).toContain("detail.cause === 'voice_accept_or_relay_failed'")
			expect(condition).toContain('!voiceCallAnsweredRef.current')
		}
	})
})

describe('callee: a verified cancel releases an accept in flight and is recorded by class', () => {
	test('App dispatches the verified pre-connect cancel to the chat page', () => {
		expect(app).toContain("window.dispatchEvent(new CustomEvent('beamio-voice-incoming-cancelled'")
	})
	test('the chat page ends the accept or ringing call on that event', () => {
		expect(chat).toContain("window.addEventListener('beamio-voice-incoming-cancelled', onIncomingCancelled)")
		expect(chat).toContain("void endVoiceCall('cancelled', false, { callId: detail.callId, sessionId: detail.sessionId, peerAddress: incomingVoiceOffer?.from })")
		expect(chat).toContain('incomingCancelApplies({ ringing, accepting: incomingVoiceAction')
	})
	test('App records a pre-connect cancel by the ring-deadline class', () => {
		expect(app).toContain('preconnectCancelRecordStatus(retainedCancelOffer, Date.now())')
		expect(app).toContain('offerFor: batchOfferFor')
	})
})
