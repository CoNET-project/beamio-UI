/**
 * @jest-environment node
 *
 * D556 item 5 (B6 §6 P13): on F1 reconnect (voice_listen after > 15 min offer expiry), re-sign a fresh pay locally with
 * notAfter extended (<= 48 h). Also covers session_conflict returning from relay on F1 re-listen -> retried with F1
 * voice_unlisten + exponential backoff, never misclassified as a pay problem.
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
jest.mock('./infraNodeTable', () => ({ relayArmorIsInfrastructureNode: async () => true }))
jest.mock('./voiceV4Inbox', () => ({
	retainOutgoingV4: jest.fn(async () => true),
	retainIncomingV4: jest.fn(async () => true),
	forgetOutgoingV4: jest.fn(),
}))
jest.mock('./chatWorkerBridge', () => ({
	startWorkerVoiceListen: jest.fn(async () => true),
	stopWorkerVoiceListen: jest.fn(async () => {}),
	forgetWorkerVoiceCall: jest.fn(),
}))
jest.mock('./nativeVoiceV4Bridge', () => ({ nativeVoiceV4Bridge: { cancelCaller: () => {} } }))
jest.mock('./nativeVoiceV4Handoff', () => ({
	createNativeVoiceV4Offer: jest.fn(),
	nativeV4HostRuntimeReady: () => false,
}))
jest.mock('./nativeIdentityPublic', () => ({ shellPublicEoaOrEmpty: () => '' }))
jest.mock('./chat', () => ({
	sendMessage: jest.fn(async () => true),
	sendVoiceV4Offer: jest.fn(async () => ({ ok: true, pushed: true })),
	getOwnMailboxRouteArmor: () => 'OWN-ROUTE',
}))
jest.mock('../../vendor/conet-chat-sdk/dist/nodes.js', () => {
	const actual = jest.requireActual('../../vendor/conet-chat-sdk/dist/nodes.js')
	const { TEST_RELAY_LABELS, TEST_RELAY_ARMORS } = require('./__fixtures__/voiceRelayKeys')
	const mockRelays = [0, 1].map(i => ({
		domain: TEST_RELAY_LABELS[i],
		armoredPublicKey: TEST_RELAY_ARMORS[i],
		ip_addr: `10.0.0.${i + 1}`,
	}))
	return {
		...actual,
		conetNodeUrl: (domain: string) => `https://${domain.toLowerCase()}.invalid/post`,
		pickVoiceV4Nodes: () => mockRelays,
	}
})
jest.mock('../../vendor/conet-chat-sdk/dist/envelope.js', () => ({
	...jest.requireActual('../../vendor/conet-chat-sdk/dist/envelope.js'),
	encryptOpaqueVoiceCommand: async (cmd: unknown) => JSON.stringify(cmd),
	wrapArmorToEntryRoute: async (inner: string) => inner,
}))

import { webcrypto } from 'crypto'
import { ReadableStream } from 'stream/web'
import { TextEncoder as NodeTextEncoder, TextDecoder as NodeTextDecoder } from 'util'
import { Wallet, verifyMessage } from 'ethers'

if (!(globalThis as { crypto?: unknown }).crypto) (globalThis as { crypto?: unknown }).crypto = webcrypto
if (typeof globalThis.TextEncoder === 'undefined') Object.assign(globalThis, { TextEncoder: NodeTextEncoder, TextDecoder: NodeTextDecoder })
if (typeof globalThis.ReadableStream === 'undefined') Object.assign(globalThis, { ReadableStream })

import { createVoiceCallController } from './voiceCallController'
import { createAcceptV4 } from './voiceV4Flow'
import { createBrowserVoiceEphemeralV4 } from './voiceEphemeralV4'
import { retainIncomingV4, retainOutgoingV4 } from './voiceV4Inbox'
import { startWorkerVoiceListen, stopWorkerVoiceListen } from './chatWorkerBridge'
import { sendMessage, sendVoiceV4Offer } from './chat'
import { TEST_RELAY_ARMORS as RELAYS, TEST_RELAY_LABELS as LABELS } from './__fixtures__/voiceRelayKeys'

const { voicePayText, voiceListenText } = require('../../vendor/conet-chat-sdk/dist/voice-v3.js') as typeof import('../../vendor/conet-chat-sdk/src/voice-v3')
const { VoiceV4Session } = require('../../vendor/conet-chat-sdk/dist/worker/voice-v4-session.js') as typeof import('../../vendor/conet-chat-sdk/src/worker/voice-v4-session')

const CALLER_KEY = '0x' + '11'.repeat(32)
const CALLEE_KEY = '0x' + '22'.repeat(32)
const CALLER = new Wallet(CALLER_KEY)
const CALLEE = new Wallet(CALLEE_KEY)
const ALL_NODES = LABELS.map((domain, i) => ({
	domain,
	armoredPublicKey: RELAYS[i],
	ip_addr: `10.0.0.${i + 10}`,
}))

beforeEach(() => {
	;(retainOutgoingV4 as jest.Mock).mockResolvedValue(true)
	;(retainIncomingV4 as jest.Mock).mockResolvedValue(true)
	;(startWorkerVoiceListen as jest.Mock).mockResolvedValue(true)
	;(stopWorkerVoiceListen as jest.Mock).mockResolvedValue(undefined)
	;(sendVoiceV4Offer as jest.Mock).mockResolvedValue({ ok: true, pushed: true })
	;(sendMessage as jest.Mock).mockResolvedValue(true)
})

afterEach(() => {
	jest.restoreAllMocks()
	jest.useRealTimers()
})

describe('P13 long-call reconnect (> 20 minutes into call)', () => {
	test('caller F1 reconnect after 21 min (> 15 min offer.expiresAt) re-signs pay with extended notAfter <= 48h and succeeds', async () => {
		const t0 = 1_800_000_000_000
		const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(t0)

		const callerCtrl = createVoiceCallController({
			privateKey: CALLER_KEY,
			localCallId: 'ab'.repeat(16),
			peerEoa: CALLEE.address,
			peerPgp: 'PEER-PGP',
			peerRoute: 'PEER-ROUTE',
			allNodes: ALL_NODES as never,
		})
		const out = await callerCtrl.startOutgoing()
		expect(out).not.toBeNull()
		const preListenCfg = (startWorkerVoiceListen as jest.Mock).mock.calls[0][1]
		const initVoiceListen = preListenCfg.own.voice.listens[LABELS[0]]
		expect(initVoiceListen.pay.notAfter).toBe(Math.floor(out!.signal.expiresAt / 1000))

		const calleeStore = createBrowserVoiceEphemeralV4()
		const accept = await createAcceptV4(
			{ address: CALLEE.address, signMessage: (m: string) => CALLEE.signMessage(m) },
			out!.signal as never,
			calleeStore,
			{ ev: RELAYS[2], eV: RELAYS[3] },
			t0 + 1_000,
		)
		const attached = await callerCtrl.applyAccept(accept as never)
		expect(attached).not.toBeNull()

		// Advance clock 21 minutes past call start (offer.expiresAt = t0 + 15 min has expired by 6 minutes).
		const t21m = t0 + 21 * 60_000
		const t21mSec = Math.floor(t21m / 1000)
		nowSpy.mockReturnValue(t21m)

		const callsBeforeReconnect = (startWorkerVoiceListen as jest.Mock).mock.calls.length
		const reconnected = await callerCtrl.reconnect()
		expect(reconnected).toBe(true)

		expect((startWorkerVoiceListen as jest.Mock).mock.calls.length).toBe(callsBeforeReconnect + 1)
		const reconnectCfg = (startWorkerVoiceListen as jest.Mock).mock.calls[callsBeforeReconnect][1]
		for (const which of ['voice', 'video'] as const) {
			const relay = which === 'voice' ? LABELS[0] : LABELS[1]
			const listen = reconnectCfg.own[which].listens[relay]
			expect(listen.pay.payer).toBe(CALLER.address.toLowerCase())
			expect(listen.pay.notAfter).toBeGreaterThan(t21mSec)
			expect(listen.pay.notAfter).toBeLessThanOrEqual(t21mSec + 48 * 3600)
			expect(listen.pay.notAfter).toBeGreaterThan(initVoiceListen.pay.notAfter)
			expect(verifyMessage(voicePayText(listen.pay.temp, listen.pay.notAfter, 0, 0), listen.pay.sig).toLowerCase())
				.toBe(CALLER.address.toLowerCase())
			expect(listen.timestamp).toBe(t21mSec)
			expect(verifyMessage(voiceListenText(listen.sessionId, listen.wk, relay, listen.timestamp), listen.tempSig).toLowerCase())
				.toBe(reconnectCfg.own[which].temp)
		}
		await callerCtrl.end(false)
	})

	test('callee F1 reconnect after 21 min re-signs callee ev/eV pay with extended notAfter <= 48h and succeeds', async () => {
		const t0 = 1_800_000_000_000
		const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(t0)

		const callerStore = createBrowserVoiceEphemeralV4()
		const { createOfferV4 } = require('./voiceV4Flow') as typeof import('./voiceV4Flow')
		const offer = await createOfferV4(
			{ address: CALLER.address, signMessage: (m: string) => CALLER.signMessage(m) },
			CALLEE.address,
			callerStore,
			{ cv: RELAYS[0], cV: RELAYS[1] },
			t0,
		)
		const calleeCtrl = createVoiceCallController({
			privateKey: CALLEE_KEY,
			localCallId: offer.callId,
			peerEoa: CALLER.address,
			peerPgp: 'CALLER-PGP',
			peerRoute: 'CALLER-ROUTE',
			allNodes: ALL_NODES as never,
		})
		const accepted = await calleeCtrl.acceptIncoming(offer as never)
		expect(accepted).not.toBeNull()

		const t21m = t0 + 21 * 60_000
		const t21mSec = Math.floor(t21m / 1000)
		nowSpy.mockReturnValue(t21m)

		const callsBefore = (startWorkerVoiceListen as jest.Mock).mock.calls.length
		expect(await calleeCtrl.reconnect()).toBe(true)
		const reconnectCfg = (startWorkerVoiceListen as jest.Mock).mock.calls[callsBefore][1]
		for (const which of ['voice', 'video'] as const) {
			const relay = which === 'voice' ? LABELS[0] : LABELS[1]
			const listen = reconnectCfg.own[which].listens[relay]
			expect(listen.pay.payer).toBe(CALLEE.address.toLowerCase())
			expect(listen.pay.notAfter).toBeGreaterThan(t21mSec)
			expect(listen.pay.notAfter).toBeLessThanOrEqual(t21mSec + 48 * 3600)
			expect(verifyMessage(voicePayText(listen.pay.temp, listen.pay.notAfter, 0, 0), listen.pay.sig).toLowerCase())
				.toBe(CALLEE.address.toLowerCase())
		}
		await calleeCtrl.end(false)
	})
})

describe('P13 + F1 session_conflict backoff retry on 20+ minute VoiceV4Session.reconnect', () => {
	let savedFetch: typeof globalThis.fetch
	beforeEach(() => { savedFetch = globalThis.fetch })
	afterEach(() => { globalThis.fetch = savedFetch })

	test('on session_conflict at 21 min, VoiceV4Session sends voice_unlisten then backs off (F1) without misclassifying as pay failure', async () => {
		const realNow = Date.now()
		const t0 = realNow - 21 * 60_000
		const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(t0)

		const callerCtrl = createVoiceCallController({
			privateKey: CALLER_KEY,
			localCallId: 'ab'.repeat(16),
			peerEoa: CALLEE.address,
			peerPgp: 'PEER-PGP',
			peerRoute: 'PEER-ROUTE',
			allNodes: ALL_NODES as never,
		})
		const out = await callerCtrl.startOutgoing()
		const preCfg = (startWorkerVoiceListen as jest.Mock).mock.calls[0][1]
		const accept = await createAcceptV4(
			{ address: CALLEE.address, signMessage: (m: string) => CALLEE.signMessage(m) },
			out!.signal as never,
			createBrowserVoiceEphemeralV4(),
			{ ev: RELAYS[2], eV: RELAYS[3] },
			t0 + 1_000,
		)
		await callerCtrl.applyAccept(accept as never)
		const fullCfg = (startWorkerVoiceListen as jest.Mock).mock.calls[1][1]

		const commandsSent: Array<{ command: string; payNotAfter?: number }> = []
		const emitTerminal = jest.fn()
		const session = new VoiceV4Session(
			fullCfg,
			[...ALL_NODES, { domain: 'ENTRY-1', armoredPublicKey: RELAYS[2], ip_addr: '10.0.0.50' }],
			CALLER.address,
			async (txt: string) => CALLER.signMessage(txt),
			() => {},
			emitTerminal,
		) as any
		// Simulate an active call whose voice SSE dropped after 21 minutes while relay initially held old session.
		session.active = true
		session.listening = true
		session.remotePending = false
		session.own.voice.ready = false
		session.own.voice.listenedRelay = { domain: LABELS[0], armoredPublicKey: RELAYS[0], ip_addr: '10.0.0.10' }
		session.own.video.ready = true
		session.routeSnapshot = Object.freeze({
			entries: [
				{ domain: LABELS[0], armoredPublicKey: RELAYS[0], ip_addr: '10.0.0.10' },
				{ domain: 'ENTRY-1', armoredPublicKey: RELAYS[2], ip_addr: '10.0.0.50' },
			],
			blockNumber: 1, blockHash: '0x' + 'aa'.repeat(32), revoked: new AbortController().signal,
		})
		session.readyProbe = jest.fn(async () => true)

		const t21m = realNow
		nowSpy.mockRestore()
		let capturedReconnectCfg: any
		;(startWorkerVoiceListen as jest.Mock).mockImplementationOnce(async (_sid: string, cfg: any) => {
			capturedReconnectCfg = cfg
			return true
		})
		expect(await callerCtrl.reconnect()).toBe(true)

		let listenAttempt = 0
		globalThis.fetch = jest.fn(async (_url: unknown, init?: { body?: string; signal?: AbortSignal }) => {
			const outer = JSON.parse(String(init?.body ?? '{}'))
			const cmd = JSON.parse(String(outer.data ?? outer.message ?? '{}'))
			commandsSent.push({ command: cmd.command, payNotAfter: cmd.pay?.notAfter })
			if (cmd.command === 'voice_unlisten') {
				return { ok: true, redirected: false, text: async () => JSON.stringify({ ok: true, sessionId: cmd.sessionId }) } as Response
			}
			listenAttempt += 1
			if (listenAttempt === 1) {
				// First voice_listen meets session_conflict while old SSE is still being torn down.
				return {
					ok: true,
					redirected: false,
					body: new ReadableStream({
						start(controller) {
							controller.enqueue(new TextEncoder().encode(JSON.stringify({ ok: false, error: 'session_conflict' })))
							controller.close()
						},
					}),
				} as unknown as Response
			}
			// Second attempt (after F1 unlisten + 1s backoff) gets voice_ready SSE!
			return {
				ok: true,
				redirected: false,
				body: new ReadableStream({
					start(controller) {
						controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ type: 'voice_ready', ok: true, listen: 3, v: 2, sessionId: cmd.sessionId })}\n\n`))
						init?.signal?.addEventListener('abort', () => { try { controller.close() } catch {} }, { once: true })
					},
				}),
			} as unknown as Response
		})

		// Step real timers through 1 s F1 backoff cleanly.
		const elapsedBefore = Date.now() - t21m
		expect(elapsedBefore).toBeLessThan(10_000)
		const ok = await session.reconnect(capturedReconnectCfg)
		expect(ok).toBe(true)
		expect(listenAttempt).toBe(2)
		expect(commandsSent).toEqual([
			{ command: 'voice_unlisten', payNotAfter: undefined },
			{ command: 'voice_listen', payNotAfter: capturedReconnectCfg.own.voice.listens[LABELS[0]].pay.notAfter },
			{ command: 'voice_unlisten', payNotAfter: undefined },
			{ command: 'voice_listen', payNotAfter: capturedReconnectCfg.own.voice.listens[LABELS[0]].pay.notAfter },
		])
		expect(emitTerminal).not.toHaveBeenCalled()
		void fullCfg
		await session.stop(false)
		await callerCtrl.end(false)
	})
})
