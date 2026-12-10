/**
 * @jest-environment node
 *
 * Pre-connect cancel, caller side (Chat call protocol §5A): an offer that reached the relay and then ended before any accept
 * reports itself once, so the page can send the pre-connect cancel. An offer that never reached the relay reports nothing.
 */
jest.mock('@/services/beamioTagWorkerBridge', () => ({}), { virtual: true })
jest.mock('@/utils/cashTreesNativePwaLog', () => ({ publishNativePwaLog: () => {} }))
jest.mock('@/utils/cashTreesNativeNfc', () => ({
	isCashTreesNativeWebView: () => false,
	dispatchNativeSystemCallAction: () => {},
}))
jest.mock('./callCapability', () => ({ callAllowed: () => true }))
jest.mock('./callCapabilityRuntime', () => ({ getCallCapabilityState: () => ({}) }))
jest.mock('./voiceV4Media', () => ({ V4_RELAY_INTEROP_READY: true }))
jest.mock('./voiceEphemeralV4', () => ({
	browserVoiceEphemeralV4: { forget: jest.fn() },
	shellVoiceEphemeralV4: { forget: async () => {} },
}))
jest.mock('./voiceV4Flow', () => ({
	createOfferV4: jest.fn(),
	createAcceptV4: jest.fn(),
	encryptForPeerTemporary: jest.fn(),
}))
jest.mock('./voiceV4Inbox', () => ({
	retainOutgoingV4: jest.fn(async () => true),
	retainIncomingV4: jest.fn(async () => true),
	forgetOutgoingV4: jest.fn(),
}))
jest.mock('./voiceV4Verification', () => ({ verifyOfferV4: jest.fn(), verifyAcceptV4: jest.fn() }))
// The reject case asserts the send options only; the fixture offer is not a full signed offer, so its schema check passes here.
jest.mock('./voiceV4Schema', () => ({ ...jest.requireActual('./voiceV4Schema'), offerV4SchemaOk: () => true }))
jest.mock('./voiceV4Relay', () => ({ buildVoiceV4Listen: jest.fn() }))
jest.mock('./nativeVoiceV4Bridge', () => ({ nativeVoiceV4Bridge: { cancelCaller: () => {} } }))
jest.mock('./nativeVoiceV4Handoff', () => ({
	createNativeVoiceV4Offer: jest.fn(),
	nativeV4HostRuntimeReady: () => false,
}))
jest.mock('./chatWorkerBridge', () => ({
	startWorkerVoiceListen: jest.fn(async () => true),
	stopWorkerVoiceListen: jest.fn(async () => {}),
	forgetWorkerVoiceCall: jest.fn(),
}))
jest.mock('./nativeIdentityPublic', () => ({ shellPublicEoaOrEmpty: () => '' }))
jest.mock('./chat', () => ({
	sendMessage: jest.fn(async () => false),
	sendVoiceV4Offer: jest.fn(),
	getOwnMailboxRouteArmor: () => 'OWN-ROUTE',
}))
jest.mock('../../vendor/conet-chat-sdk/dist/nodes.js', () => ({
	conetNodeUrl: () => '',
	pickVoiceV4Nodes: () => { const k = require('./__fixtures__/voiceRelayKeys'); return [0, 1].map(i => ({ domain: k.TEST_RELAY_LABELS[i].toLowerCase(), armoredPublicKey: k.TEST_RELAY_ARMORS[i] })) },
}))

import { Wallet } from 'ethers'
import { createVoiceCallController } from './voiceCallController'
import { createAcceptV4, createOfferV4, encryptForPeerTemporary } from './voiceV4Flow'
import { sendMessage, sendVoiceV4Offer } from './chat'
import { retainIncomingV4, retainOutgoingV4 } from './voiceV4Inbox'
import { startWorkerVoiceListen, stopWorkerVoiceListen } from './chatWorkerBridge'
import { buildVoiceV4Listen } from './voiceV4Relay'
import { browserVoiceEphemeralV4 } from './voiceEphemeralV4'
import { releasePreconnectCancelSend, verifiedPreconnectCancelFromLine } from '@/utils/voiceCallSession'
import { incomingCancelApplies } from './preconnectCancelSend'
import { webcrypto } from 'crypto'
import { TEST_RELAY_ARMORS as RELAYS } from './__fixtures__/voiceRelayKeys'

// The node test environment has no global crypto; createVoiceSessionKey reads it at call time, on the accept path.
if (typeof globalThis.crypto === 'undefined') Object.defineProperty(globalThis, 'crypto', { value: webcrypto })
import { verifyOfferV4 } from './voiceV4Verification'

const PRIVATE_KEY = '0x' + '11'.repeat(32)
const CALLER = new Wallet(PRIVATE_KEY).address
const PEER = '0x' + '22'.repeat(20)
const CALL_ID = 'ab'.repeat(16)
const SESSION_ID = 'cd'.repeat(16)

function fakeOffer(): Record<string, unknown> {
	const createdAt = Date.now()
	return {
		type: 'voice_call_offer_v1', proto: 4, callId: CALL_ID, sessionId: SESSION_ID,
		from: CALLER.toLowerCase(), to: PEER, createdAt, expiresAt: createdAt + 900_000, timestamp: createdAt,
		// D546: each prepared channel carries its temporary address; the caller's own pay is signed for it.
		cv: { sid: 'ee'.repeat(16), temp: '0x' + '33'.repeat(20), relayArmor: RELAYS[0] }, cV: { sid: 'ff'.repeat(16), temp: '0x' + '44'.repeat(20), relayArmor: RELAYS[1] },
	}
}

function controllerWith(onEndedAfterOffer?: (offer: { callId: string; sessionId: string; expiresAt: number }) => void) {
	return createVoiceCallController({
		privateKey: PRIVATE_KEY,
		localCallId: CALL_ID,
		peerEoa: PEER,
		peerPgp: 'PEER-PGP',
		peerRoute: 'PEER-ROUTE',
		allNodes: [],
		onEndedAfterOffer,
	})
}

beforeEach(() => {
	// resetMocks is on: the ephemeral-key store answers every forget, on the accept path and the end path.
	;(browserVoiceEphemeralV4.forget as jest.Mock).mockResolvedValue(undefined)
	// D546: the caller's own cv/cV pre-listen must reach voice_ready before the offer is sent; this stub reports both ready.
	;(startWorkerVoiceListen as jest.Mock).mockResolvedValue(true)
})

describe('callee: the decline control is sent with NoPush', () => {
	it('voice_call_reject_v1 is sent with beamioNoPush true, to the announced route', async () => {
		;(verifyOfferV4 as jest.Mock).mockResolvedValue(true)
		;(encryptForPeerTemporary as jest.Mock).mockResolvedValue('REJECT-ARMOR')
		;(sendMessage as jest.Mock).mockResolvedValue(true)
		const ctrl = controllerWith()
		expect(await ctrl.rejectIncoming(fakeOffer() as never, 'declined')).toBe(true)
		expect(sendMessage).toHaveBeenCalledTimes(1)
		const opts = (sendMessage as jest.Mock).mock.calls[0][4]
		expect(opts).toEqual({ beamioNoPush: true, recipientRouteArmored: 'PEER-ROUTE' })
	})
})

describe('caller: an offer ended after it reached the relay, before any accept', () => {
	beforeEach(() => {
		// resetMocks is on: the retained-offer stub is set again for every case.
		;(retainOutgoingV4 as jest.Mock).mockResolvedValue(true)
	})

	it('reports the handed offer once, with its call handles, when the call ends during the send', async () => {
		const offer = fakeOffer()
		;(createOfferV4 as jest.Mock).mockResolvedValue(offer)
		const onEndedAfterOffer = jest.fn()
		let ctrl: ReturnType<typeof controllerWith> | undefined
		;(sendVoiceV4Offer as jest.Mock).mockImplementation(async () => {
			await ctrl!.end(false)
			return true
		})
		ctrl = controllerWith(onEndedAfterOffer)
		expect(await ctrl.startOutgoing()).toBeNull()
		expect(onEndedAfterOffer).toHaveBeenCalledTimes(1)
		expect(onEndedAfterOffer).toHaveBeenCalledWith({ callId: CALL_ID, sessionId: SESSION_ID, expiresAt: offer.expiresAt })
	})

	it('reports nothing when the offer never reached the relay', async () => {
		;(createOfferV4 as jest.Mock).mockResolvedValue(fakeOffer())
		const onEndedAfterOffer = jest.fn()
		let ctrl: ReturnType<typeof controllerWith> | undefined
		;(sendVoiceV4Offer as jest.Mock).mockImplementation(async () => {
			await ctrl!.end(false)
			return false
		})
		ctrl = controllerWith(onEndedAfterOffer)
		expect(await ctrl.startOutgoing()).toBeNull()
		expect(onEndedAfterOffer).not.toHaveBeenCalled()
	})

	it('receiving a 建通中 cancel ends the caller and clears its own keys (offer side, no notify back)', async () => {
		;(createOfferV4 as jest.Mock).mockResolvedValue(fakeOffer())
		;(sendVoiceV4Offer as jest.Mock).mockResolvedValue(true)
		const ctrl = controllerWith()
		expect(await ctrl.startOutgoing()).toMatchObject({ callId: CALL_ID })
		await ctrl.end(false)
		expect(browserVoiceEphemeralV4.forget).toHaveBeenCalledTimes(2)
		expect(browserVoiceEphemeralV4.forget).toHaveBeenCalledWith({ sid: 'ee'.repeat(16) })
		expect(browserVoiceEphemeralV4.forget).toHaveBeenCalledWith({ sid: 'ff'.repeat(16) })
	})
})

describe('callee: a call that ends while its accept is being sent', () => {
	function incomingOffer(): Record<string, unknown> {
		return { ...fakeOffer(), from: PEER.toLowerCase(), to: CALLER.toLowerCase() }
	}
	function fakeAccept(): Record<string, unknown> {
		const createdAt = Date.now()
		return {
			type: 'voice_call_accept_v1', proto: 4, callId: CALL_ID, sessionId: SESSION_ID,
			from: CALLER.toLowerCase(), to: PEER.toLowerCase(), createdAt, expiresAt: createdAt + 900_000, timestamp: createdAt,
			ev: { sid: '11'.repeat(16), temp: '0x' + '55'.repeat(20), relayArmor: RELAYS[0] }, eV: { sid: '33'.repeat(16), temp: '0x' + '66'.repeat(20), relayArmor: RELAYS[1] },
		}
	}

	beforeEach(() => {
		// resetMocks is on: every stub on the accept path is set again for every case.
		;(verifyOfferV4 as jest.Mock).mockResolvedValue(true)
		;(createAcceptV4 as jest.Mock).mockResolvedValue(fakeAccept())
		;(retainIncomingV4 as jest.Mock).mockResolvedValue(true)
		;(buildVoiceV4Listen as jest.Mock).mockResolvedValue({})
		;(startWorkerVoiceListen as jest.Mock).mockResolvedValue(true)
		;(stopWorkerVoiceListen as jest.Mock).mockResolvedValue(undefined)
		;(encryptForPeerTemporary as jest.Mock).mockResolvedValue('ARMOR')
	})

	it('the accept is sent, then the plaintext end is sent once, with NoPush, to the announced route', async () => {
		let ctrl: ReturnType<typeof controllerWith> | undefined
		;(sendMessage as jest.Mock)
			.mockImplementationOnce(async () => { await ctrl!.end(true); return true })
			.mockResolvedValueOnce(true)
		ctrl = controllerWith()
		expect(await ctrl.acceptIncoming(incomingOffer() as never)).toBeNull()
		expect(sendMessage).toHaveBeenCalledTimes(2)
		expect((sendMessage as jest.Mock).mock.calls[0][4]).toEqual({ recipientRouteArmored: 'PEER-ROUTE' })
		expect((sendMessage as jest.Mock).mock.calls[1][4]).toEqual({ beamioNoPush: true, pageDirect: true, recipientRouteArmored: 'PEER-ROUTE' })
		// The end is the plaintext pre-connect cancel (Chat call protocol §5A): the accept is the only frame wrapped for the peer.
		expect(encryptForPeerTemporary).toHaveBeenCalledTimes(1)
		const end = JSON.parse((sendMessage as jest.Mock).mock.calls[1][1] as string)
		expect(Object.keys(end).sort()).toEqual(['callId', 'createdAt', 'expiresAt', 'from', 'proto', 'sessionId', 'timestamp', 'to', 'type'])
		expect(end).toMatchObject({ type: 'voice_end_v1', proto: 4, callId: CALL_ID, sessionId: SESSION_ID, from: CALLER.toLowerCase(), to: PEER.toLowerCase() })
	})

	it('the accept is not sent: no end is sent', async () => {
		;(sendMessage as jest.Mock).mockResolvedValueOnce(false)
		const ctrl = controllerWith()
		expect(await ctrl.acceptIncoming(incomingOffer() as never)).toBeNull()
		expect(sendMessage).toHaveBeenCalledTimes(1)
	})

	it('the accept is not sent and the call ends during that send: no end is sent', async () => {
		let ctrl: ReturnType<typeof controllerWith> | undefined
		;(sendMessage as jest.Mock).mockImplementationOnce(async () => { await ctrl!.end(true); return false })
		ctrl = controllerWith()
		expect(await ctrl.acceptIncoming(incomingOffer() as never)).toBeNull()
		expect(sendMessage).toHaveBeenCalledTimes(1)
	})

	it('the accept is sent and the call stays live: one accept, no end', async () => {
		;(sendMessage as jest.Mock).mockResolvedValueOnce(true)
		const ctrl = controllerWith()
		expect(await ctrl.acceptIncoming(incomingOffer() as never)).toMatchObject({ callId: CALL_ID })
		expect(sendMessage).toHaveBeenCalledTimes(1)
	})

	it('receiving a 建通中 cancel ends the callee and clears its own keys (accept side, no notify back)', async () => {
		;(sendMessage as jest.Mock).mockResolvedValueOnce(true)
		const ctrl = controllerWith()
		expect(await ctrl.acceptIncoming(incomingOffer() as never)).toMatchObject({ callId: CALL_ID })
		await ctrl.end(false)
		expect(browserVoiceEphemeralV4.forget).toHaveBeenCalledTimes(2)
		expect(browserVoiceEphemeralV4.forget).toHaveBeenCalledWith({ sid: '11'.repeat(16) })
		expect(browserVoiceEphemeralV4.forget).toHaveBeenCalledWith({ sid: '33'.repeat(16) })
		expect(sendMessage).toHaveBeenCalledTimes(1)
	})

	it('the peer ends the call during the accept send (end without notify): no end is sent back', async () => {
		// The once-per-call claim is process-wide; the case above with the same ids already claimed it. Release it so this case runs its own send path.
		releasePreconnectCancelSend(CALL_ID, SESSION_ID)
		let ctrl: ReturnType<typeof controllerWith> | undefined
		;(sendMessage as jest.Mock)
			.mockImplementationOnce(async () => { await ctrl!.end(false); return true })
			.mockResolvedValueOnce(true)
		ctrl = controllerWith()
		expect(await ctrl.acceptIncoming(incomingOffer() as never)).toBeNull()
		expect(sendMessage).toHaveBeenCalledTimes(1)
	})

	it('receiver: the peer cancel during the accept send ends the callee, and no echo reaches the peer', async () => {
		releasePreconnectCancelSend(CALL_ID, SESSION_ID)
		let ctrl: ReturnType<typeof controllerWith> | undefined
		;(sendMessage as jest.Mock)
			.mockImplementationOnce(async () => { await ctrl!.end(false); return true })
			.mockResolvedValueOnce(true)
		ctrl = controllerWith()
		expect(await ctrl.acceptIncoming(incomingOffer() as never)).toBeNull()
		// Only the accept frame leaves the device; the echo that used to follow it is absent.
		expect(sendMessage).toHaveBeenCalledTimes(1)
		// The callee's own state ends with the peer's cancel: the keys of its accept are forgotten.
		expect(browserVoiceEphemeralV4.forget).toHaveBeenCalledWith({ sid: '11'.repeat(16) })
		expect(browserVoiceEphemeralV4.forget).toHaveBeenCalledWith({ sid: '33'.repeat(16) })
	})

	it('receiver: the caller verifies the callee end sent during the accept, and its call ends at once', async () => {
		// The caller is the peer of this callee: its own offer, retained, not yet active. Other ids keep this case off the claim of the cases above.
		const callerAddr = new Wallet('0x' + '33'.repeat(32)).address.toLowerCase()
		const callId = 'ef'.repeat(16)
		const sessionId = '01'.repeat(16)
		const callerOffer = { ...fakeOffer(), callId, sessionId, from: callerAddr, to: CALLER.toLowerCase() }
		let ctrl: ReturnType<typeof controllerWith> | undefined
		;(sendMessage as jest.Mock)
			.mockImplementationOnce(async () => { await ctrl!.end(true); return true })
			.mockResolvedValueOnce(true)
		ctrl = createVoiceCallController({
			privateKey: PRIVATE_KEY, localCallId: callId, peerEoa: callerAddr,
			peerPgp: 'PEER-PGP', peerRoute: 'PEER-ROUTE', allNodes: [],
		})
		expect(await ctrl.acceptIncoming(callerOffer as never)).toBeNull()
		// The callee's end as it leaves the device: the chat text, and the chat line that carries it (signed by the callee).
		const text = (sendMessage as jest.Mock).mock.calls[1][1] as string
		const wire = JSON.stringify({
			timestamp: Date.now(), text, from: CALLER.toLowerCase(), signMessage: await new Wallet(PRIVATE_KEY).signMessage(text),
		})
		// The caller's page: the verified pre-connect cancel of the call it retained (App.tsx:2594, isActive false).
		const cancel = verifiedPreconnectCancelFromLine(wire, {
			localAddress: callerAddr,
			offerFor: (c, s) => (c === callId && s === sessionId ? (callerOffer as never) : null),
			isActive: () => false,
		})
		expect(cancel).not.toBeNull()
		// The page ends on that cancel while the call is dialing or answered and not yet active (chat.tsx:4798).
		expect(incomingCancelApplies({ ringing: false, accepting: false, acceptingIds: null, connected: null, dialing: { callId, sessionId } }, { callId, sessionId })).toBe(true)
	})
})
