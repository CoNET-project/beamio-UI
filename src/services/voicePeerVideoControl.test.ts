import {
	applyPeerVideoControl,
	acceptPeerFrame,
	buildPeerVideoControlV1,
	newPeerVideoGate,
	peerControlTime,
} from './voicePeerVideoGate'
import { pageControl } from '../../vendor/conet-chat-sdk/dist/worker/voice-v4-session.js'

// The worker module imports openpgp at top level; openpgp's CJS build cannot load under jest here.
// pageControl does not use it, so a stub is enough.
jest.mock('openpgp', () => ({ readKey: jest.fn() }))
// envelope.ts runs TextEncoder at load time, which jsdom does not provide; the wire helpers are not used here.
jest.mock('../../vendor/conet-chat-sdk/dist/envelope.js', () => ({
	buildPostBody: () => ({}),
	encryptOpaqueVoiceCommand: async () => '',
	encryptVoiceChunkLiteral: async () => '',
	wrapArmorToEntryRoute: () => '',
}))

const CALL = 'a'.repeat(32)
const SESSION = 'b'.repeat(32)
const FROM = '0x' + 'AB'.repeat(20)

describe('peer video control: send body (page side)', () => {
	test('disable carries from, at and timestamp (same reading), and no v', () => {
		const body = buildPeerVideoControlV1({ kind: 'disable', callId: CALL, sessionId: SESSION, from: FROM, now: 1234567 })
		expect(body).toEqual({
			type: 'voice_video_disable_v1',
			callId: CALL,
			sessionId: SESSION,
			from: FROM.toLowerCase(),
			at: 1234567,
			timestamp: 1234567,
		})
		expect(body.at).toBe(body.timestamp)
		expect('v' in body).toBe(false)
	})

	test('enable carries from, at, timestamp, video and v; v is 3 for BV01 and 2 otherwise', () => {
		const on3 = buildPeerVideoControlV1({ kind: 'enable', callId: CALL, sessionId: SESSION, from: FROM, video: 3, now: 99 })
		expect(on3).toMatchObject({ type: 'voice_video_enable_v1', from: FROM.toLowerCase(), at: 99, timestamp: 99, video: 3, v: 3 })
		const on2 = buildPeerVideoControlV1({ kind: 'enable', callId: CALL, sessionId: SESSION, from: FROM, video: 2, now: 99 })
		expect(on2).toMatchObject({ v: 2, video: 2 })
		// Any other value falls back to the BJP2 version, which is the only one the contract allows besides 3.
		const odd = buildPeerVideoControlV1({ kind: 'enable', callId: CALL, sessionId: SESSION, from: FROM, video: 7, now: 99 })
		expect(odd.v).toBe(2)
	})
})

describe('peer video control: receive time (page side)', () => {
	test('at alone, timestamp alone, and both: each one applies', () => {
		expect(peerControlTime({ at: 5000 })).toBe(5000)
		expect(peerControlTime({ timestamp: 5000 })).toBe(5000)
		expect(peerControlTime({ at: 5000, timestamp: 4000 })).toBe(5000)
	})

	test('neither field, or a non-integer, gives null (dropped)', () => {
		expect(peerControlTime({})).toBeNull()
		expect(peerControlTime({ at: 'x', timestamp: undefined })).toBeNull()
		expect(peerControlTime({ at: 1.5 })).toBeNull()
		expect(peerControlTime({ at: Number.NaN })).toBeNull()
		expect(peerControlTime({ timestamp: 0 })).toBeNull()
	})

	test('a non-integer at falls back to a valid timestamp', () => {
		expect(peerControlTime({ at: 'x', timestamp: 4000 })).toBe(4000)
	})
})

describe('peer video control: order (page side)', () => {
	test('on, off, on: the late repeated "off" (same at) does not close the picture', () => {
		const g = newPeerVideoGate()
		// Off at t=2000, then the peer turns the camera on at t=3000.
		expect(applyPeerVideoControl(g, 'disable', peerControlTime({ at: 2000, timestamp: 2000 }))).toBe(true)
		expect(applyPeerVideoControl(g, 'enable', peerControlTime({ at: 3000, timestamp: 3000 }))).toBe(true)
		expect(g.off).toBe(false)
		// The App repeats its "off" at 1500 and 4000 ms; each repeat keeps the original at=2000.
		expect(applyPeerVideoControl(g, 'disable', peerControlTime({ at: 2000 }))).toBe(false)
		expect(applyPeerVideoControl(g, 'disable', peerControlTime({ timestamp: 2000 }))).toBe(false)
		expect(g.off).toBe(false)
		expect(acceptPeerFrame(g, 3100)).toBe(true)
	})
})

describe('worker pageControl (SDK, worker side)', () => {
	const base = { callId: CALL, sessionId: SESSION, from: FROM }

	test('enable and disable pass with at only, with timestamp only, and with both', () => {
		expect(pageControl({ type: 'voice_video_enable_v1', ...base, at: 1000, v: 3 }, CALL)).toBe(true)
		expect(pageControl({ type: 'voice_video_disable_v1', ...base, at: 1000 }, CALL)).toBe(true)
		expect(pageControl({ type: 'voice_video_enable_v1', callId: CALL, sessionId: SESSION, timestamp: 1000 }, CALL)).toBe(true)
		expect(pageControl({ type: 'voice_video_disable_v1', callId: CALL, sessionId: SESSION, timestamp: 1000, at: 1000 }, CALL)).toBe(true)
	})

	test('enable and disable without a usable time are refused', () => {
		expect(pageControl({ type: 'voice_video_enable_v1', callId: CALL, sessionId: SESSION }, CALL)).toBe(false)
		expect(pageControl({ type: 'voice_video_disable_v1', callId: CALL, sessionId: SESSION, at: 1.5 }, CALL)).toBe(false)
	})

	test('other types keep their rules: PLI needs at, caps accepts timestamp or at', () => {
		expect(pageControl({ type: 'voice_video_pli_v1', callId: CALL, sessionId: SESSION, timestamp: 1000 }, CALL)).toBe(false)
		expect(pageControl({ type: 'voice_video_pli_v1', callId: CALL, sessionId: SESSION, at: 1000 }, CALL)).toBe(true)
		expect(pageControl({ type: 'voice_media_caps_v1', callId: CALL, sessionId: SESSION, timestamp: 1000 }, CALL)).toBe(true)
		expect(pageControl({ type: 'voice_media_caps_v1', callId: CALL, sessionId: SESSION, at: 1000 }, CALL)).toBe(true)
	})

	test('callId and type checks are not relaxed', () => {
		expect(pageControl({ type: 'voice_video_enable_v1', callId: 'c'.repeat(32), sessionId: SESSION, at: 1000 }, CALL)).toBe(false)
		expect(pageControl({ type: 'voice_video_unknown_v1', callId: CALL, sessionId: SESSION, at: 1000 }, CALL)).toBe(false)
	})
})
