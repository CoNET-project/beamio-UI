/**
 * @jest-environment node
 *
 * D546 (F7, Chat call protocol §5A): after connect, a plaintext voice_end_v1 on the main mailbox ends the active call only when
 * four conditions hold together: the signer is the peer; callId and sessionId are those of this call; `to` is this account;
 * and the time window holds (createdAt <= now + 300 s, now <= expiresAt). Each condition has a negative case here, so removing
 * any one of the checks turns a case red. Real EIP-191 signatures; no key is stored.
 */
jest.mock('@/services/beamioTagWorkerBridge', () => ({}), { virtual: true })
jest.mock('./cashTreesNativePwaLog', () => ({ publishNativePwaLog: () => {} }))
jest.mock('./cashTreesNativeNfc', () => ({ dispatchNativeSystemCallAction: jest.fn() }))

import { Wallet } from 'ethers'
import {
	F7_END_LIFETIME_MS,
	makeF7EndSignal,
	makePreconnectCancelSignal,
	PRECONNECT_CANCEL_WINDOW_MS,
	verifiedAfterConnectEndFromLine,
	verifiedPreconnectCancelFromLine,
	type VoiceCallSignal,
} from './voiceCallSession'

const CALL = 'a'.repeat(32)
const SESSION = 'b'.repeat(32)
const NOW = 1_800_000_000_000
const ACTIVE = () => true
const NOT_ACTIVE = () => false

function offerOf(caller: string, callee: string): VoiceCallSignal {
	return {
		type: 'voice_call_offer_v1', proto: 4, callId: CALL, sessionId: SESSION, from: caller.toLowerCase(), to: callee.toLowerCase(),
		createdAt: NOW, expiresAt: NOW + 900_000, timestamp: NOW,
	} as unknown as VoiceCallSignal
}

async function line(signer: Wallet, text: string): Promise<string> {
	return JSON.stringify({ timestamp: NOW, text, from: signer.address, signMessage: await signer.signMessage(text) })
}

/** The plaintext end one party sends the other, built with the same closed key set the page builds. */
function endText(from: string, to: string, opts: { callId?: string; sessionId?: string; createdAt?: number; expiresAt?: number } = {}): string {
	const createdAt = opts.createdAt ?? NOW
	return JSON.stringify(makePreconnectCancelSignal({
		callId: opts.callId ?? CALL,
		sessionId: opts.sessionId ?? SESSION,
		from,
		to,
		expiresAt: opts.expiresAt ?? NOW + 900_000,
	}, createdAt))
}

describe('F7 after connect: the plaintext end of an active call', () => {
	test('the callee ends an active call seen by the caller (all four conditions hold)', async () => {
		const caller = Wallet.createRandom()
		const callee = Wallet.createRandom()
		const offer = offerOf(caller.address, callee.address)
		const raw = await line(callee, endText(callee.address, caller.address))
		expect(verifiedAfterConnectEndFromLine(raw, {
			localAddress: caller.address, isActive: ACTIVE, offerFor: () => offer, nowMs: NOW,
		})).not.toBeNull()
	})

	test('the caller ends an active call seen by the callee (all four conditions hold)', async () => {
		const caller = Wallet.createRandom()
		const callee = Wallet.createRandom()
		const offer = offerOf(caller.address, callee.address)
		const raw = await line(caller, endText(caller.address, callee.address))
		expect(verifiedAfterConnectEndFromLine(raw, {
			localAddress: callee.address, isActive: ACTIVE, offerFor: () => offer, nowMs: NOW,
		})).not.toBeNull()
	})

	test('a call that is not active yet takes no after-connect end (the pre-connect cancel covers it)', async () => {
		const caller = Wallet.createRandom()
		const callee = Wallet.createRandom()
		const offer = offerOf(caller.address, callee.address)
		const raw = await line(caller, endText(caller.address, callee.address))
		const opts = { localAddress: callee.address, offerFor: () => offer, nowMs: NOW }
		expect(verifiedAfterConnectEndFromLine(raw, { ...opts, isActive: NOT_ACTIVE })).toBeNull()
		expect(verifiedPreconnectCancelFromLine(raw, { ...opts, isActive: ACTIVE })).toBeNull()
	})
})

describe('F7 condition 1: the signer is the peer', () => {
	test('a third party cannot end an active call', async () => {
		const caller = Wallet.createRandom()
		const callee = Wallet.createRandom()
		const other = Wallet.createRandom()
		const offer = offerOf(caller.address, callee.address)
		const raw = await line(other, endText(other.address, callee.address))
		expect(verifiedAfterConnectEndFromLine(raw, {
			localAddress: callee.address, isActive: ACTIVE, offerFor: () => offer, nowMs: NOW,
		})).toBeNull()
	})

	test('this account cannot end its own call with its own signature', async () => {
		const caller = Wallet.createRandom()
		const callee = Wallet.createRandom()
		const offer = offerOf(caller.address, callee.address)
		const raw = await line(callee, endText(callee.address, callee.address))
		expect(verifiedAfterConnectEndFromLine(raw, {
			localAddress: callee.address, isActive: ACTIVE, offerFor: () => offer, nowMs: NOW,
		})).toBeNull()
	})
})

describe('F7 condition 2: callId and sessionId are those of this call', () => {
	// offerFor answers for any handles, so only the handle comparison can refuse the mismatched end.
	test('an end for another callId is refused', async () => {
		const caller = Wallet.createRandom()
		const callee = Wallet.createRandom()
		const offer = offerOf(caller.address, callee.address)
		const raw = await line(caller, endText(caller.address, callee.address, { callId: 'c'.repeat(32) }))
		expect(verifiedAfterConnectEndFromLine(raw, {
			localAddress: callee.address, isActive: ACTIVE, offerFor: () => offer, nowMs: NOW,
		})).toBeNull()
	})

	test('an end for another sessionId is refused', async () => {
		const caller = Wallet.createRandom()
		const callee = Wallet.createRandom()
		const offer = offerOf(caller.address, callee.address)
		const raw = await line(caller, endText(caller.address, callee.address, { sessionId: 'c'.repeat(32) }))
		expect(verifiedAfterConnectEndFromLine(raw, {
			localAddress: callee.address, isActive: ACTIVE, offerFor: () => offer, nowMs: NOW,
		})).toBeNull()
	})
})

describe('F7 condition 3: to is this account', () => {
	test('an end addressed to another account is refused', async () => {
		const caller = Wallet.createRandom()
		const callee = Wallet.createRandom()
		const elsewhere = Wallet.createRandom()
		const offer = offerOf(caller.address, callee.address)
		const raw = await line(caller, endText(caller.address, elsewhere.address))
		expect(verifiedAfterConnectEndFromLine(raw, {
			localAddress: callee.address, isActive: ACTIVE, offerFor: () => offer, nowMs: NOW,
		})).toBeNull()
	})
})

describe('F7 condition 4: the time window', () => {
	test('an end created more than 300 s ahead of now is refused', async () => {
		const caller = Wallet.createRandom()
		const callee = Wallet.createRandom()
		const offer = offerOf(caller.address, callee.address)
		const raw = await line(caller, endText(caller.address, callee.address, { createdAt: NOW + PRECONNECT_CANCEL_WINDOW_MS + 1 }))
		expect(verifiedAfterConnectEndFromLine(raw, {
			localAddress: callee.address, isActive: ACTIVE, offerFor: () => offer, nowMs: NOW,
		})).toBeNull()
	})

	test('an end created exactly 300 s ahead of now is accepted (the edge is inside the window)', async () => {
		const caller = Wallet.createRandom()
		const callee = Wallet.createRandom()
		const offer = offerOf(caller.address, callee.address)
		const raw = await line(caller, endText(caller.address, callee.address, { createdAt: NOW + PRECONNECT_CANCEL_WINDOW_MS }))
		expect(verifiedAfterConnectEndFromLine(raw, {
			localAddress: callee.address, isActive: ACTIVE, offerFor: () => offer, nowMs: NOW,
		})).not.toBeNull()
	})

	test('an expired end (now after expiresAt) is refused', async () => {
		const caller = Wallet.createRandom()
		const callee = Wallet.createRandom()
		const offer = offerOf(caller.address, callee.address)
		const raw = await line(caller, endText(caller.address, callee.address, { createdAt: NOW - 1_000, expiresAt: NOW - 1 }))
		expect(verifiedAfterConnectEndFromLine(raw, {
			localAddress: callee.address, isActive: ACTIVE, offerFor: () => offer, nowMs: NOW,
		})).toBeNull()
	})

	test('F7 received 21 minutes into call (past offer.expiresAt) is accepted within createdAt + 15 min', async () => {
		const caller = Wallet.createRandom()
		const callee = Wallet.createRandom()
		const offer = offerOf(caller.address, callee.address) // offer.expiresAt = NOW + 15 min
		const f7CreatedAt = NOW + 21 * 60_000 // 21 minutes after offer creation
		const f7Payload = makeF7EndSignal({ callId: CALL, sessionId: SESSION, from: caller.address, to: callee.address }, f7CreatedAt)
		expect(f7Payload.expiresAt).toBe(f7CreatedAt + F7_END_LIFETIME_MS)
		const raw = await line(caller, JSON.stringify(f7Payload))

		// Immediately (at 21m + 5s) -> accepted even though offer.expiresAt already lapsed 6 minutes ago.
		expect(verifiedAfterConnectEndFromLine(raw, {
			localAddress: callee.address, isActive: ACTIVE, offerFor: () => offer, nowMs: f7CreatedAt + 5_000,
		})).not.toBeNull()
		// Exact upper edge (createdAt + 15 min) -> accepted.
		expect(verifiedAfterConnectEndFromLine(raw, {
			localAddress: callee.address, isActive: ACTIVE, offerFor: () => offer, nowMs: f7CreatedAt + F7_END_LIFETIME_MS,
		})).not.toBeNull()
		// 1 ms past createdAt + 15 min -> refused.
		expect(verifiedAfterConnectEndFromLine(raw, {
			localAddress: callee.address, isActive: ACTIVE, offerFor: () => offer, nowMs: f7CreatedAt + F7_END_LIFETIME_MS + 1,
		})).toBeNull()
	})

	test('receiver caps F7 window to createdAt + 15 min even when wire expiresAt claims longer', async () => {
		const caller = Wallet.createRandom()
		const callee = Wallet.createRandom()
		const offer = offerOf(caller.address, callee.address)
		const f7CreatedAt = NOW + 21 * 60_000
		const raw = await line(caller, endText(caller.address, callee.address, {
			createdAt: f7CreatedAt,
			expiresAt: f7CreatedAt + 60 * 60_000, // inflated 60 min wire expiresAt
		}))
		expect(verifiedAfterConnectEndFromLine(raw, {
			localAddress: callee.address, isActive: ACTIVE, offerFor: () => offer, nowMs: f7CreatedAt + F7_END_LIFETIME_MS,
		})).not.toBeNull()
		expect(verifiedAfterConnectEndFromLine(raw, {
			localAddress: callee.address, isActive: ACTIVE, offerFor: () => offer, nowMs: f7CreatedAt + F7_END_LIFETIME_MS + 1,
		})).toBeNull()
	})
})
