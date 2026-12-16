// The worker client uses import.meta.url, which this Jest config cannot parse.
jest.mock('@/workers/beamioTag/client', () => ({ BeamioTagWorkerClient: class {} }))

import { webcrypto } from 'crypto'
import * as voiceSession from '@/utils/voiceCallSession'
import { startVoiceCapture, VOICE_OPUS_FRAME_SAMPLES, VOICE_OPUS_SAMPLE_RATE } from './voiceCallMedia'

jest.mock('@/utils/minimizedVoiceCallWindow', () => ({ publishMinimizedVoiceCallWindow: () => {} }))

if (!(globalThis as { crypto?: unknown }).crypto) {
	Object.defineProperty(globalThis, 'crypto', { value: webcrypto })
}

const flushMicrotasks = async () => {
	for (let i = 0; i < 20; i++) await Promise.resolve()
}

/**
 * r4 BOPU uplink on the browser capture path. Feeds the worklet a 48 kHz context and checks which route
 * receives the PCM: the BPCM frames (onFrame) or the 60 ms Opus frames (onPcm). Frame boundary: a route
 * that starts runs from an empty buffer.
 */
describe('browser capture: BOPU route (r4)', () => {
	afterEach(() => {
		jest.restoreAllMocks()
	})

	const harness = async (sampleRate: number, isOn: () => boolean) => {
		let workletOnMessage: ((event: { data: unknown }) => void) | null = null
		const fakeContext = {
			sampleRate,
			state: 'running',
			resume: jest.fn(async () => {}),
			createMediaStreamSource: jest.fn(() => ({ connect: jest.fn(), disconnect: jest.fn() })),
			audioWorklet: { addModule: jest.fn(async () => {}) },
			createMediaStreamDestination: jest.fn(() => ({ disconnect: jest.fn() })),
			close: jest.fn(async () => {}),
		}
		;(globalThis as { AudioContext?: unknown }).AudioContext = jest.fn(() => fakeContext)
		;(globalThis as { AudioWorkletNode?: unknown }).AudioWorkletNode = jest.fn(() => ({
			port: {
				set onmessage(fn: ((event: { data: unknown }) => void) | null) { workletOnMessage = fn },
				get onmessage() { return workletOnMessage },
				close: jest.fn(),
			},
			connect: jest.fn(),
			disconnect: jest.fn(),
		}))
		URL.createObjectURL = jest.fn(() => 'blob:worklet')
		URL.revokeObjectURL = jest.fn()
		jest.spyOn(voiceSession, 'encryptVoiceFrame').mockResolvedValue('enc-frame')
		const onFrame = jest.fn()
		const onPcm = jest.fn()
		const fakeStream = { getAudioTracks: () => [{ getSettings: () => ({}) }], getTracks: () => [{ stop: jest.fn() }] } as unknown as MediaStream
		const stop = await (startVoiceCapture as (...args: any[]) => Promise<() => void>)(
			fakeStream,
			new Uint8Array(32),
			onFrame,
			undefined,
			undefined,
			() => false,
			() => true,
			undefined,
			{ isOn, onPcm },
		)
		const feed = async (samples: number) => {
			workletOnMessage!({ data: new Float32Array(samples).fill(0.1) })
			await flushMicrotasks()
		}
		return { onFrame, onPcm, feed, stop }
	}

	it('48 kHz context with the route on: 2880-sample Opus frames, no BPCM frames', async () => {
		let on = true
		const h = await harness(VOICE_OPUS_SAMPLE_RATE, () => on)
		await h.feed(960 * 6) // 5760 samples = two 60 ms frames
		expect(h.onPcm).toHaveBeenCalledTimes(2)
		for (const [pcm] of h.onPcm.mock.calls) {
			expect(pcm).toBeInstanceOf(Int16Array)
			expect((pcm as Int16Array).length).toBe(VOICE_OPUS_FRAME_SAMPLES)
		}
		expect(h.onFrame).toHaveBeenCalledTimes(0)
		h.stop()
		on = false
	})

	it('route on mid-stream starts on a frame boundary: the first Opus frame needs 2880 new samples', async () => {
		let on = false
		const h = await harness(VOICE_OPUS_SAMPLE_RATE, () => on)
		await h.feed(960 * 2) // route off: BPCM path only
		expect(h.onPcm).toHaveBeenCalledTimes(0)
		on = true
		await h.feed(960 * 2) // 1920 new samples: not yet one 60 ms frame
		expect(h.onPcm).toHaveBeenCalledTimes(0)
		await h.feed(960) // 2880: first Opus frame exactly
		expect(h.onPcm).toHaveBeenCalledTimes(1)
		h.stop()
	})

	it('context not at 48 kHz: the Opus route is not used even when negotiated', async () => {
		const h = await harness(44_100, () => true)
		await h.feed(4410)
		expect(h.onPcm).toHaveBeenCalledTimes(0)
		expect(h.onFrame.mock.calls.length).toBeGreaterThan(0)
		h.stop()
	})

	it('route off: the BPCM path is unchanged and no Opus frames are cut', async () => {
		const h = await harness(VOICE_OPUS_SAMPLE_RATE, () => false)
		await h.feed(960 * 6)
		expect(h.onPcm).toHaveBeenCalledTimes(0)
		expect(h.onFrame.mock.calls.length).toBeGreaterThan(0)
		h.stop()
	})
})
