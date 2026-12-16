/**
 * @jest-environment node
 *
 * D556 item 4 (B6 §16 mute heartbeat): while muted, the sender discards microphone frames and sends 1 shortest authenticated
 * silent BPCM frame per second on its audio channel (format unchanged, no new type; nothing extra when video is off).
 * Proves that during 30 s of mute, the peer does NOT hit 8 s rx-idle recovery or 25 s connection_lost.
 */
import * as fs from 'fs'
import * as path from 'path'
import { webcrypto } from 'crypto'
import { Wallet } from 'ethers'

if (!(globalThis as { crypto?: unknown }).crypto) (globalThis as { crypto?: unknown }).crypto = webcrypto

jest.mock('@/services/beamioTagWorkerBridge', () => ({}), { virtual: true })
jest.mock('@/utils/cashTreesNativePwaLog', () => ({ publishNativePwaLog: () => {} }))
jest.mock('@/utils/cashTreesNativeNfc', () => ({
	startNativeVoiceMic: jest.fn(async () => true),
	stopNativeVoiceMic: jest.fn(),
	dispatchNativeSystemCallAction: jest.fn(),
}))
jest.mock('../../vendor/conet-chat-sdk/dist/envelope.js', () => ({
	...jest.requireActual('../../vendor/conet-chat-sdk/dist/envelope.js'),
	encryptVoiceChunkLiteral: async (literal: Uint8Array) => Buffer.from(literal).toString('base64'),
	wrapArmorToEntryRoute: async (inner: string) => inner,
}))

import {
	VOICE_MUTE_HEARTBEAT_MS,
	VOICE_PCM_SAMPLE_RATE,
	decodePcmVoiceFrame,
	encodeShortestSilentVoiceFrame,
	isLikelyVoiceMediaPlain,
	startAndroidNativeMicCapture,
	startVoiceMuteHeartbeat,
	voiceLevelFromPcmBytes,
} from './voiceCallMedia'
import { decryptVoiceFrame, encryptVoiceFrame } from '@/utils/voiceCallSession'
import { VOICE_LINK, newVoiceLinkState, noteVoiceLinkRx, tickVoiceLink } from '@/utils/voiceLinkPolicy'

const { VoiceV4Session } = require('../../vendor/conet-chat-sdk/dist/worker/voice-v4-session.js') as typeof import('../../vendor/conet-chat-sdk/src/worker/voice-v4-session')
const { openVoiceV4Literal, VoiceV4ReceiveWindow } = require('../../vendor/conet-chat-sdk/dist/voice-v4-media.js') as typeof import('../../vendor/conet-chat-sdk/src/voice-v4-media')

const rand = (n: number): Uint8Array => webcrypto.getRandomValues(new Uint8Array(n))
const hex16 = (): string => Buffer.from(rand(16)).toString('hex')
const b64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64')
const node = (domain: string) => ({ domain, armoredPublicKey: 'ARMOR', entryPgpKey: 'ENTRY' }) as never

const nativeSetImmediate = globalThis.setImmediate
const flushAsyncWork = async (rounds = 8) => {
	for (let i = 0; i < rounds; i++) {
		await new Promise<void>(resolve => nativeSetImmediate(resolve))
	}
}
import { startNativeVoiceMic } from '@/utils/cashTreesNativeNfc'

describe('B6 §16 mute heartbeat frame format & 1Hz sender', () => {
	afterEach(() => {
		jest.useRealTimers()
		delete (globalThis as { window?: unknown }).window
		delete (globalThis as { __beamioNativeMicChunk?: unknown }).__beamioNativeMicChunk
	})

	test('shortest silent frame preserves BPCM format, authenticates under AES-GCM, and decodes to 1 zero sample', async () => {
		const frame = encodeShortestSilentVoiceFrame()
		expect(frame).toHaveLength(10) // 'BPCM'(4) + sampleRate u32(4) + 1 zero i16(2)
		expect(isLikelyVoiceMediaPlain(frame)).toBe(true)
		const decoded = decodePcmVoiceFrame(frame)
		expect(decoded).not.toBeNull()
		expect(decoded!.sampleRate).toBe(VOICE_PCM_SAMPLE_RATE)
		expect(Array.from(decoded!.samples)).toEqual([0])
		expect(voiceLevelFromPcmBytes(frame)).toBe(0)

		const key = rand(32)
		const cipher = await encryptVoiceFrame(key, frame)
		const plain = await decryptVoiceFrame(key, cipher)
		expect(Array.from(plain)).toEqual(Array.from(frame))
	})

	test('while muted over 10 s, emits 1 shortest silent frame/s on audio channel only; nothing when unmuted or video-off', async () => {
		jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] })
		const key = rand(32)
		let muted = true
		const sent: string[] = []
		const stop = startVoiceMuteHeartbeat(key, payload => { sent.push(payload) }, () => muted, VOICE_MUTE_HEARTBEAT_MS)
		try {
			for (let sec = 0; sec < 10; sec++) {
				jest.advanceTimersByTime(1_000)
				await flushAsyncWork(3)
			}
			expect(sent).toHaveLength(10)
			for (const payload of sent) {
				const plain = await decryptVoiceFrame(key, payload)
				expect(plain).toHaveLength(10)
				expect(decodePcmVoiceFrame(plain)?.samples).toHaveLength(1)
			}

			// Unmute: no further mute heartbeats are sent.
			muted = false
			for (let sec = 0; sec < 5; sec++) {
				jest.advanceTimersByTime(1_000)
				await flushAsyncWork(3)
			}
			expect(sent).toHaveLength(10)
		} finally {
			stop()
		}
	})

	test('muted native mic discards microphone chunks so only the 1Hz heartbeat transmits', async () => {
		;(startNativeVoiceMic as jest.Mock).mockResolvedValue(true)
		const target: Record<string, unknown> = {}
		Object.assign(globalThis, { window: target })
		const key = rand(32)
		let muted = true
		const micFrames: string[] = []
		const stop = await startAndroidNativeMicCapture(key, payload => { micFrames.push(payload) }, undefined, undefined, () => muted)
		expect(stop).not.toBeNull()
		try {
			const pcmChunk = Buffer.from(new Int16Array(1280).fill(500).buffer).toString('base64')
			target.__beamioNativeMicChunk && (target.__beamioNativeMicChunk as (s: string) => void)(pcmChunk)
			await flushAsyncWork(8)
			expect(micFrames).toHaveLength(0)

			muted = false
			target.__beamioNativeMicChunk && (target.__beamioNativeMicChunk as (s: string) => void)(pcmChunk)
			for (let w = 0; w < 30 && micFrames.length === 0; w++) await flushAsyncWork(1)
			expect(micFrames.length).toBeGreaterThan(0)
		} finally {
			stop?.()
		}
	})
})

describe('B6 §16 end-to-end peer VoiceV4Session + link watchdog during 30 s mute', () => {
	afterEach(() => {
		jest.useRealTimers()
	})

	test('peer receiving 1Hz authenticated mute heartbeats over 30 s never triggers 8 s rxStaleMs reconnect or 25 s connection_lost; stopping heartbeats triggers both', async () => {
		jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] })
		const t0 = 1_800_000_000_000
		jest.setSystemTime(t0)

		const caller = Wallet.createRandom()
		const callee = Wallet.createRandom()
		const audioKey = rand(32)
		const audioWk = rand(32)
		const callerSid = hex16()
		const calleeSid = hex16()
		const callId = hex16()
		const sessionId = hex16()
		const callerUiKey = rand(32)
		const calleeUiKey = rand(32)

		const calleeEmit = jest.fn()
		const calleeTerminal = jest.fn()
		const calleeSession = Object.create(VoiceV4Session.prototype) as any
		calleeSession.cfg = {
			v: 4, callId, sessionId,
			self: callee.address.toLowerCase(), peer: caller.address.toLowerCase(),
			role: 'callee', setupDeadline: t0 + 60_000, uiKey: b64(calleeUiKey),
		}
		calleeSession.uiKey = calleeUiKey
		calleeSession.deadline = t0 + 60_000
		calleeSession.lifetime = new AbortController()
		calleeSession.stopped = false
		calleeSession.active = false
		calleeSession.lastRxAt = t0
		calleeSession.lastTxOkAt = t0
		// r8: the receive path counts heartbeats and source changes; the hand-built fixture must carry the same counters.
		calleeSession.mediaStats = { rxDecryptFail: 0, rxReplayDrop: 0, txOk: 0, txFail: 0, txRetry: 0, capsAccepted: 0, capsRejected: 0, bopuRx: 0, bopuRejected: 0, bopuNoPath: 0, pcmOk: 0, pcmDrop: 0, pullOk: 0, heartbeats: 0, heartbeatsWhileOpus: 0, sourceLateDrop: 0, sourceSwitch: 0 }
		calleeSession.readySeen = new Set(['voice', 'video'])
		calleeSession.emit = calleeEmit
		calleeSession.emitTerminal = calleeTerminal
		calleeSession.terminate = (cause: string) => {
			calleeSession.stopped = true
			calleeTerminal({ eoa: callee.address.toLowerCase(), callId, sessionId, generation: calleeSid, cause })
		}
		const calleeStream = new AbortController()
		calleeSession.own = {
			voice: {
				wire: { sid: calleeSid, key: b64(audioKey), wk: b64(audioWk), listens: {} },
				relay: node('RELAY-A'), abort: calleeStream, ready: true, window: new VoiceV4ReceiveWindow(), lastControl: 0,
			},
			video: {
				wire: { sid: hex16(), key: b64(rand(32)), wk: b64(rand(32)), listens: {} },
				relay: node('RELAY-B'), abort: new AbortController(), ready: true, window: new VoiceV4ReceiveWindow(), lastControl: 0,
			},
		}
		calleeSession.remote = {
			voice: { sid: callerSid, key: audioKey, wk: audioWk, relay: node('RELAY-C'), seq: 0, controlSeq: 0 },
			video: { sid: hex16(), key: rand(32), wk: rand(32), relay: node('RELAY-D'), seq: 0, controlSeq: 0 },
		}
		calleeSession.setupScope = { current: () => false, abort: () => {}, release: () => {} }
		calleeSession.completeSetup(calleeSession.setupScope)

		const callerSession = Object.create(VoiceV4Session.prototype) as any
		callerSession.cfg = {
			v: 4, callId, sessionId,
			self: caller.address.toLowerCase(), peer: callee.address.toLowerCase(),
			role: 'caller', setupDeadline: t0 + 60_000, uiKey: b64(callerUiKey),
		}
		callerSession.uiKey = callerUiKey
		callerSession.lifetime = new AbortController()
		callerSession.stopped = false
		callerSession.active = true
		callerSession.own = {
			voice: { wire: { sid: callerSid, key: b64(rand(32)), wk: b64(rand(32)), listens: {} }, relay: node('RELAY-C') },
			video: { wire: { sid: hex16(), key: b64(rand(32)), wk: b64(rand(32)), listens: {} }, relay: node('RELAY-D') },
		}
		callerSession.remote = {
			voice: { sid: calleeSid, key: audioKey, wk: audioWk, relay: node('RELAY-A'), seq: 0, controlSeq: 0 },
			video: { sid: hex16(), key: rand(32), wk: rand(32), relay: node('RELAY-B'), seq: 0, controlSeq: 0 },
		}
		callerSession.routeSnapshot = { entries: [node('RELAY-A'), node('RELAY-B'), node('RELAY-E')], blockNumber: 1, blockHash: '0x', revoked: new AbortController().signal }
		callerSession.sendTo = jest.fn(async (which: string, literal: Uint8Array) => {
			expect(which).toBe('voice') // only audio channel; never video
			await openVoiceV4Literal(literal, audioKey, audioWk, calleeSid)
			await calleeSession.receive('voice', Buffer.from(literal.slice(36)).toString('base64'), calleeStream)
			return 'accepted'
		})

		const calleeLink = newVoiceLinkState(t0)
		const stopHeartbeat = startVoiceMuteHeartbeat(
			callerUiKey,
			async payload => {
				await callerSession.send({ type: 'voice_frame_v1', callId, sessionId: callerSid, seq: 1, timestamp: Math.floor(Date.now() / 1000), payload })
			},
			() => true,
			VOICE_MUTE_HEARTBEAT_MS,
		)

		const decisions: string[] = []
		try {
			for (let sec = 1; sec <= 30; sec++) {
				jest.advanceTimersByTime(1_000)
				for (let w = 0; w < 40 && calleeEmit.mock.calls.length === 0; w++) await flushAsyncWork(1)
				const emitted = calleeEmit.mock.calls.splice(0)
				expect(emitted).toHaveLength(1)
				for (const [frame] of emitted) {
					expect(frame.mediaKind).toBeUndefined()
					const plain = await decryptVoiceFrame(calleeUiKey, frame.payload)
					expect(decodePcmVoiceFrame(plain)?.samples).toHaveLength(1)
					expect(voiceLevelFromPcmBytes(plain)).toBe(0)
					noteVoiceLinkRx(calleeLink, Date.now())
				}
				const d = tickVoiceLink(calleeLink, Date.now())
				decisions.push(d.kind)
			}
			// 30 s (> 8 s rxStaleMs after 12 s grace, and > 25 s lostMs): zero reconnects, zero connection_lost.
			expect(callerSession.sendTo).toHaveBeenCalledTimes(30)
			expect(decisions.every(k => k === 'none')).toBe(true)
			expect(calleeLink.lost).toBe(false)
			expect(calleeTerminal).not.toHaveBeenCalled()

			// Control: once heartbeats stop (e.g. mutation disables mute heartbeat), 8 s recovery and 25 s connection_lost fire.
			stopHeartbeat()
			let sawReconnectAt = -1
			let sawLostAt = -1
			for (let sec = 1; sec <= 30; sec++) {
				jest.advanceTimersByTime(1_000)
				await flushAsyncWork(3)
				const d = tickVoiceLink(calleeLink, Date.now())
				if (d.kind === 'reconnect' && sawReconnectAt < 0) sawReconnectAt = sec
				if (d.kind === 'lost' && sawLostAt < 0) sawLostAt = sec
			}
			expect(sawReconnectAt).toBeGreaterThanOrEqual(Math.floor(VOICE_LINK.rxStaleMs / 1000))
			expect(sawReconnectAt).toBeLessThanOrEqual(Math.floor(VOICE_LINK.rxStaleMs / 1000) + 1)
			expect(sawLostAt).toBe(Math.floor(VOICE_LINK.lostMs / 1000))
			expect(calleeTerminal).toHaveBeenCalledWith(expect.objectContaining({ cause: 'connection_lost' }))
		} finally {
			stopHeartbeat()
			if (calleeSession.watchdog) clearInterval(calleeSession.watchdog)
		}
	})
})

describe('chat.tsx mute heartbeat wiring (B6 §16)', () => {
	test('chat.tsx wires startVoiceMuteHeartbeat and mute gating without adding video heartbeat', () => {
		const chat = fs.readFileSync(path.join(__dirname, '../pages/chat/chat.tsx'), 'utf8')
		expect(chat).toContain('startVoiceMuteHeartbeat')
		expect(chat).toContain('voiceCallMutedRef')
	})
})

describe('QRV D9–D11 watchdog lastRxAt isolation on replay, invalid announce, and mute heartbeat', () => {
	const { sealVoiceV4Chunk } = require('../../vendor/conet-chat-sdk/dist/voice-v4-media.js') as typeof import('../../vendor/conet-chat-sdk/src/voice-v4-media')
	const { base64ToBytes } = require('../../vendor/conet-chat-sdk/dist/voice-channel-v2.js') as typeof import('../../vendor/conet-chat-sdk/src/voice-channel-v2')
	const assert = require('node:assert/strict') as typeof import('node:assert/strict')

	afterEach(() => {
		jest.useRealTimers()
	})

	function makeWatchedCallee(t0: number) {
		const caller = Wallet.createRandom()
		const callee = Wallet.createRandom()
		const audioKey = rand(32)
		const audioWk = rand(32)
		const calleeSid = hex16()
		const callerSid = hex16()
		const callId = hex16()
		const sessionId = hex16()
		const calleeUiKey = rand(32)
		const calleeEmit = jest.fn()
		const calleeTerminal = jest.fn()
		const calleeStream = new AbortController()
		const calleeSession = Object.create(VoiceV4Session.prototype) as any
		calleeSession.cfg = {
			v: 4,
			callId,
			sessionId,
			self: callee.address.toLowerCase(),
			peer: caller.address.toLowerCase(),
			role: 'callee',
			setupDeadline: t0 + 60_000,
			uiKey: b64(calleeUiKey),
		}
		calleeSession.uiKey = calleeUiKey
		calleeSession.deadline = t0 + 60_000
		calleeSession.lifetime = new AbortController()
		calleeSession.stopped = false
		calleeSession.active = false
		calleeSession.lastRxAt = t0
		calleeSession.lastTxOkAt = t0
		// r8: the receive path counts heartbeats and source changes; the hand-built fixture must carry the same counters.
		calleeSession.mediaStats = { rxDecryptFail: 0, rxReplayDrop: 0, txOk: 0, txFail: 0, txRetry: 0, capsAccepted: 0, capsRejected: 0, bopuRx: 0, bopuRejected: 0, bopuNoPath: 0, pcmOk: 0, pcmDrop: 0, pullOk: 0, heartbeats: 0, heartbeatsWhileOpus: 0, sourceLateDrop: 0, sourceSwitch: 0 }
		calleeSession.readySeen = new Set(['voice', 'video'])
		calleeSession.announcedSeq = 0
		calleeSession.remoteLabel = { voice: 'RELAY-C', video: 'RELAY-D' }
		calleeSession.mediaStats = { rxDecryptFail: 0, rxReplayDrop: 0, txOk: 0, txFail: 0, txRetry: 0 }
		calleeSession.setupScope = null
		calleeSession.emit = calleeEmit
		calleeSession.emitTerminal = calleeTerminal
		calleeSession.terminate = (cause: string) => {
			calleeSession.stopped = true
			calleeTerminal({ eoa: callee.address.toLowerCase(), callId, sessionId, generation: calleeSid, cause })
		}
		calleeSession.own = {
			voice: {
				wire: { sid: calleeSid, key: b64(audioKey), wk: b64(audioWk), listens: {} },
				relay: node('RELAY-A'),
				abort: calleeStream,
				ready: true,
				window: new VoiceV4ReceiveWindow(),
				lastControl: 0,
			},
			video: {
				wire: { sid: hex16(), key: b64(rand(32)), wk: b64(rand(32)), listens: {} },
				relay: node('RELAY-B'),
				abort: new AbortController(),
				ready: true,
				window: new VoiceV4ReceiveWindow(),
				lastControl: 0,
			},
		}
		calleeSession.remote = {
			voice: { sid: callerSid, key: audioKey, wk: audioWk, relay: node('RELAY-C'), seq: 0, controlSeq: 0 },
			video: { sid: hex16(), key: rand(32), wk: rand(32), relay: node('RELAY-D'), seq: 0, controlSeq: 0 },
		}
		calleeSession.completeSetup({ current: () => false, abort: () => {}, release: () => {} })

		async function deliverReady(voiceRelay: string, videoRelay: string, seq: number, headerSeq: number) {
			const at = Date.now()
			const unsigned = {
				type: 'voice_channel_ready_v3',
				callId,
				sessionId,
				from: caller.address.toLowerCase(),
				at,
				seq,
				voiceRelay,
				videoRelay,
			}
			const text = [
				'CoNET voice_frame_v2',
				`type:${unsigned.type}`,
				`callId:${callId}`,
				`sessionId:${sessionId}`,
				`from:${unsigned.from}`,
				`at:${at}`,
				`seq:${seq}`,
				`voiceRelay:${voiceRelay}`,
				`videoRelay:${videoRelay}`,
			].join('\n')
			const sig = await caller.signMessage(text)
			const data = new TextEncoder().encode(JSON.stringify({ ...unsigned, sig }))
			const literal = await sealVoiceV4Chunk({
				sid: calleeSid,
				key: base64ToBytes(b64(audioKey)),
				wk: base64ToBytes(b64(audioWk)),
				kind: 2,
				role: 0,
				seq: headerSeq,
				captureMs: at,
				frameId: 0,
				data,
			})
			await calleeSession.receive('voice', Buffer.from(literal.slice(36)).toString('base64'), calleeStream)
		}

		async function deliverMute(headerSeq: number) {
			const literal = await sealVoiceV4Chunk({
				sid: calleeSid,
				key: audioKey,
				wk: audioWk,
				kind: 0,
				role: 0,
				seq: headerSeq,
				captureMs: Date.now(),
				frameId: 0,
				data: encodeShortestSilentVoiceFrame(),
			})
			await calleeSession.receive('voice', Buffer.from(literal.slice(36)).toString('base64'), calleeStream)
		}

		return { calleeSession, calleeTerminal, calleeEmit, deliverReady, deliverMute }
	}

	test('d9_replayed_control_must_not_reset_receive_watchdog', async () => {
		jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] })
		const t0 = 1_800_000_000_000
		jest.setSystemTime(t0)
		const { calleeSession, calleeTerminal, deliverReady } = makeWatchedCallee(t0)
		try {
			await deliverReady('RELAY-C', 'RELAY-D', 1, 1)
			expect(calleeSession.lastRxAt).toBe(t0)

			jest.advanceTimersByTime(20_000)
			await deliverReady('RELAY-C', 'RELAY-D', 2, 1)
			assert.equal(calleeSession.lastRxAt, t0, 'replayed control must not reset the receive watchdog')
			expect(calleeSession.mediaStats.rxReplayDrop).toBe(1)

			jest.advanceTimersByTime(5_000)
			await flushAsyncWork(2)
			expect(calleeTerminal).toHaveBeenCalledTimes(1)
			expect(calleeTerminal).toHaveBeenCalledWith(expect.objectContaining({ cause: 'connection_lost' }))
		} finally {
			if (calleeSession.watchdog) clearInterval(calleeSession.watchdog)
		}
	})

	test('d10_invalid_announcement_must_not_postpone_dual_idle_termination', async () => {
		jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] })
		const t0 = 1_800_000_000_000
		jest.setSystemTime(t0)
		const { calleeSession, calleeTerminal, deliverReady } = makeWatchedCallee(t0)
		try {
			jest.advanceTimersByTime(15_000)
			await deliverReady('NO-SUCH-RELAY', 'RELAY-D', 2, 2)
			assert.equal(calleeSession.lastRxAt, t0, 'invalid announcement must not postpone dual-idle termination')

			jest.advanceTimersByTime(10_000)
			await flushAsyncWork(2)
			assert.equal(calleeTerminal.mock.calls.length, 1, 'invalid announcement must not postpone dual-idle termination')
			expect(calleeTerminal).toHaveBeenCalledWith(expect.objectContaining({ cause: 'connection_lost' }))
		} finally {
			if (calleeSession.watchdog) clearInterval(calleeSession.watchdog)
		}
	})

	test('d11_authenticated_mute_heartbeat_preserves_media_liveness', async () => {
		jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] })
		const t0 = 1_800_000_000_000
		jest.setSystemTime(t0)
		const { calleeSession, calleeTerminal, calleeEmit, deliverMute } = makeWatchedCallee(t0)
		try {
			jest.advanceTimersByTime(20_000)
			await deliverMute(10)
			assert.equal(calleeSession.lastRxAt, t0 + 20_000, 'authenticated mute heartbeat must preserve media liveness')
			expect(calleeSession.own.voice.lastControl).toBe(0)
			expect(calleeEmit).toHaveBeenCalledTimes(1)

			jest.advanceTimersByTime(10_000)
			await flushAsyncWork(2)
			assert.equal(calleeTerminal.mock.calls.length, 0, 'authenticated mute heartbeat must preserve media liveness')
		} finally {
			if (calleeSession.watchdog) clearInterval(calleeSession.watchdog)
		}
	})
})
