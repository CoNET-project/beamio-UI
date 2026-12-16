import { startNativeVoiceMic, stopNativeVoiceMic } from '@/utils/cashTreesNativeNfc'
import { decryptVoiceFrame, encryptVoiceFrame } from '@/utils/voiceCallSession'
import { VoicePlayoutLead } from './voicePlayoutLead'

/** r4 BOPU uplink: 48 kHz, one 60 ms frame = 2880 samples (libopus frame, Worker encodes). */
export const VOICE_OPUS_SAMPLE_RATE = 48_000
export const VOICE_OPUS_FRAME_SAMPLES = 2880
/** Browser capture hands 60 ms PCM frames to the Worker only while the Worker negotiated BOPU. */
export type VoiceOpusSink = {
	/** True while the Worker negotiated BOPU for this call (frame-boundary switch, set by the Worker event). */
	isOn: () => boolean
	/** One 2880-sample frame at 48 kHz, owned by the callee. */
	onPcm: (pcm: Int16Array) => void
}
export const int16ToFloat32 = (pcm: Int16Array): Float32Array => {
	const out = new Float32Array(pcm.length)
	for (let i = 0; i < pcm.length; i++) out[i] = pcm[i] / 32768
	return out
}
const appendInt16 = (a: Int16Array, b: Int16Array): Int16Array => {
	if (!b.length) return a
	const out = new Int16Array(a.length + b.length)
	out.set(a, 0)
	out.set(b, a.length)
	return out
}

/** 16 kHz mono PCM. Both browsers and Android WebView can capture and play this. */
export const VOICE_PCM_SAMPLE_RATE = 16_000

/** Android WebView pulls the capture graph by writing silence to the speaker.
 *  Default echo cancellation then treats that output as the reference and
 *  erases the microphone, so the visible meter and the uplink both stay flat.
 */
export const voiceCaptureConstraints = (androidShell: boolean): MediaStreamConstraints => (
	androidShell
		? { audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } }
		: { audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }
)
const VOICE_PCM_FRAME_MS = 80
export const VOICE_MUTE_HEARTBEAT_MS = 1_000
const VOICE_PCM_MAGIC = [0x42, 0x50, 0x43, 0x4d] as const // BPCM
const VOICE_SILENT_HEARTBEAT_PCM = new Int16Array(1)
/** Soft / FaceTime JPEG uplink: `BJPG` + u16-LE w/h + u32-LE frameId + JPEG. */
export const VOICE_BJPG_MAGIC = [0x42, 0x4A, 0x50, 0x47] as const // BJPG
const VOICE_BJPG_HEADER_BYTES = 12
/**
 * Video v2: `BJP2` + u16-LE w/h + u32-LE frameId + u64-LE capture time (Unix ms)
 * + JPEG. The relay keeps only seq/timestamp/payload, so the capture time
 * rides inside the AES payload. Sent only to peers that announced video ≥ 2.
 */
export const VOICE_BJP2_MAGIC = [0x42, 0x4A, 0x50, 0x32] as const // BJP2
const VOICE_BJP2_HEADER_BYTES = 20
/** Media capability this build announces in `voice_media_caps_v1`. */
export const VOICE_LOCAL_VIDEO_CAPS = 2
/**
 * Split-seq video uses seq ≥ this (same value as the chat SDK's
 * `VOICE_VIDEO_SEQ_BASE`). Audio and controls count up from 1, so a lost or late
 * video frame never stalls audio.
 */
export const VOICE_VIDEO_SEQ_BASE = 1_000_000_000

type AudioContextCtor = typeof AudioContext

const audioContextCtor = (): AudioContextCtor | null => {
	if (typeof window === 'undefined') return null
	return window.AudioContext
		|| (window as Window & { webkitAudioContext?: AudioContextCtor }).webkitAudioContext
		|| null
}

const floatToInt16 = (sample: number): number => {
	const clamped = Math.max(-1, Math.min(1, sample))
	return clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff)
}

class StreamingDownsampler {
	private readonly inputRate: number
	private readonly outputRate: number
	private carry: Float32Array = new Float32Array(0)
	private phase = 0

	constructor(inputRate: number, outputRate: number) {
		this.inputRate = inputRate
		this.outputRate = outputRate
	}

	reset(): void {
		this.carry = new Float32Array(0)
		this.phase = 0
	}

	process(input: Float32Array): Int16Array {
		const sourceRate = this.inputRate
		const targetRate = this.outputRate
		if (sourceRate <= targetRate) {
			const direct = new Int16Array(input.length)
			for (let i = 0; i < input.length; i++) direct[i] = floatToInt16(input[i])
			return direct
		}
		const merged = new Float32Array(this.carry.length + input.length)
		merged.set(this.carry, 0)
		merged.set(input, this.carry.length)

		// Window k covers source samples [floor(k*S/T), floor((k+1)*S/T)) and is emitted once
		// the stream holds ceil((k+1)*S/T) samples, i.e. (k+1)*S <= total*T. phase is (k*S) mod T
		// kept as an exact integer, so window bounds need no floating-point index math.
		let phase = this.phase
		let offset = 0
		let count = 0
		for (;;) {
			const span = phase + sourceRate
			const width = Math.floor(span / targetRate)
			const nextPhase = span - width * targetRate
			const needed = nextPhase === 0 ? width : width + 1
			if (merged.length - offset < needed) break
			offset += width
			phase = nextPhase
			count++
		}

		const output = new Int16Array(count)
		phase = this.phase
		offset = 0
		for (let k = 0; k < count; k++) {
			const span = phase + sourceRate
			const width = Math.floor(span / targetRate)
			phase = span - width * targetRate
			let sum = 0
			for (let j = offset; j < offset + width; j++) sum += merged[j]
			output[k] = floatToInt16(sum / width)
			offset += width
		}
		this.carry = merged.slice(offset)
		this.phase = phase
		return output
	}
}

export const downsampleToInt16 = (
	input: Float32Array,
	inputRate: number,
	outputRate: number,
): Int16Array => {
	if (inputRate <= outputRate) {
		const direct = new Int16Array(input.length)
		for (let i = 0; i < input.length; i++) direct[i] = floatToInt16(input[i])
		return direct
	}
	const ratio = inputRate / outputRate
	const length = Math.floor(input.length / ratio)
	const output = new Int16Array(length)
	for (let i = 0; i < length; i++) {
		const start = Math.floor(i * ratio)
		const end = Math.min(input.length, Math.floor((i + 1) * ratio))
		let sum = 0
		let count = 0
		for (let j = start; j < end; j++) {
			sum += input[j]
			count += 1
		}
		output[i] = floatToInt16(count ? sum / count : 0)
	}
	return output
}

export const encodePcmVoiceFrame = (pcm: Int16Array, sampleRate: number): Uint8Array => {
	const bytes = new Uint8Array(8 + pcm.length * 2)
	bytes.set(VOICE_PCM_MAGIC)
	const view = new DataView(bytes.buffer)
	view.setUint32(4, sampleRate, true)
	for (let i = 0; i < pcm.length; i++) view.setInt16(8 + i * 2, pcm[i], true)
	return bytes
}

/** Shortest authenticated-media silence frame for the mute heartbeat (10-byte BPCM). */
export const encodeShortestSilentVoiceFrame = (): Uint8Array =>
	encodePcmVoiceFrame(VOICE_SILENT_HEARTBEAT_PCM, VOICE_PCM_SAMPLE_RATE)

/** Send one shortest silent BPCM frame per interval while muted on the audio channel. */
export const startVoiceMuteHeartbeat = (
	key: Uint8Array,
	onFrame: (payload: string) => Promise<void> | void,
	isMuted: () => boolean,
	intervalMs = VOICE_MUTE_HEARTBEAT_MS,
	isActive?: () => boolean,
	onDrop?: (stage: string) => void,
): (() => void) => {
	let closed = false
	const timer = setInterval(() => {
		if (closed || !isMuted()) return
		if (isActive && !isActive()) {
			onDrop?.('heartbeat_inactive')
			return
		}
		void encryptVoiceFrame(key, encodeShortestSilentVoiceFrame())
			.then((payload) => {
				if (closed || !isMuted()) return
				if (isActive && !isActive()) {
					onDrop?.('heartbeat_encrypt_inactive')
					return
				}
				return onFrame(payload)
			})
			.catch(() => { /* a dropped frame must not stop the mute heartbeat */ })
	}, intervalMs)
	return () => {
		if (closed) return
		closed = true
		clearInterval(timer)
	}
}

export type CapsBurstScheduleOptions = {
	burstMs: readonly number[]
	isTokenValid: () => boolean
	isActive: () => boolean
	subscribe: (listener: () => void) => () => void
	onBurst: (delayMs: number) => void
}

/** Schedule a media-caps burst only after real active is confirmed, cancelling cleanly if the call ends or changes token. */
export const scheduleCapsBurstOnActive = (options: CapsBurstScheduleOptions): (() => void) => {
	let cancelled = false
	let started = false
	let unsubscribe: (() => void) | null = null
	const timers: Array<ReturnType<typeof setTimeout>> = []

	const cancel = () => {
		if (cancelled) return
		cancelled = true
		if (unsubscribe) {
			unsubscribe()
			unsubscribe = null
		}
		while (timers.length > 0) {
			const timer = timers.pop()
			if (timer !== undefined) clearTimeout(timer)
		}
	}

	const startBurst = () => {
		if (cancelled || started) return
		if (!options.isTokenValid()) {
			cancel()
			return
		}
		if (!options.isActive()) return
		started = true
		if (unsubscribe) {
			unsubscribe()
			unsubscribe = null
		}
		for (const delay of options.burstMs) {
			if (delay <= 0) {
				if (!cancelled && options.isTokenValid() && options.isActive()) options.onBurst(delay)
			} else {
				timers.push(setTimeout(() => {
					if (cancelled || !options.isTokenValid() || !options.isActive()) return
					options.onBurst(delay)
				}, delay))
			}
		}
	}

	if (!options.isTokenValid()) {
		cancelled = true
		return cancel
	}
	if (options.isActive()) {
		startBurst()
	} else {
		unsubscribe = options.subscribe(startBurst)
	}
	return cancel
}

const hasBpcmMagic = (bytes: Uint8Array): boolean => (
	bytes.length >= 4
	&& bytes[0] === VOICE_PCM_MAGIC[0]
	&& bytes[1] === VOICE_PCM_MAGIC[1]
	&& bytes[2] === VOICE_PCM_MAGIC[2]
	&& bytes[3] === VOICE_PCM_MAGIC[3]
)

/** BJPG or BJP2 video frame. */
export const hasBjpgMagic = (bytes: Uint8Array): boolean => (
	bytes.length >= 4
	&& bytes[0] === VOICE_BJPG_MAGIC[0]
	&& bytes[1] === VOICE_BJPG_MAGIC[1]
	&& bytes[2] === VOICE_BJPG_MAGIC[2]
	&& (bytes[3] === VOICE_BJPG_MAGIC[3] || bytes[3] === VOICE_BJP2_MAGIC[3])
)

export type BjpgDecodedFrame = {
	width: number
	height: number
	frameId: number
	/** Sender capture time (Unix ms) for BJP2; 0 for BJPG. */
	captureMs: number
	jpeg: Uint8Array
}

/** Decode Soft/FaceTime BJPG / BJP2 wire → JPEG bytes for `<img>` / blob URL. */
export const decodeBjpgFrame = (bytes: Uint8Array): BjpgDecodedFrame | null => {
	if (!hasBjpgMagic(bytes)) return null
	const v2 = bytes[3] === VOICE_BJP2_MAGIC[3]
	const header = v2 ? VOICE_BJP2_HEADER_BYTES : VOICE_BJPG_HEADER_BYTES
	if (bytes.length <= header) return null
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
	const width = view.getUint16(4, true)
	const height = view.getUint16(6, true)
	const frameId = view.getUint32(8, true) >>> 0
	const captureMs = v2 ? Number(view.getBigUint64(12, true)) : 0
	if (width < 1 || height < 1 || width > 4096 || height > 4096) return null
	const jpeg = bytes.subarray(header)
	if (jpeg.length < 4 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8) return null
	return { width, height, frameId, captureMs, jpeg }
}

/** Encode JPEG into BJP2 wire (capture time inside the encrypted payload). */
export const encodeBjp2Frame = (
	jpeg: Uint8Array,
	width: number,
	height: number,
	frameId: number,
	captureMs: number,
): Uint8Array => {
	const out = new Uint8Array(VOICE_BJP2_HEADER_BYTES + jpeg.length)
	out.set(VOICE_BJP2_MAGIC)
	const view = new DataView(out.buffer)
	view.setUint16(4, Math.max(1, Math.min(4096, width | 0)), true)
	view.setUint16(6, Math.max(1, Math.min(4096, height | 0)), true)
	view.setUint32(8, frameId >>> 0, true)
	view.setBigUint64(12, BigInt(Math.max(0, Math.floor(captureMs))), true)
	out.set(jpeg, VOICE_BJP2_HEADER_BYTES)
	return out
}

/** Encode JPEG + dimensions into BJPG wire (shared Soft ↔ native FaceTime). */
export const encodeBjpgFrame = (
	jpeg: Uint8Array,
	width: number,
	height: number,
	frameId: number,
): Uint8Array => {
	const out = new Uint8Array(VOICE_BJPG_HEADER_BYTES + jpeg.length)
	out.set(VOICE_BJPG_MAGIC)
	const view = new DataView(out.buffer)
	view.setUint16(4, Math.max(1, Math.min(4096, width | 0)), true)
	view.setUint16(6, Math.max(1, Math.min(4096, height | 0)), true)
	view.setUint32(8, frameId >>> 0, true)
	out.set(jpeg, VOICE_BJPG_HEADER_BYTES)
	return out
}

/** Little-endian int16 mono PCM → float samples (Android native uplink format). */
const decodeRawPcm16Le = (
	bytes: Uint8Array,
	sampleRate: number,
): { sampleRate: number; samples: Float32Array } | null => {
	if (bytes.length < 4 || (bytes.length % 2) !== 0) return null
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
	const sampleCount = bytes.length >> 1
	const samples = new Float32Array(sampleCount)
	for (let i = 0; i < sampleCount; i++) {
		samples[i] = view.getInt16(i * 2, true) / 32768
	}
	return { sampleRate, samples }
}

/**
 * Decode an AES-plain voice payload.
 * - Preferred: BPCM header (browser ↔ browser, PWA capture).
 * - Fallback: raw LE int16 @ 16 kHz — Android `BeamioNativeVoiceChannel` encrypts
 *   bare AudioRecord PCM with no BPCM wrapper; rejecting that left the browser
 *   dialer with decrypt-ok / decode-fail silence (no level, no speaker).
 */
export const decodePcmVoiceFrame = (
	bytes: Uint8Array,
): { sampleRate: number; samples: Float32Array } | null => {
	// BJPG must never fall through to raw-PCM (JPEG bytes are even-length noise).
	if (hasBjpgMagic(bytes)) return null
	if (hasBpcmMagic(bytes)) {
		if (bytes.length < 10) return null
		const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
		const sampleRate = view.getUint32(4, true)
		if (sampleRate < 8_000 || sampleRate > 48_000) return null
		const sampleCount = (bytes.length - 8) >> 1
		const samples = new Float32Array(sampleCount)
		for (let i = 0; i < sampleCount; i++) {
			samples[i] = view.getInt16(8 + i * 2, true) / 32768
		}
		return { sampleRate, samples }
	}
	// Native Android callee/dialer uplink (and any peer that skips BPCM).
	return decodeRawPcm16Le(bytes, VOICE_PCM_SAMPLE_RATE)
}

/**
 * True when AES-plain looks like PCM media, not a UTF-8 JSON control frame.
 * Android uplink is raw PCM16 LE (even length). Control frames are short JSON
 * starting with `{`. Long even payloads that start with `{` are still PCM —
 * chat.tsx only JSON.parses when this returns false, then falls through to
 * media on parse failure; treat long even frames as media so we never drop them.
 */
export const isLikelyVoiceMediaPlain = (bytes: Uint8Array): boolean => {
	if (!(bytes instanceof Uint8Array) || bytes.length < 4) return false
	if (hasBpcmMagic(bytes)) return true
	// BJPG is video media — not PCM, but also not JSON control.
	if (hasBjpgMagic(bytes)) return true
	if ((bytes.length % 2) !== 0) return false
	// Short `{}` control (accept/hangup/reject). Media frames are ≥10ms @16k.
	if (bytes[0] === 0x7b && bytes.length < 640) return false
	return true
}

/**
 * Capture microphone PCM and send short encrypted frames.
 * MediaRecorder timeslices are not a continuous Opus stream, so the other
 * side cannot play them. Raw PCM plays on both ends.
 */
const coerceFloat32 = (data: unknown): Float32Array | null => {
	if (data instanceof Float32Array) return data
	// AudioWorklet messages can arrive as a typed array from another realm,
	// where instanceof Float32Array is false.
	if (ArrayBuffer.isView(data)) {
		const view = data as ArrayBufferView
		if (!view.byteLength || view.byteLength % 4 !== 0) return null
		return new Float32Array(view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength))
	}
	if (data instanceof ArrayBuffer && data.byteLength && data.byteLength % 4 === 0) {
		return new Float32Array(data.slice(0))
	}
	if (Array.isArray(data) && data.length) return Float32Array.from(data as number[])
	return null
}

export type VoiceCaptureGraph = {
	context: AudioContext
	source: MediaStreamAudioSourceNode
}

export const startVoiceCapture = async (
	stream: MediaStream,
	key: Uint8Array,
	onFrame: (payload: string) => Promise<void> | void,
	shared?: VoiceCaptureGraph,
	onDiag?: (phase: string, detail: Record<string, unknown>) => void,
	isMuted?: () => boolean,
	isActive?: () => boolean,
	onDrop?: (stage: string) => void,
	opus?: VoiceOpusSink,
): Promise<() => void> => {
	const Ctor = audioContextCtor()
	if (!Ctor && !shared) throw new Error('voice_media_recorder_unsupported')
	const ownsContext = !shared
	const context = shared?.context ?? new Ctor!()
	// Android WebView can leave resume() pending forever when the gesture was
	// the native Answer button, not a WebView tap. Connect the graph anyway.
	void context.resume().catch(() => {})
	const source = shared?.source ?? context.createMediaStreamSource(stream)
	const trackSettings = stream.getAudioTracks()[0]?.getSettings?.() || {}
	onDiag?.('capture_context', {
		state: context.state,
		rate: context.sampleRate,
		shared: Boolean(shared),
		worklet: Boolean(context.audioWorklet),
		echoCancellation: trackSettings.echoCancellation ?? null,
	})
	let closed = false
	let pending = new Int16Array(0)
	const resampler = new StreamingDownsampler(context.sampleRate, VOICE_PCM_SAMPLE_RATE)
	const opusResampler = new StreamingDownsampler(context.sampleRate, VOICE_OPUS_SAMPLE_RATE)
	let opusPending = new Int16Array(0)
	let opusRoute = false
	const samplesPerFrame = Math.round(VOICE_PCM_SAMPLE_RATE * VOICE_PCM_FRAME_MS / 1000)
	const append = (chunk: Int16Array) => {
		if (!chunk.length) return
		const next = new Int16Array(pending.length + chunk.length)
		next.set(pending)
		next.set(chunk, pending.length)
		const maxPending = VOICE_PCM_SAMPLE_RATE
		pending = next.length > maxPending ? next.subarray(next.length - maxPending) : next
	}
	const consume = (input: Float32Array) => {
		if (closed || !input.length) return
		if (isActive && !isActive()) {
			pending = new Int16Array(0)
			resampler.reset()
			opusPending = new Int16Array(0)
			opusResampler.reset()
			onDrop?.('capture_inactive')
			return
		}
		if (isMuted?.()) {
			resampler.reset()
			pending = new Int16Array(0)
			opusResampler.reset()
			opusPending = new Int16Array(0)
			return
		}
		// r4 frame-boundary switch: the route that starts runs from an empty buffer, so it starts on a frame boundary.
		const onOpus = !!opus && context.sampleRate === VOICE_OPUS_SAMPLE_RATE && opus.isOn()
		if (onOpus !== opusRoute) {
			opusRoute = onOpus
			opusResampler.reset()
			opusPending = new Int16Array(0)
			resampler.reset()
			pending = new Int16Array(0)
		}
		if (onOpus && opus) {
			opusPending = appendInt16(opusPending, opusResampler.process(input))
			while (opusPending.length >= VOICE_OPUS_FRAME_SAMPLES) {
				const frame = new Int16Array(opusPending.subarray(0, VOICE_OPUS_FRAME_SAMPLES))
				opusPending = opusPending.subarray(VOICE_OPUS_FRAME_SAMPLES)
				opus.onPcm(frame)
			}
			return
		}
		append(resampler.process(input))
		while (pending.length >= samplesPerFrame) {
			const frame = pending.subarray(0, samplesPerFrame)
			pending = pending.subarray(samplesPerFrame)
			const copy = new Int16Array(frame)
			void encryptVoiceFrame(key, encodePcmVoiceFrame(copy, VOICE_PCM_SAMPLE_RATE))
				.then((payload) => {
					if (closed || (isActive && !isActive())) {
						onDrop?.('capture_encrypt_inactive')
						return
					}
					return onFrame(payload)
				})
				.catch(() => { /* a dropped frame must not stop the microphone */ })
		}
	}
	// Android WebView does not pull a ScriptProcessor that sits behind a silent
	// gain, so the visible mic meter runs while no frames are posted. AudioWorklet
	// stays on the rendering thread and writes silence to the destination so the
	// graph is pulled without playing the mic back into the speaker.
	if (context.audioWorklet) {
		try {
		const sourceText = `
			class BeamioPcmCapture extends AudioWorkletProcessor {
				process(inputs, outputs) {
					const channel = inputs[0] && inputs[0][0]
					if (channel && channel.length) this.port.postMessage(channel.slice(0))
					const out = outputs[0] && outputs[0][0]
					if (out) out.fill(0)
					return true
				}
			}
			registerProcessor('beamio-pcm-capture', BeamioPcmCapture)
		`
		const moduleUrl = URL.createObjectURL(new Blob([sourceText], { type: 'text/javascript' }))
		try {
			await context.audioWorklet.addModule(moduleUrl)
		} finally {
			URL.revokeObjectURL(moduleUrl)
		}
		const node = new AudioWorkletNode(context, 'beamio-pcm-capture', {
			numberOfInputs: 1,
			numberOfOutputs: 1,
			outputChannelCount: [1],
		})
		let workletMessages = 0
		node.port.onmessage = (event) => {
			const data = coerceFloat32(event.data)
			workletMessages += 1
			if (workletMessages <= 2 || workletMessages === 80) {
				const raw = event.data
				let peak = 0
				if (data) {
					for (let i = 0; i < data.length; i += 16) peak = Math.max(peak, Math.abs(data[i]))
				}
				onDiag?.('worklet_frame', {
					n: workletMessages,
					kind: raw?.constructor?.name || typeof raw,
					len: data?.length || 0,
					peak: Number(peak.toFixed(4)),
					state: context.state,
				})
			}
			if (data) consume(data)
		}
		source.connect(node)
		// Do not play this node to the speaker. Android's voice HAL echo
		// canceller treats that output as the reference and erases the mic,
		// even when echoCancellation is false. A media-stream sink still
		// pulls the graph.
		const sink = context.createMediaStreamDestination()
		node.connect(sink)
		return () => {
			closed = true
			pending = new Int16Array(0)
			resampler.reset()
			try { node.disconnect() } catch { /* already stopped */ }
			try { node.port.close() } catch { /* already stopped */ }
			try { sink.disconnect() } catch { /* already stopped */ }
			if (ownsContext) {
				try { source.disconnect() } catch { /* already stopped */ }
				void context.close().catch(() => {})
			}
			stream.getTracks().forEach((track) => track.stop())
		}
		} catch (error) {
			onDiag?.('worklet_failed', {
				message: error instanceof Error ? error.message : 'worklet_failed',
			})
		}
	}
	if (typeof context.createScriptProcessor !== 'function') {
		void context.close().catch(() => {})
		throw new Error('voice_media_recorder_unsupported')
	}
	const processor = context.createScriptProcessor(4096, 1, 1)
	processor.onaudioprocess = (event) => {
		event.outputBuffer.getChannelData(0).fill(0)
		consume(event.inputBuffer.getChannelData(0))
	}
	source.connect(processor)
	const sink = context.createMediaStreamDestination()
	processor.connect(sink)
	onDiag?.('script_processor', { state: context.state, rate: context.sampleRate })
	return () => {
		closed = true
		pending = new Int16Array(0)
		resampler.reset()
		try { processor.disconnect() } catch { /* already stopped */ }
		if (ownsContext) {
			try { source.disconnect() } catch { /* already stopped */ }
			void context.close().catch(() => {})
		}
		stream.getTracks().forEach((track) => track.stop())
	}
}

const decodeNativePcm16 = (encoded: string): Int16Array | null => {
	if (!encoded) return null
	let binary = ''
	try {
		binary = atob(encoded)
	} catch {
		return null
	}
	if (binary.length < 2) return null
	const bytes = new Uint8Array(binary.length)
	for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
	const view = new DataView(bytes.buffer)
	const samples = new Int16Array(bytes.length >> 1)
	for (let i = 0; i < samples.length; i++) samples[i] = view.getInt16(i * 2, true)
	return samples.length ? samples : null
}

/**
 * Android Telecom MODE_IN_COMMUNICATION silences WebView getUserMedia.
 * Native AudioRecord delivers 16 kHz PCM that is already the uplink rate.
 */
export const startAndroidNativeMicCapture = async (
	key: Uint8Array,
	onFrame: (payload: string) => Promise<void> | void,
	onLevel?: (level: number) => void,
	onDiag?: (phase: string, detail: Record<string, unknown>) => void,
	isMuted?: () => boolean,
): Promise<(() => void) | null> => {
	const host = window as Window & { __beamioNativeMicChunk?: (encoded: string) => void }
	let closed = false
	let pending = new Int16Array(0)
	let chunks = 0
	const samplesPerFrame = Math.round(VOICE_PCM_SAMPLE_RATE * VOICE_PCM_FRAME_MS / 1000)
	const stop = () => {
		if (closed) return
		closed = true
		delete host.__beamioNativeMicChunk
		stopNativeVoiceMic()
	}
	host.__beamioNativeMicChunk = (encoded: string) => {
		if (closed) return
		if (isMuted?.()) {
			pending = new Int16Array(0)
			onLevel?.(0)
			return
		}
		const chunk = decodeNativePcm16(encoded)
		if (!chunk) return
		chunks += 1
		let peak = 0
		let energy = 0
		for (let i = 0; i < chunk.length; i++) {
			const sample = chunk[i]
			const magnitude = sample < 0 ? -sample : sample
			if (magnitude > peak) peak = magnitude
			const unit = sample / 32768
			energy += unit * unit
		}
		onLevel?.(Math.min(1, peak / 8000))
		if (chunks <= 2 || chunks === 20) {
			onDiag?.('native_mic_chunk', {
				n: chunks,
				samples: chunk.length,
				peak,
				rms: Number(Math.sqrt(energy / chunk.length).toFixed(4)),
			})
		}
		const next = new Int16Array(pending.length + chunk.length)
		next.set(pending)
		next.set(chunk, pending.length)
		pending = next.length > VOICE_PCM_SAMPLE_RATE
			? next.subarray(next.length - VOICE_PCM_SAMPLE_RATE)
			: next
		while (pending.length >= samplesPerFrame) {
			const frame = new Int16Array(pending.subarray(0, samplesPerFrame))
			pending = pending.subarray(samplesPerFrame)
			void encryptVoiceFrame(key, encodePcmVoiceFrame(frame, VOICE_PCM_SAMPLE_RATE))
				.then(onFrame)
				.catch(() => { /* a dropped frame must not stop the microphone */ })
		}
	}
	if (!(await startNativeVoiceMic())) {
		delete host.__beamioNativeMicChunk
		onDiag?.('native_mic_start_failed', {})
		return null
	}
	onDiag?.('native_mic_started', { rate: VOICE_PCM_SAMPLE_RATE })
	return stop
}

export const voiceLevelFromPcmBytes = (bytes: Uint8Array): number | null => {
	const decoded = decodePcmVoiceFrame(bytes)
	if (!decoded || !decoded.samples.length) return null
	let peak = 0
	const samples = decoded.samples
	for (let i = 0; i < samples.length; i++) {
		const value = samples[i] < 0 ? -samples[i] : samples[i]
		if (value > peak) peak = value
	}
	// Same scale as the Android mic meter: int16 peak / 8000.
	return Math.min(1, peak * 32768 / 8000)
}

const desktopUsesAudioElementSpeaker = (): boolean => {
	if (typeof navigator === 'undefined') return false
	// Android WebView already plays call audio through the WebAudio graph.
	// Desktop Chrome runs that same graph (the incoming curve moves) while
	// context.destination stays silent, so the desktop speaker is an <audio> element.
	return !/Android/i.test(navigator.userAgent)
}

const revokeObjectUrlSafe = (url: string): void => {
	try {
		if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(url)
	} catch {
		/* ignore */
	}
}

const encodeWavBlob = (samples: Float32Array, sampleRate: number): Blob => {
	const bytes = new ArrayBuffer(44 + samples.length * 2)
	const view = new DataView(bytes)
	const write = (offset: number, text: string) => {
		for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i))
	}
	write(0, 'RIFF')
	view.setUint32(4, 36 + samples.length * 2, true)
	write(8, 'WAVE')
	write(12, 'fmt ')
	view.setUint32(16, 16, true)
	view.setUint16(20, 1, true)
	view.setUint16(22, 1, true)
	view.setUint32(24, sampleRate, true)
	view.setUint32(28, sampleRate * 2, true)
	view.setUint16(32, 2, true)
	view.setUint16(34, 16, true)
	write(36, 'data')
	view.setUint32(40, samples.length * 2, true)
	let offset = 44
	for (let i = 0; i < samples.length; i++) {
		view.setInt16(offset, floatToInt16(samples[i]), true)
		offset += 2
	}
	return new Blob([bytes], { type: 'audio/wav' })
}

const resampleFloat32 = (input: Float32Array, fromRate: number, toRate: number): Float32Array => {
	if (!input.length || fromRate === toRate) return input
	const length = Math.max(1, Math.round(input.length * toRate / fromRate))
	const output = new Float32Array(length)
	const ratio = fromRate / toRate
	for (let i = 0; i < length; i++) {
		const position = i * ratio
		const left = Math.floor(position)
		const right = Math.min(input.length - 1, left + 1)
		const mix = position - left
		output[i] = input[left] * (1 - mix) + input[right] * mix
	}
	return output
}

/** Audio queued beyond the lead is late; drop it rather than build up delay. */
const PLAYOUT_LATENCY_HEADROOM_SEC = 1.0

export class VoicePlaybackBuffer {
	context: AudioContext | null
	analyser: AnalyserNode | null
	private gain: GainNode | null
	private speaker: HTMLAudioElement | null = null
	private key: Uint8Array | null = null
	private nextTime = 0
	private sources: AudioBufferSourceNode[] = []
	private pcmPending = new Float32Array(0)
	private pcmRate = VOICE_PCM_SAMPLE_RATE
	private clipTail: Promise<void> = Promise.resolve()
	private clipGeneration = 0
	private clipsInFlight = 0
	private clipsPlayed = 0
	private flushTimer: number | null = null
	private readonly managedUrls = new Set<string>()
	private activeClipSpeaker: HTMLAudioElement | null = null
	private activeClipPlayPromise: Promise<void> | null = null
	private activeClipAbort: (() => void) | null = null
	private speakerUnlocking = false
	private speakerSwitching = false
	/** Adaptive prebuffer for both output paths (WebAudio and the desktop <audio>). */
	private readonly lead = new VoicePlayoutLead()
	/** Frames dropped by the latency cap (diagnostics). */
	droppedLate = 0
	/** Speaker level. Earpiece uses a lower value; neither is mute. */
	private outputGain = 4

	constructor() {
		this.context = null
		this.analyser = null
		this.gain = null
		this.mountGraph()
	}

	/** M-1: read-only playout counters for page diagnostics (no bridge / QA hooks). */
	get leadSec(): number {
		return this.lead.sec
	}

	get underruns(): number {
		return this.lead.underruns
	}

	get clipsInFlightCount(): number {
		return this.clipsInFlight
	}

	get generation(): number {
		return this.clipGeneration
	}

	private prefersElementSpeaker(): boolean {
		return desktopUsesAudioElementSpeaker()
	}

	private ensureSpeaker(): HTMLAudioElement | null {
		if (!this.prefersElementSpeaker() || typeof Audio === 'undefined') return null
		if (this.speaker) return this.speaker
		const speaker = new Audio()
		speaker.setAttribute('playsinline', 'true')
		speaker.preload = 'auto'
		speaker.volume = this.outputGain >= 4 ? 1 : 0.45
		this.speaker = speaker
		return speaker
	}

	private createManagedUrl(blob: Blob): string {
		const url = URL.createObjectURL(blob)
		this.managedUrls.add(url)
		return url
	}

	private revokeManagedUrl(url: string): void {
		this.managedUrls.delete(url)
		revokeObjectUrlSafe(url)
	}

	private retireClipPlayback(): void {
		if (this.flushTimer !== null) {
			window.clearTimeout(this.flushTimer)
			this.flushTimer = null
		}
		this.activeClipAbort?.()
		this.activeClipAbort = null
		this.activeClipSpeaker = null
		this.activeClipPlayPromise = null
		this.speakerUnlocking = false
		this.speakerSwitching = false
		for (const url of Array.from(this.managedUrls)) {
			this.managedUrls.delete(url)
			revokeObjectUrlSafe(url)
		}
	}

	private unlockSpeaker(): void {
		const speaker = this.ensureSpeaker()
		if (!speaker) return
		const generation = this.clipGeneration
		const silent = encodeWavBlob(new Float32Array(160), VOICE_PCM_SAMPLE_RATE)
		const url = this.createManagedUrl(silent)
		this.speakerUnlocking = true
		speaker.src = url
		const played = speaker.play()
		if (played) {
			void played
				.finally(() => {
					if (generation === this.clipGeneration) this.speakerUnlocking = false
					this.revokeManagedUrl(url)
				})
				.catch(() => { /* unlock failure is handled on clip playback */ })
		} else {
			this.speakerUnlocking = false
			this.revokeManagedUrl(url)
		}
	}

	private enqueueSpeakerPcm(samples: Float32Array, sampleRate: number): void {
		const speaker = this.ensureSpeaker()
		if (!speaker || !samples.length) return
		const merged = new Float32Array(this.pcmPending.length + samples.length)
		merged.set(this.pcmPending, 0)
		merged.set(samples, this.pcmPending.length)
		// ~80ms @16k while clips are playing. When the <audio> chain ran dry,
		// collect the adaptive lead first so the restart does not stutter.
		const idle = this.clipsInFlight === 0
		if (idle && this.clipsPlayed > 0 && !this.pcmPending.length) this.lead.noteUnderrun(Date.now())
		this.lead.maybeDecay(Date.now())
		const flushAt = Math.floor(sampleRate * (idle ? Math.max(0.08, this.lead.sec) : 0.08))
		if (merged.length < flushAt) {
			this.pcmPending = merged
			this.pcmRate = sampleRate
			this.scheduleSpeakerFlush()
			return
		}
		this.pcmPending = new Float32Array(0)
		this.playSpeakerClip(merged, sampleRate)
	}

	private scheduleSpeakerFlush(): void {
		if (this.flushTimer !== null) return
		this.flushTimer = window.setTimeout(() => {
			this.flushTimer = null
			if (!this.pcmPending.length) return
			const pending = this.pcmPending
			const rate = this.pcmRate
			this.pcmPending = new Float32Array(0)
			this.playSpeakerClip(pending, rate)
		}, this.clipsInFlight === 0 ? Math.max(80, Math.round(this.lead.sec * 1000)) : 80)
	}

	private notePlayFail(detail: Record<string, unknown>): void {
		try {
			const w = window as Window & { __voicePlayFail?: Record<string, unknown> }
			w.__voicePlayFail = { ...detail, at: Date.now() }
			console.warn('[voice-play]', detail)
		} catch {
			/* ignore */
		}
	}

	private playSpeakerClip(samples: Float32Array, sampleRate: number): void {
		// Desktop Chrome often keeps context.destination silent; HTMLAudio is the
		// audible path. Remount (armOutput) clears speaker — re-unlock if missing.
		if (!this.speaker && this.prefersElementSpeaker()) {
			this.unlockSpeaker()
		}
		const speaker = this.speaker
		if (!speaker) {
			this.notePlayFail({ reason: 'no_speaker', samples: samples.length, sampleRate })
			return
		}
		const generation = this.clipGeneration
		const url = this.createManagedUrl(encodeWavBlob(samples, sampleRate))
		this.clipsInFlight += 1
		this.clipsPlayed += 1
		this.clipTail = this.clipTail.then(() => new Promise<void>((resolve) => {
			if (generation !== this.clipGeneration || this.speaker !== speaker) {
				this.revokeManagedUrl(url)
				resolve()
				return
			}
			let settled = false
			let timer = 0
			const done = () => {
				if (settled) return
				settled = true
				if (this.activeClipAbort === done) this.activeClipAbort = null
				if (this.activeClipSpeaker === speaker) this.activeClipSpeaker = null
				this.activeClipPlayPromise = null
				if (generation === this.clipGeneration) this.clipsInFlight = Math.max(0, this.clipsInFlight - 1)
				window.clearTimeout(timer)
				speaker.removeEventListener('ended', done)
				speaker.removeEventListener('error', done)
				this.revokeManagedUrl(url)
				resolve()
			}
			this.activeClipAbort = done
			this.activeClipSpeaker = speaker
			timer = window.setTimeout(done, Math.ceil((samples.length / sampleRate) * 1000) + 350)
			speaker.addEventListener('ended', done)
			speaker.addEventListener('error', done)
			this.speakerSwitching = true
			speaker.src = url
			this.speakerSwitching = false
			const played = speaker.play()
			this.activeClipPlayPromise = played ?? null
			if (played) {
				void played.then(() => {
					if (generation === this.clipGeneration && this.activeClipPlayPromise === played) {
						this.activeClipPlayPromise = null
					}
				}).catch((error: unknown) => {
					if (generation !== this.clipGeneration) {
						done()
						return
					}
					if (this.activeClipPlayPromise === played) this.activeClipPlayPromise = null
					const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
					this.notePlayFail({ reason: 'play_rejected', message, samples: samples.length, sampleRate })
					done()
				})
			}
		}))
	}

	/**
	 * Call from the click / Answer gesture, before any await.
	 * A context created at page load can run the analyser (the curve moves)
	 * while the browser still refuses to open the speaker.
	 * Desktop always remounts WebAudio on the gesture too — HTMLAudio unlock
	 * alone left inbound PCM with peer level but no audible output when
	 * element `play()` stayed blocked after Accept.
	 */
	armOutput(): void {
		this.clipGeneration += 1
		this.mountGraph()
		if (this.prefersElementSpeaker()) {
			this.unlockSpeaker()
		}
	}

	/** Schedule PCM on WebAudio → destination (primary audible path). */
	private scheduleWebAudioPcm(samples: Float32Array, sampleRate: number): void {
		if (!this.context || !this.analyser || !samples.length) return
		void this.context.resume().catch(() => {})
		const now = this.context.currentTime
		const nowMs = Date.now()
		this.lead.maybeDecay(nowMs)
		if (this.nextTime < now) {
			// Ran dry (not the first frame): restart with a deeper lead.
			if (this.nextTime > 0) this.lead.noteUnderrun(nowMs)
			this.nextTime = now + this.lead.sec
		}
		if (this.context.state !== 'running') {
			// A suspended context never advances currentTime, so a cap would
			// drop every frame after the first burst and the speaker stays quiet.
			if (this.nextTime > now + 0.3) this.nextTime = now + this.lead.sec
		} else if (this.nextTime > now + this.lead.sec + PLAYOUT_LATENCY_HEADROOM_SEC) {
			// Far behind: drop this frame instead of rewinding over queued audio.
			this.droppedLate += 1
			return
		}
		const resampled = resampleFloat32(samples, sampleRate, this.context.sampleRate)
		const buffer = this.context.createBuffer(1, resampled.length, this.context.sampleRate)
		buffer.getChannelData(0).set(resampled)
		const source = this.context.createBufferSource()
		source.buffer = buffer
		if (this.gain) source.connect(this.gain)
		source.connect(this.analyser)
		source.start(this.nextTime)
		this.nextTime += buffer.duration
		this.sources.push(source)
		source.onended = () => {
			this.sources = this.sources.filter((item) => item !== source)
		}
	}

	private mountGraph(): void {
		const Ctor = audioContextCtor()
		if (!Ctor) return
		this.retireClipPlayback()
		const previous = this.context
		const previousSpeaker = this.speaker
		for (const source of this.sources) {
			try { source.stop() } catch { /* already finished */ }
		}
		this.sources = []
		this.nextTime = 0
		const context = new Ctor({ latencyHint: 'interactive' })
		const analyser = context.createAnalyser()
		const gain = context.createGain()
		analyser.fftSize = 256
		gain.gain.value = this.outputGain
		// Always play through the hardware output. A MediaStream <audio>
		// element stays at digital silence in this browser while the analyser
		// still draws a curve, so the speakers never receive the call.
		gain.connect(context.destination)
		void context.resume().catch(() => {})
		this.context = context
		this.analyser = analyser
		this.gain = gain
		this.speaker = null
		if (previous && previous !== context) void previous.close().catch(() => {})
		if (previousSpeaker) {
			previousSpeaker.pause()
			previousSpeaker.srcObject = null
			previousSpeaker.remove()
		}
	}

	resume(): void {
		void this.context?.resume().catch(() => {})
		const speaker = this.speaker
		if (!speaker || !speaker.src) return
		if (this.activeClipSpeaker !== speaker || this.speakerUnlocking || this.speakerSwitching) return
		if (this.activeClipPlayPromise || !speaker.paused || speaker.ended) return
		const generation = this.clipGeneration
		const played = speaker.play()
		this.activeClipPlayPromise = played ?? null
		if (played) {
			void played.then(() => {
				if (generation === this.clipGeneration && this.activeClipPlayPromise === played) {
					this.activeClipPlayPromise = null
				}
			}).catch((error: unknown) => {
				if (generation !== this.clipGeneration) return
				if (this.activeClipPlayPromise === played) this.activeClipPlayPromise = null
				const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
				this.notePlayFail({ reason: 'play_rejected', message, source: 'resume' })
			})
		}
	}

	setOutputGain(value: number): void {
		this.outputGain = value
		if (this.gain) this.gain.gain.value = value
		if (this.speaker) this.speaker.volume = value >= 4 ? 1 : 0.45
	}

	setKey(key: Uint8Array): void { this.key = key }

	pushPlain(decrypted: Uint8Array, expectedGeneration?: number): void {
		if (expectedGeneration !== undefined && expectedGeneration !== this.clipGeneration) return
		// Dial already armed the graph; if mid-call remount cleared it, rebuild
		// without waiting for another gesture (resume may still be suspended).
		if (!this.context || !this.analyser) {
			this.mountGraph()
			if (this.prefersElementSpeaker()) this.unlockSpeaker()
		}
		if (!this.context || !this.analyser) throw new Error('voice_playback_key_missing')
		const decoded = decodePcmVoiceFrame(decrypted)
		if (!decoded || !decoded.samples.length) throw new Error('voice_pcm_frame_invalid')
		// Always drive WebAudio → destination (gesture-unlocked via armOutput).
		this.scheduleWebAudioPcm(decoded.samples, decoded.sampleRate)
		// Desktop: also queue HTMLAudioElement WAV — primary audible path when
		// context.destination stays silent while the analyser/curve still moves.
		if (this.prefersElementSpeaker()) {
			if (!this.speaker) this.unlockSpeaker()
			this.enqueueSpeakerPcm(decoded.samples, decoded.sampleRate)
		}
	}

	async push(payload: string): Promise<void> {
		if (!this.key) throw new Error('voice_playback_key_missing')
		const gen = this.clipGeneration
		const decrypted = await decryptVoiceFrame(this.key, payload)
		if (gen !== this.clipGeneration) return
		this.pushPlain(decrypted, gen)
	}

	/** r4 BOPU playout: PCM pulled from the Worker, scheduled like a decoded BPCM frame. */
	pushPcmSamples(samples: Float32Array, sampleRate: number): void {
		if (!samples.length) return
		if (!this.context || !this.analyser) {
			this.mountGraph()
			if (this.prefersElementSpeaker()) this.unlockSpeaker()
		}
		if (!this.context || !this.analyser) return
		this.scheduleWebAudioPcm(samples, sampleRate)
		if (this.prefersElementSpeaker()) {
			if (!this.speaker) this.unlockSpeaker()
			this.enqueueSpeakerPcm(samples, sampleRate)
		}
	}

	/** Stop queued audio and keep the player ready for the next call. */
	reset(): void {
		this.key = null
		this.nextTime = 0
		this.lead.reset()
		this.clipsInFlight = 0
		this.clipsPlayed = 0
		this.droppedLate = 0
		this.pcmPending = new Float32Array(0)
		this.clipGeneration += 1
		this.clipTail = Promise.resolve()
		this.retireClipPlayback()
		for (const source of this.sources) {
			try { source.stop() } catch { /* already finished */ }
		}
		this.sources = []
		if (this.speaker) {
			this.speaker.pause()
			this.speaker.removeAttribute('src')
		}
		if (this.gain) this.gain.gain.value = this.outputGain
	}

	destroy(): void {
		this.reset()
		const context = this.context
		const speaker = this.speaker
		this.gain = null
		this.speaker = null
		if (speaker) {
			speaker.pause()
			speaker.srcObject = null
			speaker.remove()
		}
		if (context) void context.close().catch(() => {})
	}

	/** Close the current output graph for lock/logout; armOutput() remounts it on the next call. */
	async destroyForAccessLoss(): Promise<void> {
		this.reset()
		const context = this.context
		const analyser = this.analyser
		const gain = this.gain
		const speaker = this.speaker
		this.context = null
		this.analyser = null
		this.gain = null
		this.speaker = null
		try { analyser?.disconnect() } catch { /* already detached */ }
		try { gain?.disconnect() } catch { /* already detached */ }
		if (speaker) {
			speaker.pause()
			speaker.srcObject = null
			speaker.remove()
		}
		if (context && context.state !== 'closed') {
			try { await context.close() } catch { /* state remains observable to the caller */ }
		}
	}
}
