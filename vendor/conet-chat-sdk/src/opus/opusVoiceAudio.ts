/**
 * Per-call BOPU audio object (r2 work item 1-2; r7 queue model).
 * push: PCM frame -> libopus packet -> BOPU v1 container (production, flags bit0 = FEC).
 * receive(bytes, captureMs, arrivalMs): the container goes into a queue keyed by the authenticated captureMs. captureMs
 *   only gives relative position; arrivalMs is the local clock. No slot has an absolute deadline.
 * pull(nowMs): at most one 60 ms frame per 60 ms of local time (grid re-anchors after a stall).
 *   - Start: when the buffered audio reaches 300 ms (count x 60), or the oldest frame has been buffered 300 ms; the
 *     head is the lowest buffered captureMs (frames that arrive before start may be earlier than the first one).
 *   - Run dry: the buffer is empty when a frame is due -> re-prime (no concealment); late check is off until restart.
 *   - Head missing, later frames buffered: gap <= 120 ms -> FEC from the next packet if it carries FEC, else PLC, now.
 *     gap > 120 ms -> interruption: no concealment, decoder reset, play the next buffered frame.
 *   - Overflow: buffered audio above 480 ms drops the oldest frames; the head moves to the oldest kept frame.
 * Constants: START 300, CAPACITY 480. VOICE_AUDIO_REORDER_MS (180) is kept but unused: a missing head slot is
 * concealed at once when a later frame is buffered (r6 rule 2), so no reorder wait is added.
 */
import { BOPU_FLAG_FEC, decodeBopuV1, encodeBopuV1 } from '../voice-opus-bopu.js'
import {
	OPUS_FRAME_MS,
	OPUS_FRAME_SAMPLES,
	OPUS_SAMPLE_RATE_HZ,
	OpusDecoder,
	OpusEncoder,
	type OpusWasmEmscriptenModule,
} from './opusCodec.js'

export const VOICE_AUDIO_START_DELAY_MS = 300
/** Kept at its r2 value (180 ms). Unused in the r7 queue model (see header). */
export const VOICE_AUDIO_REORDER_MS = 180
export const VOICE_AUDIO_CAPACITY_MS = 480
/** A missing span longer than this is an interruption (no concealment, decoder reset). */
export const VOICE_AUDIO_RX_GAP_RESET_MS = 2 * OPUS_FRAME_MS

export type VoiceAudioReceiveResult =
	| { ok: true; duplicate?: boolean }
	| { ok: false; reason: string; countIncrement: number }

export type VoiceAudioStats = {
	encoded: number
	received: number
	rejected: number
	misaligned: number
	dropped: number
	decoded: number
	fecUsed: number
	plcUsed: number
	resynced: number
	/** Capacity evictions (oldest audio dropped). */
	overflow: number
	/** Frames that arrived behind the playout head after start. */
	late: number
	/** Decoder resets (interruptions). */
	resets: number
	/** Re-primes after the buffer ran dry. */
	rebuffers: number
	/** Peak buffered audio, frames x 60 ms (observation). */
	peakBufferedMs: number
	/** r6 field kept for the baseline logs only; not produced by the r7 queue model. */
	overdueSkipped: number
}

type Entry = { packet: Uint8Array; flags: number; arrival: number }

export class OpusVoiceAudio {
	private enc: OpusEncoder | null
	private dec: OpusDecoder | null
	private readonly M: OpusWasmEmscriptenModule
	private readonly buf = new Map<number, Entry>()
	private started = false
	/** Playout head (captureMs of the next slot); null while buffering. */
	private nextTick: number | null = null
	/** Local time at which the next frame may be handed out (60 ms grid, re-anchored after a stall). */
	private nextOut: number | null = null
	/** r8 W-1: captureMs of the last slot handed out (played or concealed); a frame at or before it is late. */
	private lastOut: number | null = null
	/** r8 W-2: audio dropped by overflow in the current episode (consecutive overflowing receives), and whether it already reset. */
	private overflowRunMs = 0
	private overflowResetDone = false
	private closed = false
	readonly stats: VoiceAudioStats = { encoded: 0, received: 0, rejected: 0, misaligned: 0, dropped: 0, decoded: 0, fecUsed: 0, plcUsed: 0, resynced: 0, overflow: 0, late: 0, resets: 0, rebuffers: 0, peakBufferedMs: 0, overdueSkipped: 0 }
	/** r6 observation: tick of the slot returned by the last pull. */
	lastPulledTick: number | null = null

	constructor(M: OpusWasmEmscriptenModule, bitrateBps = 20000) {
		this.M = M
		this.enc = OpusEncoder.create(M, bitrateBps)
		this.dec = OpusDecoder.create(M)
	}

	private assertOpen(): void {
		if (this.closed || !this.enc || !this.dec) throw new Error('voice_audio_closed')
	}

	/** Encodes one 60 ms frame (2880 samples at 48 kHz) into a BOPU v1 container. */
	push(pcm: Int16Array, rate: number): Uint8Array {
		this.assertOpen()
		if (rate !== OPUS_SAMPLE_RATE_HZ) throw new Error('voice_audio_bad_rate')
		if (pcm.length !== OPUS_FRAME_SAMPLES) throw new Error('voice_audio_bad_frame')
		const packet = this.enc!.encodeFrame(pcm)
		this.stats.encoded++
		return encodeBopuV1([packet], { frameMs: OPUS_FRAME_MS, production: true })
	}

	/**
	 * Accepts one container. tickMs is the authenticated captureMs (sender clock; relative position only).
	 * arrivalMs is the LOCAL clock at arrival (same clock as pull's nowMs).
	 */
	receive(bytes: Uint8Array, tickMs: number, arrivalMs: number): VoiceAudioReceiveResult {
		this.assertOpen()
		if (!Number.isFinite(arrivalMs)) return this.reject('voice_audio_bad_arrival', 0)
		if (!Number.isInteger(tickMs) || tickMs < 0) return this.reject('voice_audio_bad_tick', 0)
		const d = decodeBopuV1(bytes, true)
		if (!d.ok) return this.reject(d.reason, d.countIncrement)
		if (d.frameMs !== OPUS_FRAME_MS || d.frameCount !== 1) return this.reject('voice_audio_bad_shape', 1)
		// Addendum (audio timeline): BOPU audio time is the authenticated captureMs, always on a 60 ms grid.
		if (tickMs % OPUS_FRAME_MS !== 0) {
			this.stats.misaligned++
			return this.reject('voice_audio_tick_not_aligned', 1)
		}
		if ((this.started && this.nextTick !== null && tickMs < this.nextTick) || (this.lastOut !== null && tickMs <= this.lastOut)) {
			this.stats.dropped++
			this.stats.late++
			return { ok: false, reason: 'late', countIncrement: 0 }
		}
		if (this.buf.has(tickMs)) return { ok: true, duplicate: true }
		this.buf.set(tickMs, { packet: d.packets[0], flags: d.flags, arrival: arrivalMs })
		this.stats.received++
		// Overflow: buffered audio above the capacity drops the oldest frames, never the newest.
		const overflowBefore = this.stats.overflow
		while (this.buf.size * OPUS_FRAME_MS > VOICE_AUDIO_CAPACITY_MS) {
			const oldest = this.minKey()
			this.buf.delete(oldest)
			this.stats.dropped++
			this.stats.overflow++
			if (this.started) this.nextTick = this.buf.size > 0 ? this.minKey() : null
		}
		// r8 W-2: an overflow episode (consecutive receives that trim) that has dropped more than 120 ms of audio is an
		// interruption: the decoder is reset once per episode. A receive that does not trim ends the episode.
		const droppedNow = this.stats.overflow - overflowBefore
		if (droppedNow === 0) {
			this.overflowRunMs = 0
			this.overflowResetDone = false
		} else {
			this.overflowRunMs += droppedNow * OPUS_FRAME_MS
			if (!this.overflowResetDone && this.overflowRunMs > VOICE_AUDIO_RX_GAP_RESET_MS) {
				this.resetDecoder()
				this.overflowResetDone = true
			}
		}
		// Observation: buffered audio after the trim (never above the capacity).
		this.stats.peakBufferedMs = Math.max(this.stats.peakBufferedMs, this.buf.size * OPUS_FRAME_MS)
		return { ok: true }
	}

	private minKey(): number {
		let lo = Infinity
		for (const k of this.buf.keys()) if (k < lo) lo = k
		return lo
	}

	private reject(reason: string, countIncrement: number): VoiceAudioReceiveResult {
		this.stats.rejected++
		return { ok: false, reason, countIncrement }
	}

	private resetDecoder(): void {
		this.dec?.destroy()
		this.dec = OpusDecoder.create(this.M)
		this.stats.resets++
	}

	/** Returns one 2880-sample frame when the local clock allows one (at most one per 60 ms), else null. */
	pull(nowMs: number): Int16Array | null {
		this.assertOpen()
		if (!this.started) {
			if (this.buf.size === 0) return null
			let oldest = Infinity
			for (const e of this.buf.values()) if (e.arrival < oldest) oldest = e.arrival
			const durationMs = this.buf.size * OPUS_FRAME_MS
			if (durationMs < VOICE_AUDIO_START_DELAY_MS && nowMs - oldest < VOICE_AUDIO_START_DELAY_MS) return null
			this.started = true
			this.nextTick = this.minKey()
			this.nextOut = nowMs
		}
		if (this.nextOut === null || nowMs < this.nextOut) return null
		if (this.buf.size === 0) {
			// Ran dry: silence, then re-prime. Frames that arrive now are accepted whatever their captureMs.
			this.started = false
			this.nextTick = null
			this.nextOut = null
			this.stats.rebuffers++
			return null
		}
		let t = this.nextTick!
		let out: Int16Array
		let present = this.buf.get(t)
		if (present) {
			this.buf.delete(t)
			this.stats.decoded++
			this.lastPulledTick = t
			this.lastOut = t
			this.nextTick = t + OPUS_FRAME_MS
			out = this.dec!.decodeFrame(present.packet, 'normal')
		} else {
			// Every buffered key is at or above the head, so a later frame exists here.
			const lo = this.minKey()
			if (lo - t > VOICE_AUDIO_RX_GAP_RESET_MS) {
				// Interruption, not loss: no concealment; resume at the next buffered frame.
				this.resetDecoder()
				this.stats.resynced++
				const e = this.buf.get(lo)!
				this.buf.delete(lo)
				this.stats.decoded++
				this.lastPulledTick = lo
				this.lastOut = lo
				this.nextTick = lo + OPUS_FRAME_MS
				out = this.dec!.decodeFrame(e.packet, 'normal')
			} else {
				const next = this.buf.get(t + OPUS_FRAME_MS)
				this.lastPulledTick = t
				this.lastOut = t
				this.nextTick = t + OPUS_FRAME_MS
				if (next && (next.flags & BOPU_FLAG_FEC) !== 0) {
					this.stats.fecUsed++
					out = this.dec!.decodeFrame(next.packet, 'fec')
				} else {
					this.stats.plcUsed++
					out = this.dec!.decodeFrame(null, 'plc')
				}
			}
		}
		// Local grid: one frame per 60 ms; after a stall (more than one slot late) re-anchor to now.
		const lag = nowMs - this.nextOut
		this.nextOut = lag >= OPUS_FRAME_MS ? nowMs + OPUS_FRAME_MS : this.nextOut + OPUS_FRAME_MS
		return out
	}

	/** r8: drops the buffered audio and the playout position (source switched away from Opus); the decoder restarts. */
	clear(): void {
		this.assertOpen()
		this.buf.clear()
		this.started = false
		this.nextTick = null
		this.nextOut = null
		this.lastOut = null
		this.resetDecoder()
	}

	close(): void {
		if (this.closed) return
		this.closed = true
		this.dec?.destroy()
		this.enc?.destroy()
		this.dec = null
		this.enc = null
		this.buf.clear()
	}
}
