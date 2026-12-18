/** @jest-environment node */
import { NativeVoiceV4Bridge } from './nativeVoiceV4Bridge'
import type { V4Offer, V4Accept } from './voiceV4Schema'
const vector = require('../../test/voiceV4Authority.cjs').load('vectors/lifecycle/native-bridge-r4.json')
const offer = vector.outgoing.payload.offer as V4Offer
const accept = vector.acceptReady.payload.accept as V4Accept
const generation = vector.generation as string
const authorizeCallee = async (bridge: NativeVoiceV4Bridge) => {
	bridge.noteUnlock({ ...vector.unlock.payload, remainingMs: 10000 }, Date.now())
	bridge.noteUiReady(offer.to)
	expect(bridge.bindPendingUnlock(offer, offer.to)).toBe(true)
	const context = bridge.answerUnlockContext(offer.to)!
	expect(await bridge.requestAnswerUnlock(context, { type: 'nativeIdentityCheck', reqId: 1, eoa: offer.to },
		async () => ({ type: 'ack', reqId: 1, generation, ok: true, result: { match: true, eoa: offer.to } }))).toBe('unlocked')
	expect(await bridge.resumeAnswer(offer.to, async () => ({ ok: true, generation, result: { phase: 'answer_authorized' } }))).toBe(true)
}

describe('incoming answer started (read-only, for the app-layer pre-connect cancel)', () => {
	it('is false for an incoming call that is bound but not answered', () => {
		const bridge = new NativeVoiceV4Bridge()
		bridge.noteReady({ ...vector.nativeReady.payload, eoa: offer.to }, offer.to)
		expect(bridge.bind(offer, offer.to, generation)).toBe(true)
		expect(bridge.incomingAnswerStarted(offer.callId, offer.sessionId, offer.to, generation)).toBe(false)
	})

	it('is true once this device has sent the accept for the incoming call', async () => {
		const bridge = new NativeVoiceV4Bridge()
		bridge.noteReady({ ...vector.nativeReady.payload, eoa: offer.to }, offer.to)
		bridge.bind(offer, offer.to, generation)
		await authorizeCallee(bridge)
		expect(await bridge.acceptReady(vector.acceptReady.payload, async () => true, accept.createdAt)).toBe(true)
		expect(bridge.incomingAnswerStarted(offer.callId, offer.sessionId, offer.to, generation)).toBe(true)
	})

	it('is false on the caller side of the same offer', () => {
		const bridge = new NativeVoiceV4Bridge()
		bridge.noteReady({ ...vector.nativeReady.payload, eoa: offer.from }, offer.from)
		expect(bridge.bind(offer, offer.from, generation)).toBe(true)
		expect(bridge.currentOffer(offer.callId, offer.sessionId, offer.from, generation)).not.toBeNull()
		expect(bridge.incomingAnswerStarted(offer.callId, offer.sessionId, offer.from, generation)).toBe(false)
	})

	it('is false when any of the four identifiers does not match the answered call', async () => {
		const bridge = new NativeVoiceV4Bridge()
		bridge.noteReady({ ...vector.nativeReady.payload, eoa: offer.to }, offer.to)
		bridge.bind(offer, offer.to, generation)
		await authorizeCallee(bridge)
		expect(await bridge.acceptReady(vector.acceptReady.payload, async () => true, accept.createdAt)).toBe(true)
		expect(bridge.incomingAnswerStarted('0'.repeat(32), offer.sessionId, offer.to, generation)).toBe(false)
		expect(bridge.incomingAnswerStarted(offer.callId, '0'.repeat(32), offer.to, generation)).toBe(false)
		expect(bridge.incomingAnswerStarted(offer.callId, offer.sessionId, offer.from, generation)).toBe(false)
		expect(bridge.incomingAnswerStarted(offer.callId, offer.sessionId, offer.to, '0'.repeat(32))).toBe(false)
	})

	it('is false once the call has ended', async () => {
		const bridge = new NativeVoiceV4Bridge()
		bridge.noteReady({ ...vector.nativeReady.payload, eoa: offer.to }, offer.to)
		bridge.bind(offer, offer.to, generation)
		await authorizeCallee(bridge)
		expect(await bridge.acceptReady(vector.acceptReady.payload, async () => true, accept.createdAt)).toBe(true)
		expect(bridge.noteTerminal({ callId: offer.callId, sessionId: offer.sessionId, eoa: offer.to, generation, cause: 'local_hangup' })).toBe('local_hangup')
		expect(bridge.incomingAnswerStarted(offer.callId, offer.sessionId, offer.to, generation)).toBe(false)
	})
})
