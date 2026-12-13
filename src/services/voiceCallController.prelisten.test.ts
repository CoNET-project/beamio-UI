/**
 * @jest-environment node
 *
 * D546 (Chat call protocol §5A / B6 §5): the caller pre-listens on its own cv and cV, with pay signed by its own identity,
 * and both listens must be ready before the offer is sent. A failed pre-listen, send, bind or cancel releases both listens.
 * The accept only attaches the callee's remote material to the open listens; it never signs the caller's pay.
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
	retainOutgoingV4: jest.fn(),
	retainIncomingV4: jest.fn(),
	forgetOutgoingV4: jest.fn(),
}))
jest.mock('./voiceV4Verification', () => ({ verifyOfferV4: jest.fn(), verifyAcceptV4: jest.fn() }))
jest.mock('./voiceV4Schema', () => ({ ...jest.requireActual('./voiceV4Schema'), offerV4SchemaOk: () => true }))
jest.mock('./voiceV4Relay', () => ({ buildVoiceV4Listen: jest.fn() }))
jest.mock('./nativeVoiceV4Bridge', () => ({ nativeVoiceV4Bridge: { cancelCaller: () => {} } }))
jest.mock('./nativeVoiceV4Handoff', () => ({
	createNativeVoiceV4Offer: jest.fn(),
	nativeV4HostRuntimeReady: () => false,
}))
jest.mock('./chatWorkerBridge', () => ({
	startWorkerVoiceListen: jest.fn(),
	stopWorkerVoiceListen: jest.fn(),
	forgetWorkerVoiceCall: jest.fn(),
}))
jest.mock('./infraNodeTable', () => ({ relayArmorIsInfrastructureNode: jest.fn() }))
jest.mock('./nativeIdentityPublic', () => ({ shellPublicEoaOrEmpty: () => '' }))
jest.mock('./chat', () => ({
	sendMessage: jest.fn(),
	sendVoiceV4Offer: jest.fn(),
	getOwnMailboxRouteArmor: () => 'OWN-ROUTE',
}))
jest.mock('../../vendor/conet-chat-sdk/dist/nodes.js', () => ({
	conetNodeUrl: () => '',
	pickVoiceV4Nodes: () => { const k = require('./__fixtures__/voiceRelayKeys'); return [0, 1].map(i => ({ domain: k.TEST_RELAY_LABELS[i].toLowerCase(), armoredPublicKey: k.TEST_RELAY_ARMORS[i] })) },
}))

import { Wallet, verifyMessage } from 'ethers'
import { createVoiceCallController } from './voiceCallController'
import { createOfferV4 } from './voiceV4Flow'
import { sendVoiceV4Offer } from './chat'
import { retainOutgoingV4 } from './voiceV4Inbox'
import { verifyAcceptV4 } from './voiceV4Verification'
import { startWorkerVoiceListen, stopWorkerVoiceListen, forgetWorkerVoiceCall } from './chatWorkerBridge'
import { buildVoiceV4Listen } from './voiceV4Relay'
import { relayArmorIsInfrastructureNode } from './infraNodeTable'
import { browserVoiceEphemeralV4 } from './voiceEphemeralV4'
import { voicePayText } from '../../vendor/conet-chat-sdk/dist/voice-v3.js'
import { webcrypto } from 'crypto'
import { TEST_RELAY_ARMORS as RELAYS, TEST_RELAY_LABELS as LABELS } from './__fixtures__/voiceRelayKeys'

if (typeof globalThis.crypto === 'undefined') Object.defineProperty(globalThis, 'crypto', { value: webcrypto })

const PRIVATE_KEY = '0x' + '11'.repeat(32)
const CALLER = new Wallet(PRIVATE_KEY).address.toLowerCase()
const PEER = '0x' + '22'.repeat(20)
const CALL_ID = 'ab'.repeat(16)
const SESSION_ID = 'cd'.repeat(16)
const CV_SID = 'ee'.repeat(16)
const CV_V_SID = 'ff'.repeat(16)
const CV_TEMP = Wallet.createRandom().address.toLowerCase()
const CV_V_TEMP = Wallet.createRandom().address.toLowerCase()

function channel(sid: string, temp: string, relayArmor: string = RELAYS[0]) {
	return { relayArmor, sid, key: 'a'.repeat(43) + '=', wk: 'b'.repeat(43) + '=', temp, tempPgpFpr: 'c'.repeat(40), auth: { from: CALLER, validUntil: 0, sig: '0x' }, tempPgpArmor: '' }
}

/** The caller's offer as createOfferV4 returns it: cv and cV prepared, no pay yet (the pay is the caller's own signature). */
function fakeOffer() {
	const createdAt = Date.now()
	return {
		type: 'voice_call_offer_v1', proto: 4, callId: CALL_ID, sessionId: SESSION_ID,
		from: CALLER, to: PEER, createdAt, expiresAt: createdAt + 900_000, timestamp: createdAt, sig: '0x',
		cv: channel(CV_SID, CV_TEMP, RELAYS[0]), cV: channel(CV_V_SID, CV_V_TEMP, RELAYS[1]),
	}
}

/** The callee's accept (verification is mocked): it names the callee's receiving relays, and carries no pay for the caller. */
function fakeAccept(offer: ReturnType<typeof fakeOffer>) {
	const calleeEv = channel('11'.repeat(16), '0x' + '33'.repeat(20), RELAYS[2])
	const calleeEV = channel('22'.repeat(16), '0x' + '44'.repeat(20), RELAYS[3])
	return { type: 'voice_call_accept_v1', proto: 4, callId: offer.callId, sessionId: offer.sessionId, from: PEER, to: CALLER, ev: calleeEv, eV: calleeEV }
}

function controller(onEndedAfterOffer?: (offer: { callId: string; sessionId: string; expiresAt: number }) => void, bindBrowserCall?: () => boolean) {
	return createVoiceCallController({
		privateKey: PRIVATE_KEY,
		localCallId: CALL_ID,
		peerEoa: PEER,
		peerPgp: 'PEER-PGP',
		peerRoute: 'PEER-ROUTE',
		allNodes: [],
		onEndedAfterOffer,
		bindBrowserCall,
	})
}

beforeEach(() => {
	// The jest config resets mocks before each test, so every behaviour is set here.
	;(createOfferV4 as jest.Mock).mockImplementation(async () => fakeOffer())
	;(retainOutgoingV4 as jest.Mock).mockImplementation(async () => true)
	;(sendVoiceV4Offer as jest.Mock).mockImplementation(async () => true)
	;(startWorkerVoiceListen as jest.Mock).mockImplementation(async () => true)
	;(stopWorkerVoiceListen as jest.Mock).mockImplementation(async () => {})
	;(forgetWorkerVoiceCall as jest.Mock).mockImplementation(() => {})
	;(buildVoiceV4Listen as jest.Mock).mockImplementation(async (ch: { sid: string }, pay: object, payer: string, relay: string) => ({ sessionId: ch.sid, pay, payer, relay }))
	;(verifyAcceptV4 as jest.Mock).mockImplementation(async () => true)
	;(relayArmorIsInfrastructureNode as jest.Mock).mockResolvedValue(true)
	;(browserVoiceEphemeralV4.forget as jest.Mock).mockImplementation(async () => {})
})

/** The config the pre-listen opened: the listen for this channel, by session id. */
const preListenCall = () => (startWorkerVoiceListen as jest.Mock).mock.calls[0]

describe('caller pre-listen: both listens are ready before the offer is sent', () => {
	test('the own cv and cV listens open before the offer goes out, as a pre-listen (no remote yet)', async () => {
		const ctrl = controller()
		const channelOut = await ctrl.startOutgoing()
		expect(channelOut).not.toBeNull()
		expect(startWorkerVoiceListen).toHaveBeenCalledTimes(1)
		const [sid, cfg] = preListenCall()
		expect(sid).toBe(CV_SID)
		expect(cfg.prelisten).toBe(true)
		expect(cfg.own.voice.sid).toBe(CV_SID)
		expect(cfg.own.video.sid).toBe(CV_V_SID)
		expect((startWorkerVoiceListen as jest.Mock).mock.invocationCallOrder[0])
			.toBeLessThan((sendVoiceV4Offer as jest.Mock).mock.invocationCallOrder[0])
	})

	test('a pre-listen that does not reach voice_ready sends no offer and releases both listens', async () => {
		;(startWorkerVoiceListen as jest.Mock).mockImplementation(async () => false)
		const ctrl = controller()
		expect(await ctrl.startOutgoing()).toBeNull()
		expect(sendVoiceV4Offer).not.toHaveBeenCalled()
		expect(stopWorkerVoiceListen).toHaveBeenCalledWith(CV_SID, false)
		expect(forgetWorkerVoiceCall).toHaveBeenCalledWith(CV_SID)
	})

	test('an offer that does not go out releases the pre-listen', async () => {
		;(sendVoiceV4Offer as jest.Mock).mockImplementation(async () => false)
		const ctrl = controller()
		expect(await ctrl.startOutgoing()).toBeNull()
		expect(stopWorkerVoiceListen).toHaveBeenCalledWith(CV_SID, false)
		expect(forgetWorkerVoiceCall).toHaveBeenCalledWith(CV_SID)
	})

	test('a bind refused by the page releases the pre-listen and sends no offer', async () => {
		const ctrl = controller(undefined, () => false)
		expect(await ctrl.startOutgoing()).toBeNull()
		expect(sendVoiceV4Offer).not.toHaveBeenCalled()
		expect(stopWorkerVoiceListen).toHaveBeenCalledWith(CV_SID, false)
		expect(forgetWorkerVoiceCall).toHaveBeenCalledWith(CV_SID)
	})

	test('a cancel while the pre-listen is open releases both listens', async () => {
		// The offer never resolves: the call is still before its send when the user ends it.
		;(sendVoiceV4Offer as jest.Mock).mockImplementation(() => new Promise(() => {}))
		const ctrl = controller()
		void ctrl.startOutgoing()
		// The relay keyIDs are read from the announced public keys first, so the pre-listen starts a few ticks later.
		for (let i = 0; i < 200 && !(startWorkerVoiceListen as jest.Mock).mock.calls.length; i++) await new Promise(resolve => setTimeout(resolve, 5))
		await ctrl.end(true)
		expect(stopWorkerVoiceListen).toHaveBeenCalledWith(CV_SID, true)
		expect(forgetWorkerVoiceCall).toHaveBeenCalledWith(CV_SID)
	})
})

describe('caller pay: signed by the caller, not by the callee', () => {
	test('each own listen carries the caller-signed pay for its channel, with the offer expiry and zero limits', async () => {
		const ctrl = controller()
		const offer = fakeOffer()
		await ctrl.startOutgoing()
		const cfg = preListenCall()[1]
		const relayA = cfg.own.voice.listens[LABELS[0].toLowerCase()]
		expect(relayA.payer).toBe(CALLER)
		expect(relayA.pay.role).toBe('cv')
		expect(relayA.pay.notAfter).toBe(Math.floor(offer.expiresAt / 1000))
		expect(relayA.pay.maxBytes).toBe(0)
		expect(relayA.pay.maxSeconds).toBe(0)
		expect(verifyMessage(voicePayText(CV_TEMP, relayA.pay.notAfter, 0, 0), relayA.pay.sig).toLowerCase()).toBe(CALLER)
		const videoA = cfg.own.video.listens[LABELS[1].toLowerCase()]
		expect(videoA.pay.role).toBe('cV')
		expect(verifyMessage(voicePayText(CV_V_TEMP, videoA.pay.notAfter, 0, 0), videoA.pay.sig).toLowerCase()).toBe(CALLER)
	})

	test('the accept attaches the callee remote to the open listens, and does not reuse a callee-signed pay', async () => {
		const ctrl = controller()
		const offer = fakeOffer()
		await ctrl.startOutgoing()
		const accept = fakeAccept(offer)
		const out = await ctrl.applyAccept(accept as never)
		expect(out).toEqual({ sessionId: CV_SID, peerSessionId: accept.ev.sid })
		const [sid, cfg] = (startWorkerVoiceListen as jest.Mock).mock.calls[1]
		expect(sid).toBe(CV_SID)
		expect(cfg.prelisten).toBeUndefined()
		expect(cfg.remote.voice.sid).toBe(accept.ev.sid)
		expect(cfg.remote.voice.relay).toBe(LABELS[2])
		expect(cfg.remote.video.relay).toBe(LABELS[3])
		expect(cfg.own.voice.listens[LABELS[0].toLowerCase()].payer).toBe(CALLER)
	})

	test('an accept that fails to attach returns null (the setup-failure path), and the listens stay for end() to release', async () => {
		const ctrl = controller()
		const offer = fakeOffer()
		await ctrl.startOutgoing()
		;(startWorkerVoiceListen as jest.Mock).mockImplementation(async () => false)
		expect(await ctrl.applyAccept(fakeAccept(offer) as never)).toBeNull()
		await ctrl.end(true)
		expect(stopWorkerVoiceListen).toHaveBeenLastCalledWith(CV_SID, true)
	})

	test('applyAccept resolves voice and video relay labels in parallel, and aborts attach if one fails or call ends', async () => {
		const relayKeyMod = require('./voiceV4RelayKey') as { relayLabelOfArmor: (armor: string) => Promise<string | null> }
		let spy = jest.spyOn(relayKeyMod, 'relayLabelOfArmor')
		try {
			// 1. Both labels are initiated before either resolves
			const ctrl = controller()
			const offer = fakeOffer()
			await ctrl.startOutgoing()
			const pendingResolvers: Array<(v: string | null) => void> = []
			let callCount = 0
			spy.mockImplementation(() => {
				callCount += 1
				if (callCount <= 2) {
					return new Promise<string | null>(resolve => { pendingResolvers.push(resolve) })
				}
				return Promise.resolve(LABELS[2])
			})
			const accept = fakeAccept(offer)
			const applyPromise = ctrl.applyAccept(accept as never)
			for (let i = 0; i < 40 && pendingResolvers.length < 2; i++) await Promise.resolve()
			expect(pendingResolvers).toHaveLength(2)
			expect(startWorkerVoiceListen).toHaveBeenCalledTimes(1)
			pendingResolvers[0](LABELS[2])
			pendingResolvers[1](LABELS[3])
			const attached = await applyPromise
			expect(attached).toEqual({ sessionId: CV_SID, peerSessionId: accept.ev.sid })
			expect(startWorkerVoiceListen).toHaveBeenCalledTimes(2)
			spy.mockRestore()

			// 2. If one relay label returns null, applyAccept returns null without calling attach
			const ctrlFail = controller()
			await ctrlFail.startOutgoing()
			;(startWorkerVoiceListen as jest.Mock).mockClear()
			;(stopWorkerVoiceListen as jest.Mock).mockClear()
			spy = jest.spyOn(relayKeyMod, 'relayLabelOfArmor')
			spy.mockResolvedValueOnce(LABELS[2]).mockResolvedValueOnce(null)
			expect(await ctrlFail.applyAccept(fakeAccept(offer) as never)).toBeNull()
			expect(startWorkerVoiceListen).not.toHaveBeenCalled()
			await ctrlFail.end(true)
			expect(stopWorkerVoiceListen).toHaveBeenLastCalledWith(CV_SID, true)
			spy.mockRestore()

			// 3. If cancelled while parallel resolution is in flight, completing labels does not attach
			const ctrlCancel = controller()
			await ctrlCancel.startOutgoing()
			;(startWorkerVoiceListen as jest.Mock).mockClear()
			const cancelResolvers: Array<(v: string | null) => void> = []
			spy = jest.spyOn(relayKeyMod, 'relayLabelOfArmor')
			spy.mockImplementation(() => new Promise<string | null>(resolve => { cancelResolvers.push(resolve) }))
			const cancelledApply = ctrlCancel.applyAccept(fakeAccept(offer) as never)
			for (let i = 0; i < 40 && cancelResolvers.length < 2; i++) await Promise.resolve()
			expect(cancelResolvers).toHaveLength(2)
			await ctrlCancel.end(true)
			cancelResolvers[0](LABELS[2])
			cancelResolvers[1](LABELS[3])
			expect(await cancelledApply).toBeNull()
			expect(startWorkerVoiceListen).not.toHaveBeenCalled()
		} finally {
			spy.mockRestore()
		}
	})
})
