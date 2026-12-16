// The worker client uses import.meta.url, which this Jest config cannot parse.
jest.mock('@/workers/beamioTag/client', () => ({ BeamioTagWorkerClient: class {} }))

import { webcrypto } from 'crypto'
import * as voiceSession from '@/utils/voiceCallSession'
import {
	encodePcmVoiceFrame,
	scheduleCapsBurstOnActive,
	startVoiceCapture,
	startVoiceMuteHeartbeat,
	VOICE_PCM_SAMPLE_RATE,
	VoicePlaybackBuffer,
} from './voiceCallMedia'
import {
	acceptBrowserVoiceActive,
	beginBrowserVoiceCall,
	bindBrowserVoiceCall,
	finishBrowserVoiceCall,
	isBrowserVoiceCallActive,
	subscribeBrowserVoiceCall,
} from './browserVoiceCallLifecycle'

jest.mock('@/utils/minimizedVoiceCallWindow', () => ({ publishMinimizedVoiceCallWindow: () => {} }))

if (!(globalThis as { crypto?: unknown }).crypto) {
	Object.defineProperty(globalThis, 'crypto', { value: webcrypto })
}

const flushMicrotasks = async () => {
	for (let i = 0; i < 20; i++) await Promise.resolve()
}

describe('active send gating (capture, mute heartbeat, media caps)', () => {
	afterEach(() => {
		jest.useRealTimers()
		jest.restoreAllMocks()
	})

	it('drops capture chunks before active with gate stage recorded and sends after active', async () => {
		let workletOnMessage: ((event: { data: unknown }) => void) | null = null
		const fakeContext = {
			sampleRate: VOICE_PCM_SAMPLE_RATE,
			state: 'running',
			resume: jest.fn(async () => {}),
			createMediaStreamSource: jest.fn(() => ({ connect: jest.fn(), disconnect: jest.fn() })),
			audioWorklet: { addModule: jest.fn(async () => {}) },
			createMediaStreamDestination: jest.fn(() => ({ disconnect: jest.fn() })),
			close: jest.fn(async () => {}),
		}
		const origAudioContext = (globalThis as { AudioContext?: unknown }).AudioContext
		const origAudioWorkletNode = (globalThis as { AudioWorkletNode?: unknown }).AudioWorkletNode
		const origCreateObjectURL = URL.createObjectURL
		const origRevokeObjectURL = URL.revokeObjectURL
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

		const encryptSpy = jest.spyOn(voiceSession, 'encryptVoiceFrame').mockResolvedValue('enc-frame')
		const onFrame = jest.fn()
		const drops: string[] = []
		let active = false
		const fakeStream = { getAudioTracks: () => [{ getSettings: () => ({}) }], getTracks: () => [{ stop: jest.fn() }] } as unknown as MediaStream

		try {
			const stop = await (startVoiceCapture as (...args: any[]) => Promise<() => void>)(
				fakeStream,
				new Uint8Array(32),
				onFrame,
				undefined,
				undefined,
				() => false,
				() => active,
				(stage: string) => drops.push(stage),
			)
			const pcmChunk = new Float32Array(1280).fill(0.1)
			workletOnMessage!({ data: pcmChunk })
			await flushMicrotasks()
			expect(onFrame).toHaveBeenCalledTimes(0)
			expect(encryptSpy).toHaveBeenCalledTimes(0)
			expect(drops).toContain('capture_inactive')

			active = true
			workletOnMessage!({ data: pcmChunk })
			await flushMicrotasks()
			expect(onFrame).toHaveBeenCalledTimes(1)
			stop()
		} finally {
			;(globalThis as { AudioContext?: unknown }).AudioContext = origAudioContext
			;(globalThis as { AudioWorkletNode?: unknown }).AudioWorkletNode = origAudioWorkletNode
			URL.createObjectURL = origCreateObjectURL
			URL.revokeObjectURL = origRevokeObjectURL
		}
	})

	it('gates mute heartbeat before active and drops post-encrypt if token expires mid-flight', async () => {
		jest.useFakeTimers()
		let resolveEncrypt!: (v: string) => void
		const encryptSpy = jest.spyOn(voiceSession, 'encryptVoiceFrame')
			.mockImplementationOnce(() => new Promise<string>(r => { resolveEncrypt = r }))
			.mockResolvedValue('enc-hb')
		const onFrame = jest.fn()
		const drops: string[] = []
		let active = false
		const stop = (startVoiceMuteHeartbeat as (...args: any[]) => () => void)(
			new Uint8Array(32),
			onFrame,
			() => true,
			1000,
			() => active,
			(stage: string) => drops.push(stage),
		)

		jest.advanceTimersByTime(1000)
		await flushMicrotasks()
		expect(encryptSpy).not.toHaveBeenCalled()
		expect(onFrame).not.toHaveBeenCalled()
		expect(drops).toContain('heartbeat_inactive')

		// Active during encrypt, then cancelled before encrypt resolves
		active = true
		jest.advanceTimersByTime(1000)
		await flushMicrotasks()
		expect(encryptSpy).toHaveBeenCalledTimes(1)
		active = false
		resolveEncrypt('late-hb')
		await flushMicrotasks()
		expect(onFrame).not.toHaveBeenCalled()
		expect(drops).toContain('heartbeat_encrypt_inactive')

		active = true
		jest.advanceTimersByTime(1000)
		await flushMicrotasks()
		expect(onFrame).toHaveBeenCalledTimes(1)
		stop()
	})

	it('starts [0, 500, 1500, 4000, 8000] caps burst only when real active arrives and cancels on expired token', () => {
		jest.useFakeTimers()
		const eoa = '0x' + 'a'.repeat(40)
		const callId = 'c'.repeat(32)
		const sessionId = 's'.repeat(32)
		const gen = 'g'.repeat(32)
		const lease = beginBrowserVoiceCall(eoa, { stop: jest.fn(), close: jest.fn() })!
		bindBrowserVoiceCall(lease, { eoa, callId, sessionId, generation: gen })
		let token = 1
		let live = true
		const sentAt: number[] = []
		const cancel = scheduleCapsBurstOnActive({
			burstMs: [0, 500, 1500, 4000, 8000],
			isTokenValid: () => token === 1 && live,
			isActive: () => isBrowserVoiceCallActive(callId, sessionId),
			subscribe: subscribeBrowserVoiceCall,
			onBurst: (delay) => sentAt.push(delay),
		})
		try {
			jest.advanceTimersByTime(5000)
			expect(sentAt).toEqual([])
			acceptBrowserVoiceActive({ eoa, callId, sessionId, generation: gen })
			expect(sentAt).toEqual([0])
			jest.advanceTimersByTime(500)
			expect(sentAt).toEqual([0, 500])
			jest.advanceTimersByTime(1000)
			expect(sentAt).toEqual([0, 500, 1500])
			// Duplicate active must not re-fire
			acceptBrowserVoiceActive({ eoa, callId, sessionId, generation: gen })
			expect(sentAt).toEqual([0, 500, 1500])
			// Expiring token blocks 4000 and 8000
			token = 2
			jest.advanceTimersByTime(10000)
			expect(sentAt).toEqual([0, 500, 1500])
		} finally {
			cancel()
			finishBrowserVoiceCall(lease, { cause: 'local_hangup', notifyPeer: false })
		}
	})
})

describe('single decrypt plaintext playback & element lifecycle', () => {
	const makeValidBpcm = () => {
		const pcm = new Int16Array([100, -200, 300, -400])
		return encodePcmVoiceFrame(pcm, VOICE_PCM_SAMPLE_RATE)
	}

	const installAudioStubs = () => {
		const scheduled: Float32Array[] = []
		const createdContexts: Array<{ close: jest.Mock; resume: jest.Mock }> = []
		const fakeCtx = () => {
			const ctx = {
				sampleRate: VOICE_PCM_SAMPLE_RATE,
				state: 'running',
				currentTime: 0,
				destination: {},
				resume: jest.fn(async () => {}),
				close: jest.fn(async () => {}),
				createAnalyser: jest.fn(() => ({ fftSize: 256, connect: jest.fn() })),
				createGain: jest.fn(() => ({ gain: { value: 1 }, connect: jest.fn() })),
				createBuffer: jest.fn((_ch: number, len: number) => ({
					duration: len / VOICE_PCM_SAMPLE_RATE,
					getChannelData: () => new Float32Array(len),
				})),
				createBufferSource: jest.fn(() => ({
					buffer: null as unknown,
					connect: jest.fn(),
					start: jest.fn(function (this: { buffer: { getChannelData: () => Float32Array } }) {
						scheduled.push(this.buffer.getChannelData())
					}),
					stop: jest.fn(),
					onended: null as null | (() => void),
				})),
			}
			createdContexts.push(ctx)
			return ctx
		}
		const speakers: any[] = []
		const origCtx = (globalThis as { AudioContext?: unknown }).AudioContext
		const origAudio = (globalThis as { Audio?: unknown }).Audio
		const origCreateObj = URL.createObjectURL
		const origRevokeObj = URL.revokeObjectURL
		let urlCounter = 0
		const createdUrls: string[] = []
		const revokedUrls: string[] = []
		;(globalThis as { AudioContext?: unknown }).AudioContext = jest.fn(fakeCtx)
		;(globalThis as { Audio?: unknown }).Audio = jest.fn(() => {
			const listeners = new Map<string, Set<() => void>>()
			const el: any = {
				src: '',
				paused: true,
				ended: false,
				preload: 'auto',
				volume: 1,
				srcObject: null,
				setAttribute: jest.fn(),
				removeAttribute: jest.fn((k: string) => { if (k === 'src') el.src = '' }),
				remove: jest.fn(),
				pause: jest.fn(() => { el.paused = true }),
				playCalls: 0,
				playImpl: null as null | (() => Promise<void>),
				play: jest.fn(() => {
					el.playCalls += 1
					el.paused = false
					el.ended = false
					if (el.playImpl) return el.playImpl()
					return Promise.resolve()
				}),
				addEventListener: jest.fn((ev: string, fn: () => void) => {
					if (!listeners.has(ev)) listeners.set(ev, new Set())
					listeners.get(ev)!.add(fn)
				}),
				removeEventListener: jest.fn((ev: string, fn: () => void) => {
					listeners.get(ev)?.delete(fn)
				}),
				emit: (ev: string) => {
					if (ev === 'ended') { el.ended = true; el.paused = true }
					for (const fn of Array.from(listeners.get(ev) || [])) fn()
				},
				listenerCount: (ev: string) => listeners.get(ev)?.size || 0,
			}
			speakers.push(el)
			return el
		})
		URL.createObjectURL = jest.fn(() => {
			const u = `blob:clip-${++urlCounter}`
			createdUrls.push(u)
			return u
		})
		URL.revokeObjectURL = jest.fn((u: string) => {
			revokedUrls.push(u)
		})
		return {
			scheduled,
			speakers,
			createdUrls,
			revokedUrls,
			restore: () => {
				;(globalThis as { AudioContext?: unknown }).AudioContext = origCtx
				;(globalThis as { Audio?: unknown }).Audio = origAudio
				URL.createObjectURL = origCreateObj
				URL.revokeObjectURL = origRevokeObj
			},
		}
	}

	afterEach(() => {
		delete (window as Window & { __voicePlayFail?: unknown }).__voicePlayFail
		jest.restoreAllMocks()
	})

	it('pushPlain schedules without calling decryptVoiceFrame and rejects invalid PCM or stale generation', async () => {
		const env = installAudioStubs()
		const decryptSpy = jest.spyOn(voiceSession, 'decryptVoiceFrame')
		const pb = new VoicePlaybackBuffer() as VoicePlaybackBuffer & { pushPlain: (p: Uint8Array, gen?: number) => void; generation: number }
		try {
			const plain = makeValidBpcm()
			pb.setKey(new Uint8Array(32))
			const gen = pb.generation
			pb.pushPlain(plain, gen)
			expect(decryptSpy).not.toHaveBeenCalled()
			expect(env.scheduled).toHaveLength(1)

			// Invalid PCM throws and does not schedule
			expect(() => pb.pushPlain(new Uint8Array([1, 2, 3]), gen)).toThrow('voice_pcm_frame_invalid')
			expect(env.scheduled).toHaveLength(1)

			// Stale generation after reset is ignored and does not schedule
			pb.reset()
			pb.setKey(new Uint8Array(32))
			pb.pushPlain(plain, gen)
			expect(env.scheduled).toHaveLength(1)
		} finally {
			pb.destroy()
			env.restore()
		}
	})

	it('does not replay an ended element on resume(), starts next clip once, and records AbortError/NotAllowedError', async () => {
		const env = installAudioStubs()
		const pb = new VoicePlaybackBuffer() as VoicePlaybackBuffer & { pushPlain: (p: Uint8Array, gen?: number) => void; generation: number }
		try {
			pb.armOutput()
			const speaker = env.speakers[0]
			expect(speaker).toBeTruthy()
			// Drain unlock
			await flushMicrotasks()
			speaker.play.mockClear()

			// Enqueue enough samples to flush clips immediately regardless of adaptive lead growth (<=300ms @16k)
			const pcm = new Int16Array(4800).fill(500)
			const frame = encodePcmVoiceFrame(pcm, VOICE_PCM_SAMPLE_RATE)
			pb.setKey(new Uint8Array(32))
			pb.pushPlain(frame, pb.generation)
			await flushMicrotasks()
			expect(speaker.play).toHaveBeenCalledTimes(1)

			// Clip 1 ends; calling resume() on ended element must NOT call speaker.play()
			speaker.emit('ended')
			await flushMicrotasks()
			pb.resume()
			expect(speaker.play).toHaveBeenCalledTimes(1)

			// Clip 2 rejects with AbortError -> must be recorded on __voicePlayFail
			speaker.playImpl = () => Promise.reject(Object.assign(new Error('interrupted'), { name: 'AbortError' }))
			pb.pushPlain(frame, pb.generation)
			await flushMicrotasks()
			expect(speaker.play).toHaveBeenCalledTimes(2)
			expect((window as Window & { __voicePlayFail?: { reason?: string } }).__voicePlayFail?.reason).toBe('play_rejected')

			// Clip 3 rejects with NotAllowedError -> also recorded
			delete (window as Window & { __voicePlayFail?: unknown }).__voicePlayFail
			speaker.playImpl = () => Promise.reject(Object.assign(new Error('blocked'), { name: 'NotAllowedError' }))
			pb.pushPlain(frame, pb.generation)
			await flushMicrotasks()
			expect((window as Window & { __voicePlayFail?: { reason?: string; message?: string } }).__voicePlayFail?.message).toContain('NotAllowedError')
		} finally {
			pb.destroy()
			env.restore()
		}
	})

	it('revokes all URLs, removes listeners, and prevents late rejection from polluting new call after reset/armOutput/destroy', async () => {
		const env = installAudioStubs()
		const pb = new VoicePlaybackBuffer() as VoicePlaybackBuffer & { pushPlain: (p: Uint8Array, gen?: number) => void; generation: number }
		try {
			pb.armOutput()
			await flushMicrotasks()
			const speaker1 = env.speakers[0]
			let rejectClip1!: (e: Error) => void
			speaker1.playImpl = () => new Promise<void>((_res, rej) => { rejectClip1 = rej })
			const frame = encodePcmVoiceFrame(new Int16Array(1920).fill(100), VOICE_PCM_SAMPLE_RATE)
			pb.setKey(new Uint8Array(32))
			pb.pushPlain(frame, pb.generation)
			await flushMicrotasks()
			expect(speaker1.listenerCount('ended')).toBe(1)
			expect(speaker1.listenerCount('error')).toBe(1)

			// Re-arm for a new call before old play() settles
			pb.armOutput()
			await flushMicrotasks()
			expect(speaker1.listenerCount('ended')).toBe(0)
			expect(speaker1.listenerCount('error')).toBe(0)
			expect(new Set(env.revokedUrls)).toEqual(new Set(env.createdUrls))

			// Late rejection of old call's promise must NOT set __voicePlayFail or corrupt new call
			rejectClip1(Object.assign(new Error('late abort'), { name: 'AbortError' }))
			await flushMicrotasks()
			expect((window as Window & { __voicePlayFail?: unknown }).__voicePlayFail).toBeUndefined()
		} finally {
			pb.destroy()
			expect(new Set(env.revokedUrls)).toEqual(new Set(env.createdUrls))
			env.restore()
		}
	})
})
