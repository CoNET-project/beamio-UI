/**
 * @jest-environment node
 *
 * D556 item 2 (B6 P1′): pay exits the signalling. The callee signs its own listen pay for ev and eV, as the caller does for cv and cV:
 * payer is the callee's own EOA, notAfter is floor(offer.expiresAt / 1000), maxBytes and maxSeconds are 0. Nothing of it
 * travels in the accept.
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
	sendMessage: jest.fn(async () => true),
	sendVoiceV4Offer: jest.fn(),
	getOwnMailboxRouteArmor: () => 'OWN-ROUTE',
}))
jest.mock('../../vendor/conet-chat-sdk/dist/nodes.js', () => ({
	conetNodeUrl: () => '',
	pickVoiceV4Nodes: () => { const k = require('./__fixtures__/voiceRelayKeys'); return [0, 1].map(i => ({ domain: k.TEST_RELAY_LABELS[i].toLowerCase(), armoredPublicKey: k.TEST_RELAY_ARMORS[i] })) },
}))

import { Wallet, verifyMessage } from 'ethers'
import { webcrypto } from 'crypto'
import { createVoiceCallController } from './voiceCallController'
import { createAcceptV4, encryptForPeerTemporary } from './voiceV4Flow'
import { verifyOfferV4 } from './voiceV4Verification'
import { buildVoiceV4Listen } from './voiceV4Relay'
import { startWorkerVoiceListen, stopWorkerVoiceListen } from './chatWorkerBridge'
import { retainIncomingV4 } from './voiceV4Inbox'
import { sendMessage } from './chat'
import { browserVoiceEphemeralV4 } from './voiceEphemeralV4'
import { voicePayText } from '../../vendor/conet-chat-sdk/dist/voice-v3.js'
import { TEST_RELAY_ARMORS as RELAYS } from './__fixtures__/voiceRelayKeys'

if (typeof globalThis.crypto === 'undefined') Object.defineProperty(globalThis, 'crypto', { value: webcrypto })

const CALLEE_KEY = '0x' + '11'.repeat(32)
const CALLEE = new Wallet(CALLEE_KEY).address.toLowerCase()
const CALLER = '0x' + '22'.repeat(20)
const EV_TEMP = '0x' + '33'.repeat(20)
const EV_V_TEMP = '0x' + '44'.repeat(20)
const CHANNEL = { key: 'a'.repeat(43) + '=', wk: 'b'.repeat(43) + '=', tempPgpFpr: '', auth: { from: CALLER, validUntil: 0, sig: '0x' } }

function incomingOffer() {
	const createdAt = Date.now()
	return {
		type: 'voice_call_offer_v1', proto: 4, callId: 'ab'.repeat(16), sessionId: 'cd'.repeat(16), from: CALLER, to: CALLEE,
		createdAt, expiresAt: createdAt + 900_000, timestamp: createdAt, sig: '0x',
		cv: { ...CHANNEL, sid: 'ee'.repeat(16), temp: '0x' + '55'.repeat(20), relayArmor: RELAYS[2] },
		cV: { ...CHANNEL, sid: 'ff'.repeat(16), temp: '0x' + '66'.repeat(20), relayArmor: RELAYS[3] },
	}
}

/** The accept as createAcceptV4 returns it after P1′: no pay anywhere. */
function accept(offer: ReturnType<typeof incomingOffer>) {
	return {
		type: 'voice_call_accept_v1', proto: 4, callId: offer.callId, sessionId: offer.sessionId, from: CALLEE, to: CALLER,
		createdAt: Date.now(), expiresAt: offer.expiresAt,
		ev: { ...CHANNEL, sid: '11'.repeat(16), temp: EV_TEMP, relayArmor: RELAYS[0] },
		eV: { ...CHANNEL, sid: '22'.repeat(16), temp: EV_V_TEMP, relayArmor: RELAYS[1] },
		sig: '0x',
	}
}

beforeEach(() => {
	const offer = incomingOffer()
	;(verifyOfferV4 as jest.Mock).mockResolvedValue(true)
	;(createAcceptV4 as jest.Mock).mockResolvedValue(accept(offer))
	;(buildVoiceV4Listen as jest.Mock).mockImplementation(async (ch: { sid: string }, pay: object, payer: string, relay: string) => ({ sessionId: ch.sid, pay, payer, relay }))
	;(encryptForPeerTemporary as jest.Mock).mockResolvedValue('ARMOR')
	;(startWorkerVoiceListen as jest.Mock).mockResolvedValue(true)
	// resetMocks is on: every stub on the accept path is set again for every case.
	;(stopWorkerVoiceListen as jest.Mock).mockResolvedValue(undefined)
	;(retainIncomingV4 as jest.Mock).mockResolvedValue(true)
	;(sendMessage as jest.Mock).mockResolvedValue(true)
	;(browserVoiceEphemeralV4.forget as jest.Mock).mockResolvedValue(undefined)
})

function controller() {
	return createVoiceCallController({ privateKey: CALLEE_KEY, localCallId: 'ab'.repeat(16), peerEoa: CALLER, peerPgp: 'PEER-PGP', peerRoute: 'PEER-ROUTE', allNodes: [] })
}

describe('P1′ the callee signs its own listen pay', () => {
	test('acceptIncoming opens ev and eV with pays the callee signed for itself (payer = own EOA, notAfter from the offer expiry, zero limits)', async () => {
		const offer = incomingOffer()
		;(createAcceptV4 as jest.Mock).mockResolvedValue(accept(offer))
		const out = await controller().acceptIncoming(offer as never)
		expect(out).not.toBeNull()
		const calls = (buildVoiceV4Listen as jest.Mock).mock.calls as Array<[{ temp: string }, { role: string; temp: string; notAfter: number; maxBytes: number; maxSeconds: number; sig: string }, string]>
		expect(calls).toHaveLength(2)
		for (const [ch, pay, payer] of calls) {
			expect(payer).toBe(CALLEE)
			expect(['ev', 'eV']).toContain(pay.role)
			expect(pay.temp).toBe(ch.temp)
			expect(pay.notAfter).toBe(Math.floor(offer.expiresAt / 1000))
			expect(pay.maxBytes).toBe(0)
			expect(pay.maxSeconds).toBe(0)
			expect(verifyMessage(voicePayText(pay.temp, pay.notAfter, 0, 0), pay.sig).toLowerCase()).toBe(CALLEE)
		}
		expect(calls.map(c => c[1].role).sort()).toEqual(['eV', 'ev'])
	})

	test('the accept handed to createAcceptV4 callers carries no pay: the controller never reads one', async () => {
		const offer = incomingOffer()
		const bare = accept(offer)
		expect(Object.keys(bare).filter(k => k.endsWith('_pay'))).toEqual([])
		;(createAcceptV4 as jest.Mock).mockResolvedValue(bare)
		expect(await controller().acceptIncoming(offer as never)).not.toBeNull()
	})
})
