/**
 * @jest-environment node
 *
 * J1017 / J1025 四: the verified pre-connect cancel in the accept-to-active window, both directions.
 * - Before active (accepted, not yet media-active) the cancel of THIS call from the peer is accepted and ends the call.
 * - Once active, the same cancel is refused (an active call is only ended by authenticated media).
 * - Any other party, another call's handles, or a cancel addressed elsewhere is refused.
 *
 * Production order at accept (chat.tsx forgets the incoming offer): the incoming store no longer holds the offer, and the
 * device's own retained copy answers the lookup (voiceV4Inbox retainedV4OfferForCall). The real retained state is exercised in
 * voiceV4Inbox.test.ts; here that copy is supplied through offerFor. Real EIP-191 signatures; no key is stored.
 */
jest.mock('@/services/beamioTagWorkerBridge', () => ({}), { virtual: true })
jest.mock('./cashTreesNativePwaLog', () => ({ publishNativePwaLog: () => {} }))
jest.mock('./cashTreesNativeNfc', () => ({ dispatchNativeSystemCallAction: jest.fn() }))

import { Wallet } from 'ethers'
import {
	forgetIncomingVoiceOffer,
	makePreconnectCancelSignal,
	rememberIncomingVoiceOffer,
	verifiedPreconnectCancelFromLine,
	type VoiceCallSignal,
} from './voiceCallSession'

const CALL = 'a'.repeat(32)
const SESSION = 'b'.repeat(32)

function offerOf(caller: string, callee: string, callId = CALL, sessionId = SESSION): VoiceCallSignal {
	return {
		type: 'voice_call_offer_v1', proto: 4, callId, sessionId, from: caller.toLowerCase(), to: callee.toLowerCase(),
		createdAt: Date.now(), expiresAt: Date.now() + 900_000, timestamp: Date.now(),
	} as unknown as VoiceCallSignal
}

/** The page's accept: the incoming offer is remembered, then forgotten (chat.tsx accept). Returns the offer for the retained copy. */
function acceptedOffer(caller: string, callee: string): VoiceCallSignal {
	const offer = offerOf(caller, callee)
	rememberIncomingVoiceOffer(offer)
	forgetIncomingVoiceOffer(CALL, SESSION)
	return offer
}

/** The device's retained copy for this call, as the App's batch lookup supplies it once the incoming store has forgotten it. */
function retainedCopy(offer: VoiceCallSignal): (callId: string, sessionId: string) => VoiceCallSignal | null {
	return (callId, sessionId) => (callId === CALL && sessionId === SESSION ? offer : null)
}

async function line(signer: Wallet, text: string, envFrom = signer.address): Promise<string> {
	return JSON.stringify({ timestamp: Date.now(), text, from: envFrom, signMessage: await signer.signMessage(text) })
}

/** The cancel one party sends the other for CALL/SESSION. */
function cancelText(from: string, to: string, callId = CALL, sessionId = SESSION): string {
	return JSON.stringify(makePreconnectCancelSignal({ callId, sessionId, from, to, expiresAt: Date.now() + 900_000 }))
}

afterEach(() => {
	forgetIncomingVoiceOffer(CALL, SESSION)
})

describe('accept-to-active window: the peer cancel of this call is accepted before active', () => {
	test('the caller hung up after accept: the callee (not active yet) accepts the cancel after forget and ends the call', async () => {
		const caller = Wallet.createRandom()
		const callee = Wallet.createRandom()
		const offer = acceptedOffer(caller.address, callee.address)
		const raw = await line(caller, cancelText(caller.address, callee.address))
		expect(verifiedPreconnectCancelFromLine(raw, {
			localAddress: callee.address, isActive: () => false, offerFor: retainedCopy(offer),
		})).not.toBeNull()
	})

	test('the callee hung up after accept: the caller (not active yet) accepts the cancel of its own offer', async () => {
		const caller = Wallet.createRandom()
		const callee = Wallet.createRandom()
		const offer = offerOf(caller.address, callee.address)
		const raw = await line(callee, cancelText(callee.address, caller.address))
		// The caller's own offer is not in the incoming store; the page supplies it by handles.
		const out = verifiedPreconnectCancelFromLine(raw, {
			localAddress: caller.address, isActive: () => false, offerFor: (c, s) => (c === CALL && s === SESSION ? offer : null),
		})
		expect(out).not.toBeNull()
		expect(out?.callId).toBe(CALL)
	})
})

describe('once active, the same cancel is refused from either side', () => {
	test('the caller cancel on an active call is refused at the callee', async () => {
		const caller = Wallet.createRandom()
		const callee = Wallet.createRandom()
		const offer = acceptedOffer(caller.address, callee.address)
		const raw = await line(caller, cancelText(caller.address, callee.address))
		expect(verifiedPreconnectCancelFromLine(raw, {
			localAddress: callee.address, isActive: () => true, offerFor: retainedCopy(offer),
		})).toBeNull()
	})

	test('the callee cancel on an active call is refused at the caller', async () => {
		const caller = Wallet.createRandom()
		const callee = Wallet.createRandom()
		const offer = offerOf(caller.address, callee.address)
		const raw = await line(callee, cancelText(callee.address, caller.address))
		expect(verifiedPreconnectCancelFromLine(raw, {
			localAddress: caller.address, isActive: () => true, offerFor: () => offer,
		})).toBeNull()
	})
})

describe('negative controls: parties, handles and addressing are still checked', () => {
	test('a third party cannot cancel a call it is not in, before active', async () => {
		const caller = Wallet.createRandom()
		const callee = Wallet.createRandom()
		const other = Wallet.createRandom()
		const offer = acceptedOffer(caller.address, callee.address)
		const raw = await line(other, cancelText(other.address, callee.address))
		expect(verifiedPreconnectCancelFromLine(raw, {
			localAddress: callee.address, isActive: () => false, offerFor: retainedCopy(offer),
		})).toBeNull()
	})

	test('a cancel from the peer for another call (other sessionId) is refused', async () => {
		const caller = Wallet.createRandom()
		const callee = Wallet.createRandom()
		const offer = acceptedOffer(caller.address, callee.address)
		const raw = await line(caller, cancelText(caller.address, callee.address, CALL, 'c'.repeat(32)))
		expect(verifiedPreconnectCancelFromLine(raw, {
			localAddress: callee.address, isActive: () => false, offerFor: retainedCopy(offer),
		})).toBeNull()
	})

	test('a cancel addressed to another account, not to this call, is refused', async () => {
		const caller = Wallet.createRandom()
		const callee = Wallet.createRandom()
		const elsewhere = Wallet.createRandom()
		const offer = acceptedOffer(caller.address, callee.address)
		const raw = await line(caller, cancelText(caller.address, elsewhere.address))
		expect(verifiedPreconnectCancelFromLine(raw, {
			localAddress: callee.address, isActive: () => false, offerFor: retainedCopy(offer),
		})).toBeNull()
	})
})
