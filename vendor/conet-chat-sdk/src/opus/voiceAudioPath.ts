/**
 * Worker-side BOPU path for one call (r4): page PCM in, BOPU out; BOPU in, page PCM out.
 * Audio time follows the addendum "BOPU 音频帧的时间刻度": the sender's captureMs is on a 60 ms grid,
 * advances by 60 per frame, and never moves backwards; the receiver keys on the authenticated captureMs,
 * not on seq (control and heartbeat frames use seq too).
 */
import { OpusVoiceAudio, type VoiceAudioReceiveResult } from './opusVoiceAudio.js'
import { OPUS_FRAME_MS, OPUS_FRAME_SAMPLES, OPUS_SAMPLE_RATE_HZ, type OpusWasmEmscriptenModule } from './opusCodec.js'

/** Two missed 60 ms slots: a longer silence is an interruption and re-anchors the sender timeline. */
export const VOICE_AUDIO_GAP_RESET_MS = 2 * OPUS_FRAME_MS

/** Smallest multiple of 60 ms that is not below nowMs. */
export const ceilFrameTick = (nowMs: number): number => Math.ceil(nowMs / OPUS_FRAME_MS) * OPUS_FRAME_MS

/**
 * Sender capture tick. First frame: smallest grid tick >= now. Continuous frame: previous tick + 60 (no wall-clock read).
 * After an interruption: smallest grid tick >= now and > previous tick, which is max(ceil(now), previous + 60).
 */
export const nextBopuCaptureTick = (nowMs: number, lastTick: number | null, lastPushMs: number | null): number => {
	if (!Number.isSafeInteger(nowMs) || nowMs < 0) throw new Error('voice_audio_bad_now')
	if (lastTick === null) return ceilFrameTick(nowMs)
	if (lastPushMs !== null && nowMs - lastPushMs > VOICE_AUDIO_GAP_RESET_MS) {
		return Math.max(ceilFrameTick(nowMs), lastTick + OPUS_FRAME_MS)
	}
	return lastTick + OPUS_FRAME_MS
}

export class VoiceAudioPath {
	private audio: OpusVoiceAudio | null
	private lastTick: number | null = null
	private lastPushMs: number | null = null
	readonly pushed = { ok: 0, fail: 0 }

	constructor(M: OpusWasmEmscriptenModule, bitrateBps = 20000) {
		this.audio = new OpusVoiceAudio(M, bitrateBps)
	}

	get closed(): boolean {
		return this.audio === null
	}

	/** Encodes one page PCM frame (2880 samples at 48 kHz). Returns the captureMs to seal and the BOPU container. */
	encode(pcm: Int16Array, rate: number, nowMs: number): { tick: number; bytes: Uint8Array } {
		const audio = this.live()
		if (pcm.length !== OPUS_FRAME_SAMPLES || rate !== OPUS_SAMPLE_RATE_HZ) {
			this.pushed.fail++
			throw new Error('voice_audio_bad_frame')
		}
		const tick = nextBopuCaptureTick(nowMs, this.lastTick, this.lastPushMs)
		const bytes = audio.push(pcm, rate)
		this.lastTick = tick
		this.lastPushMs = nowMs
		this.pushed.ok++
		return { tick, bytes }
	}

	/** Receives one BOPU container. The audio time is the authenticated captureMs; seq is not used here. */
	ingestFrame(frame: { captureMs: number; seq: number }, bytes: Uint8Array, arrivalMs: number): VoiceAudioReceiveResult {
		return this.live().receive(bytes, frame.captureMs, arrivalMs)
	}

	get lastPulledTick(): number | null {
		return this.live().lastPulledTick
	}

	/** One 2880-sample frame when a playout slot is due at nowMs, else null. */
	pull(nowMs: number): Int16Array | null {
		return this.live().pull(nowMs)
	}

	get stats() {
		return this.live().stats
	}

	/** r8: drops buffered audio and playout position (the playback source moved away from Opus). */
	clear(): void {
		this.live().clear()
	}

	close(): void {
		this.audio?.close()
		this.audio = null
	}

	private live(): OpusVoiceAudio {
		if (!this.audio) throw new Error('voice_audio_closed')
		return this.audio
	}
}

/** BOPU magic check on plain media bytes (BOPU v1 container). */
export const isBopuMagic = (bytes: Uint8Array): boolean =>
	bytes.length >= 4 && bytes[0] === 0x42 && bytes[1] === 0x4f && bytes[2] === 0x50 && bytes[3] === 0x55
