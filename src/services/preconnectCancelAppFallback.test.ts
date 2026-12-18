/**
 * @jest-environment node
 *
 * Pre-connect cancel when the chat page does not hold the call: the app layer's decision, the page's mark for a call it
 * decided on, and the one-time claim that page and app layer share. The send is a mock; no signal goes out.
 */
jest.mock('@/services/beamioTagWorkerBridge', () => ({}), { virtual: true })
jest.mock('@/utils/cashTreesNativePwaLog', () => ({ publishNativePwaLog: () => {} }))
jest.mock('@/utils/cashTreesNativeNfc', () => ({ dispatchNativeSystemCallAction: jest.fn() }))
jest.mock('./nativeIdentityPublic', () => ({ shellPublicEoaOrEmpty: jest.fn(() => '0x' + 'b'.repeat(40)) }))

import { appPreconnectCancelDecision, sendPreconnectCancelOnce } from './preconnectCancelSend'
import { claimPreconnectCancelSend, notePageHeldCall, pageHeldCall } from '@/utils/voiceCallSession'
import { shellPublicEoaOrEmpty } from './nativeIdentityPublic'

beforeEach(() => {
	(shellPublicEoaOrEmpty as jest.Mock).mockReturnValue(LOCAL)
})

const LOCAL = '0x' + 'b'.repeat(40)
const CALLER = '0x' + 'a'.repeat(40)
const CALL = 'c'.repeat(32)
const SESSION = 'd'.repeat(32)
const OFFER = { proto: 4, callId: CALL, sessionId: SESSION, from: CALLER, to: LOCAL, expiresAt: 9_000_000_000_000 }
const BASE = {
	pageHeld: false,
	cause: 'local_hangup',
	offer: OFFER,
	activeBeforeTerminal: false,
	answerStarted: true,
	localAddress: LOCAL,
}

describe('app-layer pre-connect cancel decision (the chat page does not hold the call)', () => {
	it('sends to the caller when the accept has started, the call never became active, and the cause is a local hang-up', () => {
		expect(appPreconnectCancelDecision(BASE)).toEqual({ send: true, peer: CALLER })
	})

	it('sends for a connection loss before active', () => {
		expect(appPreconnectCancelDecision({ ...BASE, cause: 'connection_lost' })).toEqual({ send: true, peer: CALLER })
	})

	it('never sends while the chat page holds the call', () => {
		expect(appPreconnectCancelDecision({ ...BASE, pageHeld: true }).send).toBe(false)
	})

	it('never sends without a retained offer, or for an offer that is not V4', () => {
		expect(appPreconnectCancelDecision({ ...BASE, offer: null }).send).toBe(false)
		expect(appPreconnectCancelDecision({ ...BASE, offer: { ...OFFER, proto: 3 } }).send).toBe(false)
	})

	it('never sends when this account is the caller of the offer', () => {
		expect(appPreconnectCancelDecision({ ...BASE, offer: { ...OFFER, from: LOCAL, to: CALLER } }).send).toBe(false)
	})

	it('never sends when the accept has not started (a call not answered is not this layer\'s to end)', () => {
		expect(appPreconnectCancelDecision({ ...BASE, answerStarted: false }).send).toBe(false)
	})

	it('never sends once the call was active before the terminal event', () => {
		expect(appPreconnectCancelDecision({ ...BASE, activeBeforeTerminal: true }).send).toBe(false)
	})

	it('never sends for an authenticated peer end', () => {
		expect(appPreconnectCancelDecision({ ...BASE, cause: 'authenticated_peer_end' }).send).toBe(false)
	})
})

describe('page mark for a call the chat page decided on', () => {
	it('reads back the marked call and no other call', () => {
		const callId = 'e'.repeat(32)
		const sessionId = 'f'.repeat(32)
		expect(pageHeldCall(callId, sessionId)).toBe(false)
		notePageHeldCall(callId, sessionId)
		expect(pageHeldCall(callId, sessionId)).toBe(true)
		expect(pageHeldCall(callId, '0'.repeat(32))).toBe(false)
		expect(pageHeldCall('0'.repeat(32), sessionId)).toBe(false)
	})
})

describe('at most one pre-connect cancel per call across the page and the app layer', () => {
	const peerMaterial = async () => ({ peerPgp: 'PEER-PGP-ARMOR', peerRoute: 'PEER-ROUTE-ARMOR' })

	it('a claim the page already took makes the app-layer send a no-op', async () => {
		const callId = '1'.repeat(32)
		const sessionId = '2'.repeat(32)
		expect(claimPreconnectCancelSend(callId, sessionId)).toBe(true)
		const send = jest.fn(async () => true)
		const sent = await sendPreconnectCancelOnce({
			offer: { callId, sessionId, to: CALLER, expiresAt: 9_000_000_000_000 },
			privateKey: '', chats: [], nodes: [], callRows: null, shell: true, send, resolvePeer: peerMaterial,
		})
		expect(sent).toBe(false)
		expect(send).not.toHaveBeenCalled()
		// Control: the same send with no claim taken goes out, so the refusal above comes from the claim.
		expect(await sendPreconnectCancelOnce({
			offer: { callId: '5'.repeat(32), sessionId: '6'.repeat(32), to: CALLER, expiresAt: 9_000_000_000_000 },
			privateKey: '', chats: [], nodes: [], callRows: null, shell: true, send, resolvePeer: peerMaterial,
		})).toBe(true)
		expect(send).toHaveBeenCalledTimes(1)
	})

	it('the app-layer send goes out once, and a second attempt for the same call is refused', async () => {
		const callId = '3'.repeat(32)
		const sessionId = '4'.repeat(32)
		const send = jest.fn(async () => true)
		const args = {
			offer: { callId, sessionId, to: CALLER, expiresAt: 9_000_000_000_000 },
			privateKey: '', chats: [], nodes: [], callRows: null, shell: true, send, resolvePeer: peerMaterial,
		}
		expect(await sendPreconnectCancelOnce(args)).toBe(true)
		expect(await sendPreconnectCancelOnce(args)).toBe(false)
		expect(send).toHaveBeenCalledTimes(1)
	})
})
