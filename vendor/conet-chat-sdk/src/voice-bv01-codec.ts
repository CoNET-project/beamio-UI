/**
 * BV01 H.264 wrapper on standard WebCodecs (CONTRACT-V4 §3A.2): Constrained Baseline avc1.42e01e, Annex B,
 * realtime, no B-frames, hardware preferred. The encoder turns each access unit into BV01 packets; the decoder takes
 * completed BV01 frames from Bv01Reassembler. Browser only (VideoEncoder / VideoDecoder / EncodedVideoChunk).
 */
import {
	BV01_CODEC_H264, BV01_CODEC_VP8, BV01_FLAG_CONFIG, BV01_FLAG_KEY, BV01_MAX_EDGE, planFragCnt, buildBv01Packets,
	h264HasInlineConfig, type Bv01Completed,
} from './voice-bv01.js'

export const BV01_H264_CODEC_STRING = 'avc1.42e01e'
export const BV01_VP8_CODEC_STRING = 'vp8'

export type Bv01ProbeResult = {
	h264: boolean
	h264Hardware: boolean
	vp8: boolean
	hasWebCodecs: boolean
	/** VP8 needs both encode and decode to be declared (§3A.4 caps are only sent when the path works end to end). */
	vp8Decode: boolean
}

/** Probes encoder and decoder support. Hardware preference is reported separately, never assumed. */
export async function probeBv01Codecs(width = 640, height = 480): Promise<Bv01ProbeResult> {
	const g = globalThis as unknown as Record<string, unknown>
	const VE = g.VideoEncoder as undefined | { isConfigSupported: (c: unknown) => Promise<{ supported: boolean }> }
	const VD = g.VideoDecoder as undefined | { isConfigSupported: (c: unknown) => Promise<{ supported: boolean }> }
	if (!VE || !VD) return { h264: false, h264Hardware: false, vp8: false, vp8Decode: false, hasWebCodecs: false }
	const enc = async (codec: string, hw: 'prefer-hardware' | 'no-preference'): Promise<boolean> => {
		try {
			const r = await VE.isConfigSupported({
				codec, width, height, bitrate: 400_000, framerate: 15, latencyMode: 'realtime',
				hardwareAcceleration: hw,
				...(codec === BV01_H264_CODEC_STRING ? { avc: { format: 'annexb' } } : {}),
			})
			return r.supported
		} catch {
			return false
		}
	}
	const decSupported = async (codec: string): Promise<boolean> => {
		try {
			const r = await VD.isConfigSupported({ codec, optimizeForLatency: true })
			return r.supported
		} catch {
			return false
		}
	}
	const h264 = (await enc(BV01_H264_CODEC_STRING, 'no-preference')) && (await decSupported(BV01_H264_CODEC_STRING))
	const h264Hardware = h264 && (await enc(BV01_H264_CODEC_STRING, 'prefer-hardware'))
	const vp8Enc = await enc(BV01_VP8_CODEC_STRING, 'no-preference')
	const vp8Dec = vp8Enc && (await decSupported(BV01_VP8_CODEC_STRING))
	return { h264, h264Hardware, vp8: vp8Enc && vp8Dec, vp8Decode: vp8Dec, hasWebCodecs: true }
}

export type Bv01Codec = 'h264' | 'vp8'

export type Bv01EncoderOptions = {
	/** h264 (first choice) or vp8 (second choice, when h264 is not available). */
	codec?: Bv01Codec
	width: number
	height: number
	/** Largest fragment count to use (negotiated videoMaxFrag, 1..4). */
	maxFrag: number
	bitrate?: number
	framerate?: number
	/** Keyframe every this many seconds (default 2). */
	keyframeIntervalS?: number
	hardwareAcceleration?: 'prefer-hardware' | 'no-preference'
	onPacket: (packet: Uint8Array) => void
	/** Optional: all packets of one access unit at once (lets the caller decide to drop a whole frame). */
	onFrame?: (packets: Uint8Array[], key: boolean) => void
	/** Called when a frame does not fit in maxFrag packets; the caller lowers the resolution and calls reconfigure. */
	onOversize?: (frameBytes: number) => void
	onError?: (error: unknown) => void
}

/** H.264 BV01 encoder. Call encode() with VideoFrame objects; packets go to onPacket. */
export class Bv01H264Encoder {
	private enc: VideoEncoder | undefined
	private frameId = 0
	/** Frames handed to the encoder since its last keyframe (decided at encode time, not when output arrives). */
	private encodedSinceKey = 0
	private forceNext = false
	private readonly opts: Bv01EncoderOptions
	/** frames = handed to the encoder; chunks = access units the encoder output (rate control may drop input frames). */
	stats = { frames: 0, chunks: 0, keyframes: 0, packets: 0, oversize: 0, hardwareAccel: '' as string }

	private hw: VideoEncoderConfig['hardwareAcceleration'] | undefined

	constructor(opts: Bv01EncoderOptions) {
		this.opts = opts
	}

	async start(): Promise<void> {
		let cfg = this.config(this.opts.width, this.opts.height)
		let support = await VideoEncoder.isConfigSupported(cfg)
		// The probe accepts either acceleration setting; a codec with no hardware path (VP8 here) falls back to software.
		if (!support.supported && cfg.hardwareAcceleration !== 'no-preference') {
			cfg = { ...cfg, hardwareAcceleration: 'no-preference' }
			support = await VideoEncoder.isConfigSupported(cfg)
		}
		if (!support.supported) throw new Error(`bv01_${this.codec}_encoder_unsupported`)
		// Reconfigure (degrade) must reuse the acceleration that start() settled on.
		this.hw = cfg.hardwareAcceleration
		this.enc = new VideoEncoder({
			output: (chunk, meta) => this.onChunk(chunk, meta),
			error: (e) => this.opts.onError?.(e),
		})
		this.enc.configure(support.config ?? cfg)
		this.stats.hardwareAccel = String(support.config?.hardwareAcceleration ?? cfg.hardwareAcceleration)
	}

	private config(width: number, height: number): VideoEncoderConfig {
		const base = {
			codec: this.codec === 'vp8' ? BV01_VP8_CODEC_STRING : BV01_H264_CODEC_STRING,
			width,
			height,
			bitrate: this.opts.bitrate ?? 400_000,
			framerate: this.opts.framerate ?? 15,
			latencyMode: 'realtime' as const,
			hardwareAcceleration: this.hw ?? this.opts.hardwareAcceleration ?? ('prefer-hardware' as const),
		}
		return this.codec === 'vp8' ? base : { ...base, avc: { format: 'annexb' as const } }
	}

	private get codec(): Bv01Codec {
		return this.opts.codec ?? 'h264'
	}

	/** Lowers or raises the resolution. The next frame is a keyframe. */
	reconfigure(width: number, height: number): void {
		if (!this.enc) return
		const w = Math.min(width, BV01_MAX_EDGE)
		const h = Math.min(height, BV01_MAX_EDGE)
		this.enc.configure(this.config(w, h))
		// Packet headers read opts.width/height, so they follow the size actually configured. A throw above skips this.
		this.opts.width = w
		this.opts.height = h
		this.forceNext = true
	}

	/** Forces the next frame to be a keyframe (PLI answer). The caller applies the 1000 ms limit. */
	requestKeyframe(): void {
		this.forceNext = true
	}

	/** The frame timestamp (microseconds) carries the capture time; it comes back on the encoded chunk. */
	encode(frame: VideoFrame): void {
		if (!this.enc) return
		const interval = Math.max(1, Math.round((this.opts.framerate ?? 15) * (this.opts.keyframeIntervalS ?? 2)))
		const key = this.forceNext || this.encodedSinceKey + 1 >= interval || this.stats.frames === 0
		this.forceNext = false
		this.encodedSinceKey = key ? 0 : this.encodedSinceKey + 1
		this.enc.encode(frame, { keyFrame: key })
		this.stats.frames += 1
	}

	private onChunk(chunk: EncodedVideoChunk, _meta: EncodedVideoChunkMetadata | undefined): void {
		const payload = new Uint8Array(chunk.byteLength)
		chunk.copyTo(payload)
		const key = chunk.type === 'key'
		this.stats.chunks += 1
		if (key) this.stats.keyframes += 1
		const plan = planFragCnt(payload.length, this.opts.maxFrag)
		if (plan === null) {
			this.stats.oversize += 1
			this.opts.onOversize?.(payload.length)
			return
		}
		this.frameId = (this.frameId + 1) >>> 0
		// H.264 keys carry SPS+PPS inline (config bit). VP8 keys carry their own metadata in the frame, so the bit is set on keys.
		const configured = this.codec === 'vp8' ? key : key && h264HasInlineConfig(payload)
		const flags = (key ? BV01_FLAG_KEY : 0) | (configured ? BV01_FLAG_CONFIG : 0)
		const packets = buildBv01Packets({
			codec: this.codec === 'vp8' ? BV01_CODEC_VP8 : BV01_CODEC_H264,
			flags,
			width: this.opts.width,
			height: this.opts.height,
			frameId: this.frameId,
			captureMs: Math.round(chunk.timestamp / 1000),
			payload,
			fragCnt: plan,
		})
		this.stats.packets += packets.length
		if (this.opts.onFrame) {
			this.opts.onFrame(packets, key)
			return
		}
		for (const p of packets) this.opts.onPacket(p)
	}

	/** Waits until every queued frame has produced its packets. */
	async flush(): Promise<void> {
		await this.enc?.flush()
	}

	close(): void {
		try { this.enc?.close() } catch { /* already closed */ }
		this.enc = undefined
	}
}

/**
 * Codec string (avc1.PPCCLL) from the first SPS of an Annex B access unit: profile_idc, constraint byte and
 * level_idc are the three bytes after the NAL header. Returns null when there is no SPS or the SPS NAL is
 * shorter than those three bytes (the NAL ends at the next start code, not at the end of the buffer).
 */
export function h264CodecStringFromSps(annexB: Uint8Array): string | null {
	const hex = (n: number) => n.toString(16).padStart(2, '0')
	const len = annexB.length
	const startCodeAt = (j: number): number => {
		if (j + 2 < len && annexB[j] === 0 && annexB[j + 1] === 0 && annexB[j + 2] === 1) return 3
		if (j + 3 < len && annexB[j] === 0 && annexB[j + 1] === 0 && annexB[j + 2] === 0 && annexB[j + 3] === 1) return 4
		return 0
	}
	for (let i = 0; i < len; i++) {
		const sc = startCodeAt(i)
		if (sc === 0) continue
		const nal = i + sc
		if (nal >= len) return null
		if ((annexB[nal] & 0x1f) !== 7) { i = nal - 1; continue }
		let end = len
		for (let j = nal + 1; j < len; j++) {
			if (startCodeAt(j) !== 0) { end = j; break }
		}
		if (end - nal < 4) return null
		return `avc1.${hex(annexB[nal + 1])}${hex(annexB[nal + 2])}${hex(annexB[nal + 3])}`
	}
	return null
}

/** Decoder hooks. The page maps them to PLI and to the BJP2 fallback (§3A.3, §3A.4). */
export type Bv01DecoderHooks = {
	/** A frame was not decoded because a key frame is awaited (no SPS, refused config, or a delta before any key). */
	onNeedKey?: () => void
	/** The configuration was refused for this many key frames in a row: the caller falls back to BJP2. */
	onUnsupported?: () => void
	/** Negative-control seam only: false pins the H.264 string to avc1.42e01e. Default: from the SPS. */
	dynamicCodec?: boolean
}

const UNSUPPORTED_FALLBACK_RUN = 3

/**
 * BV01 decoder (H.264 or VP8). Completed frames in, VideoFrame out; the caller draws and closes each VideoFrame.
 * H.264: each key frame carries its own codec string, read from its SPS (avc1.PPCCLL). The decoder is configured
 * with that string; a key frame whose string differs reconfigures the decoder, and deltas are fed only after a key
 * frame that was configured. A key frame without a usable SPS, or with a string the browser refuses, is not
 * decoded. Decode calls are serialized (push order is kept).
 */
export class Bv01Decoder {
	private dec: VideoDecoder | undefined
	private waitingKey = true
	private configured: string | undefined
	private unsupportedRun = 0
	private chain: Promise<void> = Promise.resolve()
	private vp8Config: VideoDecoderConfig | undefined
	stats = { decoded: 0, skippedNoKey: 0, skippedCodec: 0, noSps: 0, unsupported: 0, reconfigured: 0, errors: 0 }

	constructor(
		private readonly onFrame: (frame: VideoFrame, captureMs: number) => void,
		private readonly onError?: (e: unknown) => void,
		private readonly codec: Bv01Codec = 'h264',
		private readonly hooks: Bv01DecoderHooks = {},
	) {}

	async start(): Promise<void> {
		if (this.codec === 'vp8') {
			const cfg: VideoDecoderConfig = { codec: BV01_VP8_CODEC_STRING, optimizeForLatency: true }
			const support = await VideoDecoder.isConfigSupported(cfg)
			if (!support.supported) throw new Error('bv01_vp8_decoder_unsupported')
			this.vp8Config = support.config ?? cfg
		}
		this.makeDecoder()
	}

	private makeDecoder(): VideoDecoder {
		const dec = new VideoDecoder({
			output: (frame) => {
				this.stats.decoded += 1
				this.onFrame(frame, Math.round(Number(frame.timestamp) / 1000))
			},
			error: (e) => {
				this.stats.errors += 1
				this.waitingKey = true
				this.configured = undefined
				// The browser closes a decoder after an error: a new one is built at the next configured key frame.
				this.dec = undefined
				this.onError?.(e)
				this.hooks.onNeedKey?.()
			},
		})
		this.dec = dec
		return dec
	}

	/** True while a key frame is awaited before anything can be decoded. */
	needsKeyframe(): boolean {
		return this.waitingKey
	}

	push(frame: Bv01Completed): void {
		this.chain = this.chain.then(() => this.handle(frame)).catch(() => {
			this.stats.errors += 1
			this.waitingKey = true
		})
	}

	/** Resolves when every frame pushed so far has been handled (configuration and decode calls). */
	idle(): Promise<void> {
		return this.chain
	}

	private async handle(frame: Bv01Completed): Promise<void> {
		const wantCodec = this.codec === 'vp8' ? BV01_CODEC_VP8 : BV01_CODEC_H264
		if (frame.codec !== wantCodec) {
			this.stats.skippedCodec += 1
			return
		}
		const key = (frame.flags & BV01_FLAG_KEY) !== 0
		if (key) {
			const ok = this.codec === 'vp8' ? this.configureVp8() : await this.configureH264(frame)
			if (!ok) return
		} else if (this.waitingKey || this.configured === undefined) {
			this.stats.skippedNoKey += 1
			this.hooks.onNeedKey?.()
			return
		}
		const dec = this.dec
		if (!dec) {
			this.stats.skippedNoKey += 1
			this.hooks.onNeedKey?.()
			return
		}
		this.waitingKey = false
		try {
			dec.decode(new EncodedVideoChunk({
				type: key ? 'key' : 'delta',
				timestamp: frame.captureMs * 1000,
				data: frame.payload,
			}))
		} catch {
			this.stats.errors += 1
			this.waitingKey = true
			this.hooks.onNeedKey?.()
		}
	}

	private configureVp8(): boolean {
		if (!this.vp8Config) return false
		if (this.configured === BV01_VP8_CODEC_STRING && this.dec) return true
		const dec = this.dec ?? this.makeDecoder()
		dec.configure(this.vp8Config)
		this.configured = BV01_VP8_CODEC_STRING
		return true
	}

	private async configureH264(frame: Bv01Completed): Promise<boolean> {
		const hasConfig = (frame.flags & BV01_FLAG_CONFIG) !== 0
		const cs = this.hooks.dynamicCodec === false
			? BV01_H264_CODEC_STRING
			: (hasConfig ? h264CodecStringFromSps(frame.payload) : null)
		if (!cs) {
			this.stats.noSps += 1
			this.waitingKey = true
			this.hooks.onNeedKey?.()
			return false
		}
		if (cs === this.configured && this.dec) return true
		const cfg: VideoDecoderConfig = { codec: cs, optimizeForLatency: true }
		let supported = false
		try {
			supported = (await VideoDecoder.isConfigSupported(cfg)).supported === true
		} catch {
			supported = false
		}
		if (!supported) {
			this.stats.unsupported += 1
			this.unsupportedRun += 1
			this.waitingKey = true
			this.hooks.onNeedKey?.()
			if (this.unsupportedRun >= UNSUPPORTED_FALLBACK_RUN) this.hooks.onUnsupported?.()
			return false
		}
		this.unsupportedRun = 0
		const dec = this.dec ?? this.makeDecoder()
		dec.configure(cfg)
		if (this.configured !== undefined) this.stats.reconfigured += 1
		this.configured = cs
		return true
	}

	/** Waits until every queued chunk has been output. */
	async flush(): Promise<void> {
		await this.chain
		await this.dec?.flush()
	}

	close(): void {
		try { this.dec?.close() } catch { /* already closed */ }
		this.dec = undefined
		this.configured = undefined
	}
}

/** Backward-compatible name for the H.264 decoder. */
export const Bv01H264Decoder = Bv01Decoder

/** Codec-neutral name for the encoder (H.264 first, VP8 second; see Bv01EncoderOptions.codec). */
export const Bv01Encoder = Bv01H264Encoder
