/**
 * @jest-environment node
 *
 * Pre-connect cancel (Chat call protocol §5A): the verifier applies the V4 control schema, so a cancel that is validly signed
 * but breaks the schema (expiry before creation, a call id that is not 32 lowercase hex) is refused. Real EIP-191 signatures.
 */
jest.mock('@/services/beamioTagWorkerBridge', () => ({}), { virtual: true })
jest.mock('./cashTreesNativePwaLog', () => ({ publishNativePwaLog: () => {} }))
jest.mock('./cashTreesNativeNfc', () => ({ dispatchNativeSystemCallAction: jest.fn() }))

import { Wallet } from 'ethers'
import {
	forgetIncomingVoiceOffer,
	rememberIncomingVoiceOffer,
	verifiedPreconnectCancelFromLine,
	type VoiceCallSignal,
} from './voiceCallSession'

const CALL = 'a'.repeat(32)
const SESSION = 'b'.repeat(32)

function retainOffer(caller: string, callee: string, callId = CALL, sessionId = SESSION): void {
	rememberIncomingVoiceOffer({
		type: 'voice_call_offer_v1', proto: 4, callId, sessionId, from: caller.toLowerCase(), to: callee.toLowerCase(),
		createdAt: Date.now(), expiresAt: Date.now() + 900_000, timestamp: Date.now(),
	} as unknown as VoiceCallSignal)
}

async function line(signer: Wallet, text: string): Promise<string> {
	return JSON.stringify({ timestamp: Date.now(), text, from: signer.address, signMessage: await signer.signMessage(text) })
}

function cancelFields(caller: string, callee: string, over: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		type: 'voice_end_v1', proto: 4, callId: CALL, sessionId: SESSION, from: caller.toLowerCase(), to: callee.toLowerCase(),
		createdAt: Date.now(), expiresAt: Date.now() + 900_000, timestamp: Date.now(), ...over,
	}
}

afterEach(() => {
	forgetIncomingVoiceOffer(CALL, SESSION)
	forgetIncomingVoiceOffer('g'.repeat(32), SESSION)
})

describe('verifiedPreconnectCancelFromLine applies the V4 control schema', () => {
	test('a validly signed cancel that is well formed is accepted (control)', async () => {
		const caller = Wallet.createRandom()
		const callee = Wallet.createRandom()
		retainOffer(caller.address, callee.address)
		const out = verifiedPreconnectCancelFromLine(await line(caller, JSON.stringify(cancelFields(caller.address, callee.address))), {
			localAddress: callee.address,
		})
		expect(out?.type).toBe('voice_end_v1')
	})

	test('a cancel that expires before it was created is refused', async () => {
		const caller = Wallet.createRandom()
		const callee = Wallet.createRandom()
		retainOffer(caller.address, callee.address)
		const now = Date.now()
		const text = JSON.stringify(cancelFields(caller.address, callee.address, { createdAt: now + 1000, expiresAt: now + 500 }))
		expect(verifiedPreconnectCancelFromLine(await line(caller, text), { localAddress: callee.address })).toBeNull()
	})

	test('a cancel whose call id is not 32 lowercase hex is refused', async () => {
		const caller = Wallet.createRandom()
		const callee = Wallet.createRandom()
		const badCall = 'g'.repeat(32)
		retainOffer(caller.address, callee.address, badCall, SESSION)
		const text = JSON.stringify(cancelFields(caller.address, callee.address, { callId: badCall }))
		expect(verifiedPreconnectCancelFromLine(await line(caller, text), { localAddress: callee.address })).toBeNull()
		forgetIncomingVoiceOffer(badCall, SESSION)
	})
})
