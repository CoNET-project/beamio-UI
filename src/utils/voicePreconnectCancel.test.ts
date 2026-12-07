/**
 * @jest-environment node
 *
 * Pre-connect cancel (Chat call protocol §5A): the caller's plaintext voice_end_v1 is accepted only for a retained ringing call.
 * Real EIP-191 signatures; no key is stored.
 */
jest.mock('@/services/beamioTagWorkerBridge', () => ({}), { virtual: true })
jest.mock('./cashTreesNativePwaLog', () => ({ publishNativePwaLog: () => {} }))
jest.mock('./cashTreesNativeNfc', () => ({ dispatchNativeSystemCallAction: jest.fn() }))

import { Wallet } from 'ethers'
import {
	claimPreconnectCancelSend,
	forgetIncomingVoiceOffer,
	makePreconnectCancelSignal,
	rememberIncomingVoiceOffer,
	verifiedPreconnectCancelFromLine,
	voiceCallHandlesEndedInBatch,
	type VoiceCallSignal,
} from './voiceCallSession'

const CALL = 'a'.repeat(32)
const SESSION = 'b'.repeat(32)

/** A retained ringing offer from `caller` to `callee` (the page keeps only the handles and the parties). */
function retainOffer(caller: string, callee: string, callId = CALL, sessionId = SESSION): VoiceCallSignal {
	const offer = {
		type: 'voice_call_offer_v1', proto: 4, callId, sessionId, from: caller.toLowerCase(), to: callee.toLowerCase(),
		createdAt: Date.now(), expiresAt: Date.now() + 900_000, timestamp: Date.now(),
	} as unknown as VoiceCallSignal
	rememberIncomingVoiceOffer(offer)
	return offer
}

/** The chat line: a signed envelope whose text is the cancel JSON, signed by `signer`, envelope.from = `envFrom`. */
async function line(signer: Wallet, text: string, envFrom = signer.address): Promise<string> {
	return JSON.stringify({ timestamp: Date.now(), text, from: envFrom, signMessage: await signer.signMessage(text) })
}

function cancelFields(caller: string, callee: string, over: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		type: 'voice_end_v1', proto: 4, callId: CALL, sessionId: SESSION, from: caller.toLowerCase(), to: callee.toLowerCase(),
		createdAt: Date.now(), expiresAt: Date.now() + 900_000, timestamp: Date.now(), ...over,
	}
}

afterEach(() => {
	forgetIncomingVoiceOffer(CALL, SESSION)
})

describe('verifiedPreconnectCancelFromLine', () => {
	test('preconnect cancel from the caller closes that ringing call', async () => {
		const caller = Wallet.createRandom()
		const callee = Wallet.createRandom()
		retainOffer(caller.address, callee.address)
		const text = JSON.stringify(makePreconnectCancelSignal({ callId: CALL, sessionId: SESSION, from: caller.address, to: callee.address, expiresAt: Date.now() + 900_000 }))
		const out = verifiedPreconnectCancelFromLine(await line(caller, text), { localAddress: callee.address })
		expect(out?.type).toBe('voice_end_v1')
		expect(out?.callId).toBe(CALL)
	})

	test('the cancel built by makePreconnectCancelSignal has exactly the closed field set', () => {
		const signal = makePreconnectCancelSignal({ callId: CALL, sessionId: SESSION, from: '0xAB'.padEnd(42, '0'), to: '0xCD'.padEnd(42, '0'), expiresAt: 5 }, 1000)
		expect(Object.keys(signal).sort()).toEqual(['callId', 'createdAt', 'expiresAt', 'from', 'proto', 'sessionId', 'timestamp', 'to', 'type'])
		expect(signal.type).toBe('voice_end_v1')
		expect(signal.proto).toBe(4)
	})

	test('a cancel from a party other than the retained caller is refused', async () => {
		const caller = Wallet.createRandom()
		const other = Wallet.createRandom()
		const callee = Wallet.createRandom()
		retainOffer(caller.address, callee.address)
		const text = JSON.stringify(cancelFields(other.address, callee.address))
		expect(verifiedPreconnectCancelFromLine(await line(other, text), { localAddress: callee.address })).toBeNull()
	})

	test('an envelope whose from is not the outer signer is refused', async () => {
		const caller = Wallet.createRandom()
		const other = Wallet.createRandom()
		const callee = Wallet.createRandom()
		retainOffer(caller.address, callee.address)
		const text = JSON.stringify(cancelFields(caller.address, callee.address))
		expect(verifiedPreconnectCancelFromLine(await line(caller, text, other.address), { localAddress: callee.address })).toBeNull()
	})

	test('only the callId matching is not enough: a retained call with another sessionId is refused', async () => {
		const caller = Wallet.createRandom()
		const callee = Wallet.createRandom()
		retainOffer(caller.address, callee.address, CALL, 'c'.repeat(32))
		const text = JSON.stringify(cancelFields(caller.address, callee.address))
		expect(verifiedPreconnectCancelFromLine(await line(caller, text), { localAddress: callee.address })).toBeNull()
	})

	test('a cancel with no retained ringing call is refused', async () => {
		const caller = Wallet.createRandom()
		const callee = Wallet.createRandom()
		const text = JSON.stringify(cancelFields(caller.address, callee.address))
		expect(verifiedPreconnectCancelFromLine(await line(caller, text), { localAddress: callee.address })).toBeNull()
	})

	test('a cancel addressed to another account is refused', async () => {
		const caller = Wallet.createRandom()
		const callee = Wallet.createRandom()
		const elsewhere = Wallet.createRandom()
		retainOffer(caller.address, callee.address)
		const text = JSON.stringify(cancelFields(caller.address, elsewhere.address))
		expect(verifiedPreconnectCancelFromLine(await line(caller, text), { localAddress: callee.address })).toBeNull()
	})

	test('an extra field (for example a reason) is refused: the field set is closed', async () => {
		const caller = Wallet.createRandom()
		const callee = Wallet.createRandom()
		retainOffer(caller.address, callee.address)
		const text = JSON.stringify(cancelFields(caller.address, callee.address, { reason: 'timeout' }))
		expect(verifiedPreconnectCancelFromLine(await line(caller, text), { localAddress: callee.address })).toBeNull()
	})

	test('a reject or timeout type is not accepted through this path', async () => {
		const caller = Wallet.createRandom()
		const callee = Wallet.createRandom()
		retainOffer(caller.address, callee.address)
		const text = JSON.stringify(cancelFields(caller.address, callee.address, { type: 'voice_call_timeout_v1' }))
		expect(verifiedPreconnectCancelFromLine(await line(caller, text), { localAddress: callee.address })).toBeNull()
	})

	test('a wrong proto is refused', async () => {
		const caller = Wallet.createRandom()
		const callee = Wallet.createRandom()
		retainOffer(caller.address, callee.address)
		const text = JSON.stringify(cancelFields(caller.address, callee.address, { proto: 3 }))
		expect(verifiedPreconnectCancelFromLine(await line(caller, text), { localAddress: callee.address })).toBeNull()
	})

	test('a cancel created more than 300 seconds in the future is refused', async () => {
		const caller = Wallet.createRandom()
		const callee = Wallet.createRandom()
		retainOffer(caller.address, callee.address)
		const text = JSON.stringify(cancelFields(caller.address, callee.address, { createdAt: Date.now() + 400_000 }))
		expect(verifiedPreconnectCancelFromLine(await line(caller, text), { localAddress: callee.address })).toBeNull()
	})

	test('an expired cancel is refused', async () => {
		const caller = Wallet.createRandom()
		const callee = Wallet.createRandom()
		retainOffer(caller.address, callee.address)
		const text = JSON.stringify(cancelFields(caller.address, callee.address, { expiresAt: Date.now() - 1 }))
		expect(verifiedPreconnectCancelFromLine(await line(caller, text), { localAddress: callee.address })).toBeNull()
	})

	test('a cancel for a call already answered here is refused', async () => {
		const caller = Wallet.createRandom()
		const callee = Wallet.createRandom()
		retainOffer(caller.address, callee.address)
		const text = JSON.stringify(cancelFields(caller.address, callee.address))
		expect(verifiedPreconnectCancelFromLine(await line(caller, text), { localAddress: callee.address, isAnswered: () => true })).toBeNull()
	})

	test('a bare cancel without an envelope is refused', async () => {
		const caller = Wallet.createRandom()
		const callee = Wallet.createRandom()
		retainOffer(caller.address, callee.address)
		expect(verifiedPreconnectCancelFromLine(JSON.stringify(cancelFields(caller.address, callee.address)), { localAddress: callee.address })).toBeNull()
	})
})

describe('preconnect cancel batch and send guard', () => {
	test('a cancel matching a retained ringing call marks its handles ended', async () => {
		const caller = Wallet.createRandom()
		const callee = Wallet.createRandom()
		retainOffer(caller.address, callee.address)
		const text = JSON.stringify(cancelFields(caller.address, callee.address))
		const ended = voiceCallHandlesEndedInBatch([await line(caller, text)], undefined, callee.address)
		expect([...ended].sort()).toEqual([CALL, SESSION].sort())
	})

	test('the same cancel without a local address does not count (no change to the existing batch rule)', async () => {
		const caller = Wallet.createRandom()
		const callee = Wallet.createRandom()
		retainOffer(caller.address, callee.address)
		const text = JSON.stringify(cancelFields(caller.address, callee.address))
		expect(voiceCallHandlesEndedInBatch([await line(caller, text)]).size).toBe(0)
	})

	test('a cancel with no ringing call marks nothing ended', async () => {
		const caller = Wallet.createRandom()
		const callee = Wallet.createRandom()
		const text = JSON.stringify(cancelFields(caller.address, callee.address))
		expect(voiceCallHandlesEndedInBatch([await line(caller, text)], undefined, callee.address).size).toBe(0)
	})

	test('one cancel per call: a second claim for the same call and session is refused', () => {
		const id = 'd'.repeat(32)
		const session = 'e'.repeat(32)
		expect(claimPreconnectCancelSend(id, session)).toBe(true)
		expect(claimPreconnectCancelSend(id, session)).toBe(false)
		expect(claimPreconnectCancelSend('', session)).toBe(false)
	})
})
