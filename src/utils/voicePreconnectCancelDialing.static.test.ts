/**
 * Static pins for J1017 Q2c (jf1): the caller's own browser dial, before its accept is processed, takes the callee's
 * verified pre-connect cancel. A pin is a source-text match on the call site, so removing one turns this file red; a pin
 * proves the text is present. The decision itself is covered at runtime by preconnectCancelDialing.test.ts.
 */
import * as fs from 'fs'
import * as path from 'path'

const chat = fs.readFileSync(path.join(__dirname, '../pages/chat/chat.tsx'), 'utf8')
const decision = fs.readFileSync(path.join(__dirname, '../services/preconnectCancelSend.ts'), 'utf8')

describe('J1017 Q2c: the page hands the caller\'s dial to the cancel decision', () => {
	test('the page names the dialing call only for a browser caller that is not answered and not active', () => {
		expect(chat).toContain('const dialingIds = !isCashTreesNativeWebView() && offerNow && offerNow.proto === 4 && !voiceCallAnsweredRef.current && !isBrowserVoiceCallActive(offerNow.callId, offerNow.sessionId)')
	})

	test('the page passes the dialing call into incomingCancelApplies', () => {
		expect(chat).toContain('connected: connectedIds, dialing: dialingIds')
	})

	test('the decision applies a cancel of the dialing call', () => {
		expect(decision).toContain('if (sameCall(state.dialing)) return true')
	})

	test('the dial ends as cancelled with no echo (notifyPeer false), through the existing incoming-cancel close', () => {
		expect(chat).toContain("void endVoiceCall('cancelled', false, { callId: detail.callId, sessionId: detail.sessionId, peerAddress: incomingVoiceOffer?.from })")
	})
})
