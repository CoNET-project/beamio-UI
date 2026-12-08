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
		// J1025 二: "connected" is the active signal, so a hang-up in the accept-to-active window still sends the cancel.
		expect(chat.slice(sendAt, returnAt)).toContain('wasConnected: isBrowserVoiceCallActive(pendingOffer?.callId, pendingOffer?.sessionId)')
		// J1017: an accepted call (answered) is not filtered by its ringing row, so the callee's accepted hang-up sends too.
		expect(chat.slice(sendAt, returnAt)).toContain('callRows: voiceCallAnsweredRef.current ? null : callRowsForCancel()')
	})
	test('the browser ring timer ends the call with timed_out and notifies the peer (the timeout entry)', () => {
		expect(chat).toContain("void endVoiceCallRef.current('timed_out', true)")
	})
	test('the dial path sends once the offer has been handed (after the post result)', () => {
		expect(chat).toContain('if (channel) void sendPreconnectCancelRef.current(')
		expect(chat).toContain('onEndedAfterOffer: offer => void sendPreconnectCancelRef.current(offer, true)')
	})
	test('the shell local hang-up before active sends (the active key, not the answered row, limits it); a relay-failure end (voice_accept_or_relay_failed, B6 §7) is not limited by it', () => {
		expect(chat).toContain("(detail.cause === 'local_hangup' && !nativeV4ActiveKeyIsCall(nativeV4ActiveAppliedRef.current, detail.callId, detail.sessionId) || detail.cause === 'voice_accept_or_relay_failed')")
			// J1017: the shell's active signal is the native active key of the call; the answered row is set at accept, before active.
			expect(chat).toContain('nativeV4ActiveKeyIsCall(nativeV4ActiveAppliedRef.current, offerForHangup?.callId, offerForHangup?.sessionId)')
			expect(chat).not.toContain('const wasActiveHangup = browserEnd ? browserEnd.wasActive === true : wasConnectedHangup')
	})
	test('a relay failure (voice_accept_or_relay_failed, B6 §7, J1017) has no answered limit: the failure disjunct carries no !voiceCallAnsweredRef.current', () => {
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
			// Only the local hang-up (shell) keeps the answered limit; the failure literal sits after the local_hangup disjunct.
			expect(condition.slice(condition.indexOf(literal))).not.toContain('!voiceCallAnsweredRef.current')
		}
	})
})

describe('ih (b) carrier (J1017): the pre-active end of a shell call arrives on voiceV4Terminal', () => {
	test('onTerminal sends the pre-active cancel for local_hangup and for voice_accept_or_relay_failed', () => {
		expect(chat).toContain("if ((detail.cause === 'local_hangup' && !nativeV4ActiveKeyIsCall(")
		expect(chat).toContain('iOS reports its setup failure as local_hangup (VoiceV4RelayTransport.swift:61)')
	})
	test('the pre-active nativeCallHangup is not the carrier (VoiceV4HostCall finish emits it only when active)', () => {
		expect(chat).toContain('this voiceV4Terminal is its carrier')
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

describe('accept-to-active window (J1017, J1025): the connected gate and the peer-cancel receipt', () => {
	test('the page imports the active signal from the browser call lifecycle', () => {
		expect(chat).toContain('isBrowserVoiceCallActive')
	})
	test('App gates the pre-connect cancel on the active signal in the browser and on the answered row in the shell', () => {
		expect(app).toContain('const connectedForCancel = (callId: string, sessionId: string, row')
		expect(app).toContain('isBrowserVoiceCallActive(callId, sessionId)')
		expect(app).toContain('isActive: (callId, sessionId) => connectedForCancel(callId, sessionId, findPhoneCallByIds(')
		expect(app).not.toContain('isAnswered:')
			// J1017: the shell's connected gate reads the native active record, not the answered row (set at accept).
			expect(app).toContain('return Boolean(row) && nativeV4WasActivated(callId, sessionId)')
			expect(app).toContain("import { nativeV4WasActivated, nativeVoiceV4Bridge } from '@/services/nativeVoiceV4Bridge'")
	})
	test('the connected gate that drops a peer end also reads the active signal, not the row alone', () => {
		expect(app).toContain('if (connectedForCancel(signal.callId, signal.sessionId, endRow)) {')
	})
	test('either party verifies the peer cancel against its own retained offer (caller or callee, J1017)', () => {
		expect(app).toContain('retainedV4OfferForCall(callId, sessionId)')
	})
	test('an accepted call not yet active takes the peer cancel of that call (incomingCancelApplies connected state)', () => {
		expect(chat).toContain('connected: connectedIds')
	})
})
