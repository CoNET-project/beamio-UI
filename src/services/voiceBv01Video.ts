/**
 * Page-side BV01 video path (CONTRACT-V4 §3A.2–§3A.4). Framing, reassembly, PLI limits and negotiation come from the
 * chat SDK; this module owns the page lifecycle: local caps declaration, uplink (encoder, in-flight bound, degrade
 * ladder, PLI answer) and downlink (reassembly, decode, picture callback, PLI request).
 * The Worker is not changed: packets are ordinary kind=1 video frames, and caps values come from the page as before.
 */
import {
	Bv01Reassembler,
	PliRateLimiter,
	negotiateVideoCaps,
	type CapsSide,
} from '../../vendor/conet-chat-sdk/dist/voice-bv01.js'
import {
	Bv01Encoder,
	Bv01Decoder,
	probeBv01Codecs,
	type Bv01Codec,
	type Bv01ProbeResult,
} from '../../vendor/conet-chat-sdk/dist/voice-bv01-codec.js'

/**
 * Wiring switch. The local caps declare video:3 and h264/vp8 only when this is true AND the codec probe passes
 * (encode and decode). Otherwise the page keeps declaring video:2 with bjp2 only, and the BJP2 path stays as it was.
 */
export const VOICE_BV01_WIRED = true

/** Frame size ladder (long edge 640 → 480 → 320 × 240), CONTRACT-V4 §3A.2 degrade rule. */
export const BV01_SIZE_LADDER: ReadonlyArray<readonly [number, number]> = [[640, 480], [480, 360], [320, 240]]
/** Packets in flight before a whole frame is dropped instead of queued (common brief: 2 → up to 4). */
export const BV01_MAX_IN_FLIGHT = 4
/** Consecutive dropped frames that count as sustained congestion (about one second at 15 fps). */
export const BV01_CONGESTION_DROPS = 15

export type LocalVideoCaps = { video: number; codecs: string[] }

const BJP2_ONLY: LocalVideoCaps = { video: 2, codecs: ['bjp2'] }

/**
 * The caps this page declares. video:3 and h264/vp8 are declared only when the path is wired and the probe passed.
 * Codec order is preference order: h264, vp8, then bjp2 (the transitional codec).
 */
let fallbackActive = false

/** Set when the uplink gave up (encoder error, or oversize at the smallest size): caps return to BJP2-only. */
export function setBv01Fallback(on: boolean): void {
	fallbackActive = on
}

export function localVideoCapsFrom(probe: Pick<Bv01ProbeResult, 'h264' | 'vp8'> | null, wired: boolean = VOICE_BV01_WIRED): LocalVideoCaps {
	if (!wired || !probe || fallbackActive) return { ...BJP2_ONLY, codecs: [...BJP2_ONLY.codecs] }
	const codecs: string[] = []
	if (probe.h264) codecs.push('h264')
	if (probe.vp8) codecs.push('vp8')
	if (codecs.length === 0) return { ...BJP2_ONLY, codecs: [...BJP2_ONLY.codecs] }
	return { video: 3, codecs: [...codecs, 'bjp2'] }
}

let probePromise: Promise<Bv01ProbeResult | null> | undefined
let probeResult: Bv01ProbeResult | null = null

/** Starts the codec probe once. Until it finishes, the declared caps stay BJP2-only. */
export function startBv01Probe(): Promise<Bv01ProbeResult | null> {
	if (!probePromise) {
		probePromise = probeBv01Codecs(640, 480)
			.then((r) => { probeResult = r; return r })
			.catch(() => { probeResult = null; return null })
	}
	return probePromise
}

/** Caps this page declares right now (BJP2-only until the probe has finished). */
export function currentLocalVideoCaps(): LocalVideoCaps {
	return localVideoCapsFrom(probeResult)
}

/** Codec the local side would send when the peer declares `remote` (null = peer caps not yet received). */
export function negotiateVideoSend(local: LocalVideoCaps, remote: { video: number; codecs: readonly string[]; videoMaxFrag?: number; videoMaxEdge?: number } | null): 'h264' | 'vp8' | 'bjp2' | null {
	const localSide: CapsSide = {
		video: local.video,
		videoCodecs: local.codecs.map((codec) => ({ codec })),
		audioCodecs: [{ codec: 'bpcm' }],
	}
	const remoteSide: CapsSide | null = remote
		? {
			video: remote.video,
			videoCodecs: remote.codecs.map((codec) => ({ codec })),
			videoMaxFrag: remote.videoMaxFrag,
			videoMaxEdge: remote.videoMaxEdge,
			audioCodecs: [{ codec: 'bpcm' }],
		}
		: null
	const r = negotiateVideoCaps(localSide, remoteSide)
	const v = r?.videoSend ?? null
	return v === 'h264' || v === 'vp8' || v === 'bjp2' ? v : null
}

/** True when the plaintext of a kind=1 frame is a BV01 packet (magic check only). */
export const isBv01Plain = (bytes: Uint8Array): boolean =>
	bytes.length >= 4 && bytes[0] === 0x42 && bytes[1] === 0x56 && bytes[2] === 0x30 && bytes[3] === 0x31 // BV01

export type UplinkEncoder = {
	start(): Promise<void>
	encode(frame: VideoFrame): void
	requestKeyframe(): void
	reconfigure(width: number, height: number): void
	flush(): Promise<void>
	close(): void
	stats: { frames: number; chunks: number; keyframes: number; packets: number; oversize: number; hardwareAccel: string }
}

export type UplinkOptions = {
	codec: Bv01Codec
	/** Sends one BV01 packet as one kind=1 frame; resolves true when accepted by the transport. */
	send: (packet: Uint8Array) => Promise<boolean>
	/** Called once when the uplink gives up (encoder error or oversize at the smallest size): caps must fall back to BJP2. */
	onFallback: (reason: string) => void
	maxFragForPacket?: number
	/** Test seam: a smaller packet budget than BV01 allows, to exercise the degrade ladder on a real encoder. */
	packetBudgetBytes?: number
	createEncoder?: (opts: ConstructorParameters<typeof Bv01Encoder>[0]) => UplinkEncoder
	now?: () => number
}

/**
 * Uplink for one call. submit() never waits: a frame that does not fit in the in-flight bound is dropped whole,
 * so a slow path cannot queue video ahead of audio (audio is not routed through this class).
 */
export class Bv01VideoUplink {
	private enc: UplinkEncoder | undefined
	private inFlight = 0
	private sizeIndex = 0
	private consecutiveDrops = 0
	private readonly pli = new PliRateLimiter()
	readonly stats = { submitted: 0, sent: 0, droppedBusy: 0, droppedOversize: 0, degrades: 0, pliForced: 0, pliIgnored: 0, sendFail: 0 }
	private stopped = false

	constructor(private readonly opts: UplinkOptions) {}

	get size(): readonly [number, number] {
		return BV01_SIZE_LADDER[this.sizeIndex]
	}

	get inFlightPackets(): number {
		return this.inFlight
	}

	async start(): Promise<void> {
		const [w, h] = this.size
		const make = this.opts.createEncoder ?? ((o) => new Bv01Encoder(o) as unknown as UplinkEncoder)
		this.enc = make({
			codec: this.opts.codec,
			width: w,
			height: h,
			maxFrag: this.opts.maxFragForPacket ?? 4,
			bitrate: 400_000,
			framerate: 15,
			keyframeIntervalS: 2,
			hardwareAcceleration: 'prefer-hardware',
			onFrame: (packets, key) => this.onFrame(packets, key),
			onPacket: () => { /* onFrame is used */ },
			onOversize: () => this.onOversize(),
			onError: () => this.fallback('encoder_error'),
		} as ConstructorParameters<typeof Bv01Encoder>[0])
		await this.enc.start()
	}

	/** Encodes one frame. The caller draws the frame at `size` and sets timestamp = captureMs × 1000. */
	submit(frame: VideoFrame): boolean {
		if (this.stopped || !this.enc) { frame.close(); return false }
		this.stats.submitted += 1
		this.enc.encode(frame)
		frame.close()
		return true
	}

	/** Answers a peer's PLI: forces one key frame, at most one per 1000 ms. */
	onPli(now: number = (this.opts.now ?? Date.now)()): boolean {
		if (!this.pli.forceKeyframe(now)) { this.stats.pliIgnored += 1; return false }
		this.stats.pliForced += 1
		this.enc?.requestKeyframe()
		return true
	}

	stop(): void {
		this.stopped = true
		try { this.enc?.close() } catch { /* already closed */ }
		this.enc = undefined
	}

	private onFrame(packets: Uint8Array[], _key: boolean): void {
		if (this.stopped) return
		const budget = this.opts.packetBudgetBytes
		if (budget !== undefined && packets.some((p) => p.length > budget)) {
			// Test seam: treat as oversize at this size.
			this.onOversize()
			return
		}
		if (this.inFlight + packets.length > BV01_MAX_IN_FLIGHT) {
			this.stats.droppedBusy += 1
			this.consecutiveDrops += 1
			// The receiver lost a reference: the next frame must be a key frame to resync.
			this.enc?.requestKeyframe()
			if (this.consecutiveDrops >= BV01_CONGESTION_DROPS) this.stepDown('congestion')
			return
		}
		this.consecutiveDrops = 0
		for (const p of packets) {
			this.inFlight += 1
			this.opts.send(p).then((ok) => {
				this.inFlight -= 1
				if (ok) this.stats.sent += 1
				else this.stats.sendFail += 1
			}, () => {
				this.inFlight -= 1
				this.stats.sendFail += 1
			})
		}
	}

	private onOversize(): void {
		this.stats.droppedOversize += 1
		this.stepDown('oversize')
	}

	/** One rung down the ladder (640 → 480 → 320 × 240). At the bottom, oversize means fallback to BJP2. */
	private stepDown(reason: string): void {
		if (this.sizeIndex + 1 < BV01_SIZE_LADDER.length) {
			this.sizeIndex += 1
			this.stats.degrades += 1
			const [w, h] = this.size
			this.enc?.reconfigure(w, h)
			this.consecutiveDrops = 0
			return
		}
		if (reason === 'oversize') this.fallback('oversize_at_smallest')
	}

	private fallback(reason: string): void {
		if (this.stopped) return
		this.stop()
		this.opts.onFallback(reason)
	}
}

export type DownlinkOptions = {
	codec: Bv01Codec
	/** Called with each decoded picture as JPEG bytes (drawn by the existing picture element). */
	onPicture: (jpeg: Uint8Array, captureMs: number, width: number, height: number, frameId: number) => void
	/** Sends a voice_video_pli_v1 request to the peer. */
	sendPli: () => void
	/** The H.264 configuration was refused for several key frames in a row: caller falls back to BJP2 (§3A.4). */
	onUnsupported?: () => void
	now?: () => number
	createDecoder?: (
		onFrame: (frame: VideoFrame, captureMs: number) => void,
		hooks: { onNeedKey: () => void; onUnsupported: () => void },
	) => { start(): Promise<void>; push(c: unknown): void; needsKeyframe(): boolean; flush(): Promise<void>; close(): void }
}

/** Downlink for one call: BV01 packets in, JPEG pictures out. Requests a keyframe on a gap or while waiting for one. */
export class Bv01VideoDownlink {
	private readonly reasm = new Bv01Reassembler()
	private readonly pli = new PliRateLimiter()
	private dec: { start(): Promise<void>; push(c: unknown): void; needsKeyframe(): boolean; flush(): Promise<void>; close(): void } | undefined
	private ready = false
	private canvas: OffscreenCanvas | HTMLCanvasElement | undefined
	readonly stats = { packets: 0, invalid: 0, gaps: 0, frames: 0, pliSent: 0, pliSuppressed: 0 }
	private readonly now: () => number

	constructor(private readonly opts: DownlinkOptions) {
		this.now = opts.now ?? Date.now
	}

	async start(): Promise<void> {
		const onFrame = (frame: VideoFrame, captureMs: number) => { void this.draw(frame, captureMs) }
		// A frame that cannot be decoded (no usable SPS, refused config, delta before a key) asks for a key frame.
		const hooks = {
			onNeedKey: () => this.requestPli(this.now()),
			onUnsupported: () => this.opts.onUnsupported?.(),
		}
		this.dec = this.opts.createDecoder
			? this.opts.createDecoder(onFrame, hooks)
			: new Bv01Decoder((f, c) => onFrame(f, c), undefined, this.opts.codec, hooks)
		await this.dec.start()
		this.ready = true
	}

	/** One kind=1 plaintext (BV01 packet). One call has one peer, so the reassembler key is fixed. */
	push(bytes: Uint8Array, at: number = this.now()): void {
		this.stats.packets += 1
		const out = this.reasm.push(bytes, { callId: 'call', direction: 'peer', at })
		for (const g of out.gaps) {
			if (g.reason === 'invalid_frag') { this.stats.invalid += 1; continue }
			this.stats.gaps += 1
			this.requestPli(at)
		}
		for (const c of out.completed) {
			this.stats.frames += 1
			if (this.ready) this.dec?.push(c)
		}
	}

	/** Decoder counters (decoded, reconfigured, noSps, unsupported, ...). Diagnostics only. */
	decoderStats(): Record<string, number> | null {
		const st = (this.dec as unknown as { stats?: Record<string, number> } | undefined)?.stats
		return st ? { ...st } : null
	}

	private requestPli(at: number): void {
		if (!this.pli.acceptRecv(at)) { this.stats.pliSuppressed += 1; return }
		this.stats.pliSent += 1
		this.opts.sendPli()
	}

	private async draw(frame: VideoFrame, captureMs: number): Promise<void> {
		try {
			const w = frame.displayWidth
			const h = frame.displayHeight
			if (!this.canvas) {
				this.canvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(w, h) : document.createElement('canvas')
			}
			const c = this.canvas as OffscreenCanvas & HTMLCanvasElement
			if (c.width !== w || c.height !== h) { c.width = w; c.height = h }
			const ctx = c.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null
			if (!ctx) return
			ctx.drawImage(frame as unknown as CanvasImageSource, 0, 0, w, h)
			const blob: Blob | null = typeof (c as OffscreenCanvas).convertToBlob === 'function'
				? await (c as OffscreenCanvas).convertToBlob({ type: 'image/jpeg', quality: 0.8 })
				: await new Promise<Blob | null>((resolve) => (c as HTMLCanvasElement).toBlob((b) => resolve(b), 'image/jpeg', 0.8))
			if (!blob) return
			const jpeg = new Uint8Array(await blob.arrayBuffer())
			this.opts.onPicture(jpeg, captureMs, w, h, 0)
		} finally {
			frame.close()
		}
	}

	close(): void {
		try { this.dec?.close() } catch { /* already closed */ }
		this.dec = undefined
	}
}

