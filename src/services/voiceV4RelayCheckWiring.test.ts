/**
 * @jest-environment node
 *
 * D556 item 3 (B6 R3-P2, A1-1, F7): the relay public key check is wired into both sides. The callee refuses an offer whose relay keys
 * are not infrastructure node keys (no ring, the existing `declined`, once per callId, no push). The caller treats an accept with
 * such keys as F7: it ends the call as connection_lost and sends the nine-key plaintext voice_end_v1 with expiresAt = createdAt + 15 min.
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
jest.mock('./infraNodeTable', () => ({ relayArmorIsInfrastructureNode: jest.fn() }))
jest.mock('./nativeIdentityPublic', () => ({ shellPublicEoaOrEmpty: () => '' }))
jest.mock('./chat', () => ({
	sendMessage: jest.fn(async () => true),
	sendVoiceV4Offer: jest.fn(),
	getOwnMailboxRouteArmor: jest.fn(() => 'OWN-ROUTE'),
}))
jest.mock('../../vendor/conet-chat-sdk/dist/nodes.js', () => ({
	conetNodeUrl: () => '',
	pickVoiceV4Nodes: () => { const k = require('./__fixtures__/voiceRelayKeys'); return [0, 1].map(i => ({ domain: k.TEST_RELAY_LABELS[i].toLowerCase(), armoredPublicKey: k.TEST_RELAY_ARMORS[i] })) },
}))

import { Wallet } from 'ethers'
import { webcrypto } from 'crypto'
import { createVoiceCallController, declineIncomingVoiceOffer } from './voiceCallController'
import { createOfferV4, createAcceptV4, encryptForPeerTemporary } from './voiceV4Flow'
import { verifyOfferV4, verifyAcceptV4 } from './voiceV4Verification'
import { buildVoiceV4Listen } from './voiceV4Relay'
import { startWorkerVoiceListen, stopWorkerVoiceListen, forgetWorkerVoiceCall } from './chatWorkerBridge'
import { retainOutgoingV4 } from './voiceV4Inbox'
import { sendMessage, sendVoiceV4Offer, getOwnMailboxRouteArmor } from './chat'
import { browserVoiceEphemeralV4 } from './voiceEphemeralV4'
import { relayArmorIsInfrastructureNode } from './infraNodeTable'
import { declineWhenRelayCheckFails } from './voiceV4RelayCheck'
import { TEST_RELAY_ARMORS as RELAYS } from './__fixtures__/voiceRelayKeys'

if (typeof globalThis.crypto === 'undefined') Object.defineProperty(globalThis, 'crypto', { value: webcrypto })

const KEY = '0x' + '11'.repeat(32)
const ME = new Wallet(KEY).address.toLowerCase()
const PEER = '0x' + '22'.repeat(20)
const CHANNEL = { key: 'a'.repeat(43) + '=', wk: 'b'.repeat(43) + '=', tempPgpFpr: '', auth: { from: ME, validUntil: 0, sig: '0x' } }
const CV_SID = 'ee'.repeat(16)

function offerFrom(from: string, to: string) {
	const createdAt = Date.now()
	return {
		type: 'voice_call_offer_v1', proto: 4, callId: 'ab'.repeat(16), sessionId: 'cd'.repeat(16), from, to,
		createdAt, expiresAt: createdAt + 900_000, timestamp: createdAt, sig: '0x',
		cv: { ...CHANNEL, sid: CV_SID, temp: '0x' + '33'.repeat(20), relayArmor: RELAYS[0] },
		cV: { ...CHANNEL, sid: 'ff'.repeat(16), temp: '0x' + '44'.repeat(20), relayArmor: RELAYS[1] },
	}
}
const fakeAccept = (offer: ReturnType<typeof offerFrom>) => ({
	type: 'voice_call_accept_v1', proto: 4, callId: offer.callId, sessionId: offer.sessionId, from: PEER, to: ME,
	createdAt: Date.now(), expiresAt: offer.expiresAt, sig: '0x',
	ev: { ...CHANNEL, sid: '11'.repeat(16), temp: '0x' + '55'.repeat(20), relayArmor: RELAYS[2] },
	eV: { ...CHANNEL, sid: '22'.repeat(16), temp: '0x' + '66'.repeat(20), relayArmor: RELAYS[3] },
})

beforeEach(() => {
	// resetMocks is on: every stub is set again for every case.
	;(verifyOfferV4 as jest.Mock).mockResolvedValue(true)
	;(verifyAcceptV4 as jest.Mock).mockResolvedValue(true)
	;(createOfferV4 as jest.Mock).mockImplementation(async () => offerFrom(ME, PEER))
	;(buildVoiceV4Listen as jest.Mock).mockImplementation(async (ch: { sid: string }, pay: object, payer: string, relay: string) => ({ sessionId: ch.sid, pay, payer, relay }))
	;(encryptForPeerTemporary as jest.Mock).mockImplementation(async (_ch: unknown, text: string) => text)
	;(retainOutgoingV4 as jest.Mock).mockResolvedValue(true)
	;(sendVoiceV4Offer as jest.Mock).mockResolvedValue(true)
	;(sendMessage as jest.Mock).mockResolvedValue(true)
	;(startWorkerVoiceListen as jest.Mock).mockResolvedValue(true)
	;(stopWorkerVoiceListen as jest.Mock).mockResolvedValue(undefined)
	;(forgetWorkerVoiceCall as jest.Mock).mockReturnValue(undefined)
	;(browserVoiceEphemeralV4.forget as jest.Mock).mockResolvedValue(undefined)
	;(getOwnMailboxRouteArmor as jest.Mock).mockReturnValue('OWN-ROUTE')
})

const opts = (extra: object = {}) => ({ privateKey: KEY, localCallId: 'ab'.repeat(16), peerEoa: PEER, peerPgp: 'PEER-PGP', peerRoute: 'PEER-ROUTE', allNodes: [], ...extra })

describe('caller: the accept relay keys are checked (F7 on failure)', () => {
	test('a failing check ends the call as connection_lost and sends the nine-key plaintext voice_end_v1 valid for 15 minutes', async () => {
		;(relayArmorIsInfrastructureNode as jest.Mock).mockResolvedValue(false)
		const onRelayCheckFailed = jest.fn()
		const ctrl = createVoiceCallController(opts({ onRelayCheckFailed }) as never)
		const out = await ctrl.startOutgoing()
		expect(out).not.toBeNull()
		const sent0 = (sendMessage as jest.Mock).mock.calls.length
		expect(await ctrl.applyAccept(fakeAccept(offerFrom(ME, PEER)) as never)).toBeNull()
		expect(onRelayCheckFailed).toHaveBeenCalledTimes(1)
		expect(onRelayCheckFailed).toHaveBeenCalledWith({ eoa: ME, callId: 'ab'.repeat(16), sessionId: 'cd'.repeat(16), generation: CV_SID })
		const calls = (sendMessage as jest.Mock).mock.calls.slice(sent0)
		expect(calls).toHaveLength(1)
		const [pgp, text, , , sendOpts] = calls[0]
		expect(pgp).toBe('PEER-PGP')
		expect(sendOpts).toEqual({ beamioNoPush: true, pageDirect: true, recipientRouteArmored: 'PEER-ROUTE' })
		const frame = JSON.parse(text)
		expect(Object.keys(frame).sort()).toEqual(['callId', 'createdAt', 'expiresAt', 'from', 'proto', 'sessionId', 'timestamp', 'to', 'type'])
		expect(frame).toMatchObject({ type: 'voice_end_v1', proto: 4, from: ME, to: PEER.toLowerCase() })
		expect(frame.expiresAt - frame.createdAt).toBe(15 * 60_000)
		// No attach: the only listen request is the caller pre-listen.
		expect(startWorkerVoiceListen).toHaveBeenCalledTimes(1)
	})

	test('a passing check attaches the accept and sends no end', async () => {
		;(relayArmorIsInfrastructureNode as jest.Mock).mockResolvedValue(true)
		const onRelayCheckFailed = jest.fn()
		const ctrl = createVoiceCallController(opts({ onRelayCheckFailed }) as never)
		await ctrl.startOutgoing()
		const sent0 = (sendMessage as jest.Mock).mock.calls.length
		expect(await ctrl.applyAccept(fakeAccept(offerFrom(ME, PEER)) as never)).not.toBeNull()
		expect(onRelayCheckFailed).not.toHaveBeenCalled()
		expect((sendMessage as jest.Mock).mock.calls.length).toBe(sent0)
		expect(startWorkerVoiceListen).toHaveBeenCalledTimes(2)
	})

	test('both ev and eV keys are checked (one bad key fails)', async () => {
		;(relayArmorIsInfrastructureNode as jest.Mock).mockImplementation(async (armor: string) => armor !== RELAYS[3])
		const ctrl = createVoiceCallController(opts({ onRelayCheckFailed: jest.fn() }) as never)
		await ctrl.startOutgoing()
		expect(await ctrl.applyAccept(fakeAccept(offerFrom(ME, PEER)) as never)).toBeNull()
	})

	test('accept relay matching own mailbox armor fails check and triggers F7 even if infra table accepts it', async () => {
		;(relayArmorIsInfrastructureNode as jest.Mock).mockResolvedValue(true)
		;(getOwnMailboxRouteArmor as jest.Mock).mockReturnValue(RELAYS[2])
		const ownOffer = { ...offerFrom(ME, PEER), callId: 'c1'.repeat(16), sessionId: 'd1'.repeat(16) }
		;(createOfferV4 as jest.Mock).mockResolvedValueOnce(ownOffer)
		const onRelayCheckFailed = jest.fn()
		const ctrl = createVoiceCallController(opts({ onRelayCheckFailed }) as never)
		await ctrl.startOutgoing()
		const sent0 = (sendMessage as jest.Mock).mock.calls.length
		expect(await ctrl.applyAccept(fakeAccept(ownOffer) as never)).toBeNull()
		expect(onRelayCheckFailed).toHaveBeenCalledTimes(1)
		const calls = (sendMessage as jest.Mock).mock.calls.slice(sent0)
		expect(calls).toHaveLength(1)
		expect(JSON.parse(String(calls[0][1]))).toMatchObject({ type: 'voice_end_v1', proto: 4, callId: ownOffer.callId })
	})

	test('accept relay matching peer mailbox armor fails check and triggers F7 even if infra table accepts it', async () => {
		;(relayArmorIsInfrastructureNode as jest.Mock).mockResolvedValue(true)
		const peerOffer = { ...offerFrom(ME, PEER), callId: 'c2'.repeat(16), sessionId: 'd2'.repeat(16) }
		;(createOfferV4 as jest.Mock).mockResolvedValueOnce(peerOffer)
		const onRelayCheckFailed = jest.fn()
		const ctrl = createVoiceCallController(opts({ peerRoute: RELAYS[3], onRelayCheckFailed }) as never)
		await ctrl.startOutgoing()
		const sent0 = (sendMessage as jest.Mock).mock.calls.length
		expect(await ctrl.applyAccept(fakeAccept(peerOffer) as never)).toBeNull()
		expect(onRelayCheckFailed).toHaveBeenCalledTimes(1)
		const calls = (sendMessage as jest.Mock).mock.calls.slice(sent0)
		expect(calls).toHaveLength(1)
		expect(JSON.parse(String(calls[0][1]))).toMatchObject({ type: 'voice_end_v1', proto: 4, callId: peerOffer.callId })
	})
})

describe('callee: the offer relay keys are checked before ringing (A1-1)', () => {
	test('a failing check answers declined once per callId, with no push, and does not ring', async () => {
		;(relayArmorIsInfrastructureNode as jest.Mock).mockResolvedValue(false)
		const offer = offerFrom(PEER, ME)
		const options = opts() as never
		const decide = () => declineWhenRelayCheckFails(offer as never, reason => declineIncomingVoiceOffer(options, offer as never, reason))
		expect(await decide()).toBe(true)
		expect(await decide()).toBe(true)
		expect(sendMessage).toHaveBeenCalledTimes(1)
		const [, text, , , sendOpts] = (sendMessage as jest.Mock).mock.calls[0]
		expect(sendOpts).toMatchObject({ beamioNoPush: true })
		expect(JSON.parse(text)).toMatchObject({ type: 'voice_call_reject_v1', reason: 'declined', callId: offer.callId, to: PEER })
	})

	test('a failing check deduplicates declined by callId even if a second delivery uses a new sessionId', async () => {
		;(relayArmorIsInfrastructureNode as jest.Mock).mockResolvedValue(false)
		const callId = 'de'.repeat(16)
		const first = { ...offerFrom(PEER, ME), callId, sessionId: 'aa'.repeat(16) }
		const second = { ...offerFrom(PEER, ME), callId, sessionId: 'bb'.repeat(16) }
		const options = opts() as never
		expect(await declineWhenRelayCheckFails(first as never, reason => declineIncomingVoiceOffer(options, first as never, reason))).toBe(true)
		expect(await declineWhenRelayCheckFails(second as never, reason => declineIncomingVoiceOffer(options, second as never, reason))).toBe(true)
		expect(sendMessage).toHaveBeenCalledTimes(1)
	})

	test('malformed PGP / non-PGP string relayArmor fails the real infra check; only missing/non-string is closed-set', async () => {
		const actualInfra = jest.requireActual('./infraNodeTable') as typeof import('./infraNodeTable')
		const actualSchema = jest.requireActual('./voiceV4Schema') as typeof import('./voiceV4Schema')
		const actualCheck = jest.requireActual('./voiceV4RelayCheck') as typeof import('./voiceV4RelayCheck')
		// Real schema needs canonical b64 key/wk + a 65-byte auth.sig (shared CHANNEL stubs are for mocks only).
		const schemaChannel = {
			...CHANNEL,
			key: Buffer.alloc(32, 1).toString('base64'),
			wk: Buffer.alloc(32, 2).toString('base64'),
			auth: { from: ME, validUntil: Date.now() + 60_000, sig: '0x' + 'ab'.repeat(65) },
		}
		const badPgpArmor = '-----BEGIN PGP PUBLIC KEY BLOCK-----\ngarbage-not-openpgp\n-----END PGP PUBLIC KEY BLOCK-----'
		const offerWithGarbage = { ...offerFrom(PEER, ME), callId: 'ef'.repeat(16), cv: { ...CHANNEL, sid: CV_SID, temp: '0x' + '33'.repeat(20), relayArmor: badPgpArmor } }
		// Passes schema (string present) and is rejected by real infraNodeTable → declined.
		expect(await declineWhenRelayCheckFails(offerWithGarbage as never, async () => true, actualInfra.relayArmorIsInfrastructureNode)).toBe(true)
		// Missing relayArmor is closed-set (schema false; classify closed_set; no declined).
		const missingArmorOffer = {
			...offerFrom(PEER, ME),
			callId: 'aa'.repeat(16),
			cv: { ...schemaChannel, sid: CV_SID, temp: '0x' + '33'.repeat(20) },
			cV: { ...schemaChannel, sid: 'ff'.repeat(16), temp: '0x' + '44'.repeat(20), relayArmor: RELAYS[1] },
		}
		expect(actualSchema.offerV4SchemaOk(missingArmorOffer)).toBe(false)
		const declineSilent = jest.fn(async () => true)
		expect(await declineWhenRelayCheckFails(missingArmorOffer as never, declineSilent, async () => true)).toBe(false)
		expect(declineSilent).not.toHaveBeenCalled()
		// Non-PGP string passes schema (typeof string) and is infra_fail → declined.
		const notPgpOffer = {
			...offerFrom(PEER, ME),
			callId: 'bb'.repeat(16),
			codec: 'opus',
			sig: '0x' + 'cd'.repeat(65),
			cv: { ...schemaChannel, sid: CV_SID, temp: '0x' + '33'.repeat(20), relayArmor: 'not-pgp' },
			cV: { ...schemaChannel, sid: 'ff'.repeat(16), temp: '0x' + '44'.repeat(20), relayArmor: 'not-pgp' },
		}
		expect(actualSchema.offerV4SchemaOk(notPgpOffer)).toBe(true)
		expect(await actualCheck.classifyOfferRelays(notPgpOffer as never, actualInfra.relayArmorIsInfrastructureNode)).toBe('infra_fail')
		expect(await declineWhenRelayCheckFails(notPgpOffer as never, async () => true, actualInfra.relayArmorIsInfrastructureNode)).toBe(true)
	})

	test('a passing check lets the offer ring: no reply is sent', async () => {
		;(relayArmorIsInfrastructureNode as jest.Mock).mockResolvedValue(true)
		const offer = offerFrom(PEER, ME)
		const decline = jest.fn()
		expect(await declineWhenRelayCheckFails(offer as never, decline)).toBe(false)
		expect(decline).not.toHaveBeenCalled()
		expect(sendMessage).not.toHaveBeenCalled()
	})
})
