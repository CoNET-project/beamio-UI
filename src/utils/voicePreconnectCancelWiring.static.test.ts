/**
 * Static pins for the pre-connect cancel wiring (Chat call protocol §5A). Each pin is a call site that must stay: removing
 * one must turn this file red. Behaviour is covered by voicePreconnectCancel*.test.ts.
 */
import * as fs from 'fs'
import * as path from 'path'

const chat = fs.readFileSync(path.join(__dirname, '../pages/chat/chat.tsx'), 'utf8')
const app = fs.readFileSync(path.join(__dirname, '../App.tsx'), 'utf8')

describe('caller: hang-up, ring timeout, dial and shell local hang-up send the cancel', () => {
	test('the hang-up path sends for a page hang-up or a ring timeout of an unanswered V4 outgoing call', () => {
		expect(chat).toContain("(notifyPeer || requestedStatus === 'timed_out')")
		expect(chat).toContain('await sendPreconnectCancelOnce({ ...offerForHangup, to: toAddress }')
	})
	test('the browser ring timer ends the call with timed_out and notifies the peer (the timeout entry)', () => {
		expect(chat).toContain("void endVoiceCallRef.current('timed_out', true)")
	})
	test('the dial path sends once the offer has been handed (after the post result)', () => {
		expect(chat).toContain('if (channel) void sendPreconnectCancelRef.current(')
	})
	test('the shell local hang-up event sends for an unanswered outgoing call only', () => {
		expect(chat).toContain("detail.cause === 'local_hangup' && !voiceCallAnsweredRef.current")
	})
})

describe('callee: a verified cancel releases an accept in flight and is recorded by class', () => {
	test('App dispatches the verified pre-connect cancel to the chat page', () => {
		expect(app).toContain("window.dispatchEvent(new CustomEvent('beamio-voice-incoming-cancelled'")
	})
	test('the chat page ends the accept or ringing call on that event', () => {
		expect(chat).toContain("window.addEventListener('beamio-voice-incoming-cancelled', onIncomingCancelled)")
		expect(chat).toContain("void endVoiceCall('cancelled', false, { callId: detail.callId, sessionId: detail.sessionId, peerAddress: incomingVoiceOffer?.from })")
	})
	test('App records a pre-connect cancel by the ring-deadline class', () => {
		expect(app).toContain('preconnectCancelRecordStatus(retainedCancelOffer, Date.now())')
	})
})
