/**
 * @jest-environment node
 *
 * Callee setup deadline must start from the authorized answer time, not after async prep steps.
 * Effective deadline stays min(offer.expiresAt, origin + 60_000).
 */
jest.mock('@/services/beamioTagWorkerBridge', () => ({}), { virtual: true })
jest.mock('@/utils/cashTreesNativePwaLog', () => ({ publishNativePwaLog: () => {} }))
jest.mock('@/utils/cashTreesNativeNfc', () => ({
	isCashTreesNativeWebView: () => false,
	dispatchNativeSystemCallAction: () => {},
}))
jest.mock('./callCapability', () => ({ callAllowed: jest.fn(() => true) }))
jest.mock('./callCapabilityRuntime', () => ({ getCallCapabilityState: jest.fn(() => ({})) }))
jest.mock('./voiceV4Media', () => ({ V4_RELAY_INTEROP_READY: true }))
jest.mock('./voiceEphemeralV4', () => ({
	browserVoiceEphemeralV4: { forget: jest.fn(async () => {}) },
	shellVoiceEphemeralV4: { forget: jest.fn(async () => {}) },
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
jest.mock('./voiceV4Verification', () => ({
	verifyOfferV4: jest.fn(),
	verifyAcceptV4: jest.fn(),
}))
jest.mock('./voiceV4Schema', () => ({ ...jest.requireActual('./voiceV4Schema'), offerV4SchemaOk: jest.fn(() => true) }))
jest.mock('./voiceV4Relay', () => ({ buildVoiceV4Listen: jest.fn() }))
jest.mock('./nativeVoiceV4Bridge', () => ({ nativeVoiceV4Bridge: { cancelCaller: jest.fn() } }))
jest.mock('./nativeVoiceV4Handoff', () => ({
	createNativeVoiceV4Offer: jest.fn(),
	nativeV4HostRuntimeReady: jest.fn(() => false),
}))
jest.mock('./chatWorkerBridge', () => ({
	startWorkerVoiceListen: jest.fn(),
	stopWorkerVoiceListen: jest.fn(),
	forgetWorkerVoiceCall: jest.fn(),
}))
jest.mock('./nativeIdentityPublic', () => ({ shellPublicEoaOrEmpty: jest.fn(() => '') }))
jest.mock('./chat', () => ({
	sendMessage: jest.fn(),
	sendVoiceV4Offer: jest.fn(),
	getOwnMailboxRouteArmor: jest.fn(() => 'OWN-ROUTE'),
}))
jest.mock('./voiceV4RelayKey', () => ({
	relayLabelOfArmor: jest.fn(),
}))
jest.mock('../../vendor/conet-chat-sdk/dist/nodes.js', () => ({
	conetNodeUrl: (d: string) => (d ? `https://${d}` : ''),
	pickVoiceV4Nodes: () => [
		{ domain: 'relay-0.example', armoredPublicKey: 'RELAY-ARMOR-0' },
		{ domain: 'relay-1.example', armoredPublicKey: 'RELAY-ARMOR-1' },
	],
}))

import * as fs from 'fs'
import * as path from 'path'
import { Wallet } from 'ethers'
import { webcrypto } from 'crypto'
import { createVoiceCallController } from './voiceCallController'
import { createAcceptV4, encryptForPeerTemporary } from './voiceV4Flow'
import { verifyOfferV4, verifyAcceptV4 } from './voiceV4Verification'
import { buildVoiceV4Listen } from './voiceV4Relay'
import { startWorkerVoiceListen, stopWorkerVoiceListen } from './chatWorkerBridge'
import { browserVoiceEphemeralV4 } from './voiceEphemeralV4'
import { retainIncomingV4, retainOutgoingV4 } from './voiceV4Inbox'
import { sendMessage, sendVoiceV4Offer, getOwnMailboxRouteArmor } from './chat'
import { callAllowed } from './callCapability'
import { getCallCapabilityState } from './callCapabilityRuntime'
import { offerV4SchemaOk } from './voiceV4Schema'
import { relayLabelOfArmor } from './voiceV4RelayKey'
import { nativeV4HostRuntimeReady } from './nativeVoiceV4Handoff'
import { shellPublicEoaOrEmpty } from './nativeIdentityPublic'

if (typeof globalThis.crypto === 'undefined') Object.defineProperty(globalThis, 'crypto', { value: webcrypto })

const KEY = '0x' + '11'.repeat(32)
const CALLEE = new Wallet(KEY).address.toLowerCase()
const CALLER = '0x' + '22'.repeat(20)
const BASE_CH = {
	key: 'a'.repeat(43) + '=',
	wk: 'b'.repeat(43) + '=',
	tempPgpFpr: '',
	auth: { from: CALLER, validUntil: 0, sig: '0x' },
}

function makeOffer(createdAt: number, expiresAt: number) {
	return {
		type: 'voice_call_offer_v1',
		proto: 4,
		callId: 'ab'.repeat(16),
		sessionId: 'cd'.repeat(16),
		from: CALLER,
		to: CALLEE,
		createdAt,
		expiresAt,
		timestamp: createdAt,
		sig: '0x',
		cv: { ...BASE_CH, sid: 'ee'.repeat(16), temp: '0x' + '33'.repeat(20), relayArmor: 'RELAY-ARMOR-0' },
		cV: { ...BASE_CH, sid: 'ff'.repeat(16), temp: '0x' + '44'.repeat(20), relayArmor: 'RELAY-ARMOR-1' },
	}
}

function makeAccept(offer: ReturnType<typeof makeOffer>) {
	return {
		type: 'voice_call_accept_v1',
		proto: 4,
		callId: offer.callId,
		sessionId: offer.sessionId,
		from: CALLEE,
		to: CALLER,
		createdAt: offer.createdAt + 1000,
		expiresAt: offer.expiresAt,
		sig: '0x',
		ev: { ...BASE_CH, sid: '11'.repeat(16), temp: '0x' + '55'.repeat(20), relayArmor: 'RELAY-ARMOR-0', auth: { from: CALLEE, validUntil: 0, sig: '0x' } },
		eV: { ...BASE_CH, sid: '22'.repeat(16), temp: '0x' + '66'.repeat(20), relayArmor: 'RELAY-ARMOR-1', auth: { from: CALLEE, validUntil: 0, sig: '0x' } },
	}
}

describe('callee setup deadline anchors at authorized answer intent', () => {
	let nowSpy: jest.SpyInstance<number, []> | undefined

	beforeEach(() => {
		;(callAllowed as jest.Mock).mockReturnValue(true)
		;(getCallCapabilityState as jest.Mock).mockReturnValue({})
		;(offerV4SchemaOk as jest.Mock).mockReturnValue(true)
		;(nativeV4HostRuntimeReady as jest.Mock).mockReturnValue(false)
		;(shellPublicEoaOrEmpty as jest.Mock).mockReturnValue('')
		;(getOwnMailboxRouteArmor as jest.Mock).mockReturnValue('OWN-ROUTE')
		;(relayLabelOfArmor as jest.Mock).mockResolvedValue('relay-0.example')
		;(verifyAcceptV4 as jest.Mock).mockResolvedValue(true)
		;(encryptForPeerTemporary as jest.Mock).mockImplementation(async (_ch: unknown, text: string) => text)
		;(retainIncomingV4 as jest.Mock).mockResolvedValue(true)
		;(retainOutgoingV4 as jest.Mock).mockResolvedValue(true)
		;(startWorkerVoiceListen as jest.Mock).mockResolvedValue(true)
		;(stopWorkerVoiceListen as jest.Mock).mockResolvedValue(undefined)
		;(sendMessage as jest.Mock).mockResolvedValue(true)
		;(sendVoiceV4Offer as jest.Mock).mockResolvedValue(true)
		;(browserVoiceEphemeralV4.forget as jest.Mock).mockResolvedValue(undefined)
		;(buildVoiceV4Listen as jest.Mock).mockImplementation(async (ch: { sid: string }, pay: object, payer: string, relay: string) => ({
			sessionId: ch.sid,
			pay,
			payer,
			relay,
		}))
	})

	afterEach(() => {
		nowSpy?.mockRestore()
		nowSpy = undefined
	})

	test('async delay between authorized answer and acceptIncoming does not push setupDeadline later', async () => {
		const t0 = 1_700_000_000_000
		const authorizedAtMs = t0 + 1_500
		let now = t0 + 14_000 // e.g. 12.5s spent on mic prewarm / peer material / route align
		nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => now)

		const offer = makeOffer(t0, t0 + 900_000)
		const accept = makeAccept(offer)
		;(verifyOfferV4 as jest.Mock).mockImplementation(async () => {
			now += 3_000 // +3s during offer verify
			return true
		})
		;(createAcceptV4 as jest.Mock).mockImplementation(async () => {
			now += 4_000 // +4s during accept generation
			return accept
		})

		const ctrl = createVoiceCallController({
			privateKey: KEY,
			localCallId: CALLEE,
			peerEoa: CALLER,
			peerPgp: 'PEER-PGP',
			peerRoute: 'PEER-ROUTE',
			allNodes: [{ domain: 'relay-0.example', armoredPublicKey: 'RELAY-ARMOR-0' }, { domain: 'relay-1.example', armoredPublicKey: 'RELAY-ARMOR-1' }] as never,
			calleeAuthorizedAtMs: authorizedAtMs,
		})

		const res = await ctrl.acceptIncoming(offer as never)
		expect(res).not.toBeNull()
		const cfg = (startWorkerVoiceListen as jest.Mock).mock.calls[0][1]
		expect(cfg.setupDeadline).toBe(authorizedAtMs + 60_000)
	})

	test('setupDeadline is capped by offer.expiresAt when earlier than authorizedAtMs + 60_000', async () => {
		const t0 = 1_700_000_000_000
		const authorizedAtMs = t0 + 5_000
		let now = authorizedAtMs + 1_000
		nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => now)

		const offer = makeOffer(t0, t0 + 30_000) // expiresAt = authorizedAtMs + 25_000
		const accept = makeAccept(offer)
		;(verifyOfferV4 as jest.Mock).mockResolvedValue(true)
		;(createAcceptV4 as jest.Mock).mockResolvedValue(accept)

		const ctrl = createVoiceCallController({
			privateKey: KEY,
			localCallId: CALLEE,
			peerEoa: CALLER,
			peerPgp: 'PEER-PGP',
			peerRoute: 'PEER-ROUTE',
			allNodes: [{ domain: 'relay-0.example', armoredPublicKey: 'RELAY-ARMOR-0' }, { domain: 'relay-1.example', armoredPublicKey: 'RELAY-ARMOR-1' }] as never,
			calleeAuthorizedAtMs: authorizedAtMs,
		})

		const res = await ctrl.acceptIncoming(offer as never)
		expect(res).not.toBeNull()
		const cfg = (startWorkerVoiceListen as jest.Mock).mock.calls[0][1]
		expect(cfg.setupDeadline).toBe(offer.expiresAt)
	})

	test('if 60s setup budget from authorizedAtMs expires during async steps, acceptIncoming aborts cleanly without opening listen or sending accept', async () => {
		const t0 = 1_700_000_000_000
		const authorizedAtMs = t0 + 1_000
		let now = authorizedAtMs + 59_500
		nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => now)

		const offer = makeOffer(t0, t0 + 900_000)
		const accept = makeAccept(offer)
		;(verifyOfferV4 as jest.Mock).mockResolvedValue(true)
		;(createAcceptV4 as jest.Mock).mockImplementation(async () => {
			now = authorizedAtMs + 60_500 // expired during createAcceptV4
			return accept
		})

		const ctrl = createVoiceCallController({
			privateKey: KEY,
			localCallId: CALLEE,
			peerEoa: CALLER,
			peerPgp: 'PEER-PGP',
			peerRoute: 'PEER-ROUTE',
			allNodes: [{ domain: 'relay-0.example', armoredPublicKey: 'RELAY-ARMOR-0' }, { domain: 'relay-1.example', armoredPublicKey: 'RELAY-ARMOR-1' }] as never,
			calleeAuthorizedAtMs: authorizedAtMs,
		})

		const res = await ctrl.acceptIncoming(offer as never)
		expect(createAcceptV4).toHaveBeenCalledTimes(1)
		expect(res).toBeNull()
		expect(startWorkerVoiceListen).not.toHaveBeenCalled()
		expect(sendMessage).not.toHaveBeenCalled()
	})

	test('chat.tsx captures answer authorization timestamp before async steps and passes it into controller and acceptIncoming', () => {
		const chat = fs.readFileSync(path.join(__dirname, '../pages/chat/chat.tsx'), 'utf8')
		const answer = chat.slice(chat.indexOf('const acceptVoiceCall ='), chat.indexOf('const rejectVoiceCall ='))
		const beginCallIdx = answer.indexOf('if (!beginCall())')
		const originIdx = answer.indexOf('const answerAuthorizedAtMs = Date.now()')
		const raceIdx = answer.indexOf('racePeerMaterialAccept(')
		const ctrlIdx = answer.indexOf('createVoiceCallController({')
		expect(beginCallIdx).toBeGreaterThan(0)
		expect(originIdx).toBeGreaterThan(beginCallIdx)
		expect(raceIdx).toBeGreaterThan(originIdx)
		expect(ctrlIdx).toBeGreaterThan(raceIdx)
		const ctrlBlock = answer.slice(ctrlIdx, answer.indexOf('acceptIncoming(', ctrlIdx) + 80)
		expect(ctrlBlock).toContain('calleeAuthorizedAtMs: answerAuthorizedAtMs')
	})
})
