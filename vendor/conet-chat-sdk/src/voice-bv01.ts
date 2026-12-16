/**
 * BV01 video inner frame (CONTRACT-V4 §3A.2), caps negotiation (§3A.4) and PLI rate limit (§3A.3 D5).
 * Header fields are little-endian. Pure functions and a reassembler; no WebCodecs here (see voice-bv01-codec.ts).
 * Whole packet (24-byte header + fragment) at most 8904 bytes; fragment payload 1..8880 bytes; at most 4 fragments.
 */

export const BV01_MAGIC = [0x42, 0x56, 0x30, 0x31] as const // BV01
export const BV01_HEADER_BYTES = 24
export const BV01_MAX_FRAG_PAYLOAD = 8880
export const BV01_MAX_PACKET = 8904
export const BV01_MAX_FRAME_PAYLOAD = 35520
export const BV01_MAX_FRAGS = 4
export const BV01_MAX_EDGE = 1920
export const BV01_REASSEMBLY_TIMEOUT_MS = 350
export const BV01_KEEP_LAST_INCOMPLETE = 3
export const PLI_MIN_INTERVAL_MS = 1000
export const BV01_CODEC_H264 = 1
export const BV01_CODEC_VP8 = 2
export const BV01_FLAG_KEY = 0x01
export const BV01_FLAG_CONFIG = 0x02

export type Bv01Check = { ok: true } | { ok: false; reason: string }

export type Bv01Header = {
	codec: number
	flags: number
	fragIdx: number
	fragCnt: number
	width: number
	height: number
	frameId: number
	captureMs: number
}

const isBv01Magic = (b: Uint8Array): boolean =>
	b[0] === BV01_MAGIC[0] && b[1] === BV01_MAGIC[1] && b[2] === BV01_MAGIC[2] && b[3] === BV01_MAGIC[3]

/** Validates one BV01 packet. Returns the first failing rule (reason strings match the contract vectors). */
export function validateBv01(b: Uint8Array): Bv01Check {
	if (b.length < BV01_HEADER_BYTES) return { ok: false, reason: 'too_short' }
	if (b.length > BV01_MAX_PACKET) return { ok: false, reason: 'oversize' }
	if (!isBv01Magic(b)) return { ok: false, reason: 'bad_magic' }
	if (b[4] !== BV01_CODEC_H264 && b[4] !== BV01_CODEC_VP8) return { ok: false, reason: 'bad_codec' }
	if ((b[5] & 0xfc) !== 0) return { ok: false, reason: 'reserved_flags' }
	const fragIdx = b[6]
	const fragCnt = b[7]
	if (fragCnt < 1 || fragCnt > BV01_MAX_FRAGS) return { ok: false, reason: 'bad_frag_cnt' }
	if (fragIdx >= fragCnt) return { ok: false, reason: 'frag_idx_oob' }
	const dv = new DataView(b.buffer, b.byteOffset, b.byteLength)
	const width = dv.getUint16(8, true)
	const height = dv.getUint16(10, true)
	if (width < 1 || width > BV01_MAX_EDGE) return { ok: false, reason: 'bad_width' }
	if (height < 1 || height > BV01_MAX_EDGE) return { ok: false, reason: 'bad_height' }
	const fragLen = b.length - BV01_HEADER_BYTES
	if (fragLen < 1 || fragLen > BV01_MAX_FRAG_PAYLOAD) return { ok: false, reason: 'bad_frag_len' }
	return { ok: true }
}

/** Parses the header of a packet that already passed validateBv01. */
export function parseBv01Header(b: Uint8Array): Bv01Header {
	const dv = new DataView(b.buffer, b.byteOffset, b.byteLength)
	return {
		codec: b[4],
		flags: b[5],
		fragIdx: b[6],
		fragCnt: b[7],
		width: dv.getUint16(8, true),
		height: dv.getUint16(10, true),
		frameId: dv.getUint32(12, true),
		captureMs: Number(dv.getBigUint64(16, true)),
	}
}

export type Bv01BuildInput = {
	codec: number
	flags: number
	width: number
	height: number
	frameId: number
	captureMs: number
	payload: Uint8Array
	fragCnt: number
}

/**
 * Splits one encoded frame into fragCnt BV01 packets (sizes as even as possible, last one may be shorter).
 * Throws when the frame does not fit: payload above 35520 bytes, fragCnt outside 1..4, or a fragment above 8880 bytes.
 */
export function buildBv01Packets(input: Bv01BuildInput): Uint8Array[] {
	const { fragCnt, payload } = input
	if (!Number.isInteger(fragCnt) || fragCnt < 1 || fragCnt > BV01_MAX_FRAGS) throw new Error('bv01_bad_frag_cnt')
	if (payload.length < fragCnt) throw new Error('bv01_payload_too_small')
	if (payload.length > BV01_MAX_FRAME_PAYLOAD) throw new Error('bv01_frame_too_large')
	const base = Math.floor(payload.length / fragCnt)
	const extra = payload.length % fragCnt
	const packets: Uint8Array[] = []
	let offset = 0
	for (let i = 0; i < fragCnt; i++) {
		const len = base + (i < extra ? 1 : 0)
		if (len < 1 || len > BV01_MAX_FRAG_PAYLOAD) throw new Error('bv01_frag_len')
		const out = new Uint8Array(BV01_HEADER_BYTES + len)
		const dv = new DataView(out.buffer)
		out.set(BV01_MAGIC, 0)
		out[4] = input.codec
		out[5] = input.flags
		out[6] = i
		out[7] = fragCnt
		dv.setUint16(8, input.width, true)
		dv.setUint16(10, input.height, true)
		dv.setUint32(12, input.frameId >>> 0, true)
		dv.setBigUint64(16, BigInt(Math.trunc(input.captureMs)), true)
		out.set(payload.subarray(offset, offset + len), BV01_HEADER_BYTES)
		packets.push(out)
		offset += len
	}
	return packets
}

/** Smallest fragment count (1..maxFrag) that fits the payload, or null when even maxFrag does not fit. */
export function planFragCnt(payloadLength: number, maxFrag: number = BV01_MAX_FRAGS): number | null {
	const cap = Math.min(BV01_MAX_FRAGS, Math.max(1, Math.trunc(maxFrag)))
	if (payloadLength > BV01_MAX_FRAME_PAYLOAD) return null
	for (let n = 1; n <= cap; n++) {
		if (Math.ceil(payloadLength / n) <= BV01_MAX_FRAG_PAYLOAD) return n
	}
	return null
}

export type Bv01Completed = {
	callId: string
	direction: string
	frameId: number
	codec: number
	width: number
	height: number
	flags: number
	captureMs: number
	payload: Uint8Array
}

export type Bv01GapReason = 'invalid_frag' | 'conflict_drop' | 'evicted_incomplete' | 'timeout_350ms'
export type Bv01Gap = { frameId: number; reason: Bv01GapReason; detail?: string }

type Pending = {
	key: string
	frameId: number
	firstAt: number
	fragCnt: number
	header: string
	slots: Map<number, Uint8Array>
}

const headerKey = (b: Uint8Array): string => {
	const h = parseBv01Header(b)
	return `${h.codec}|${h.fragCnt}|${h.width}|${h.height}|${h.captureMs}`
}

/**
 * Streaming reassembler (§3A.2). Key is (callId, direction, frameId). Completed frames leave the keep-last order at once.
 * Callers pass the arrival time; sweep(now) expires frames older than 350 ms.
 */
export class Bv01Reassembler {
	private readonly frames = new Map<string, Pending>()
	private readonly order: string[] = []

	constructor(
		private readonly timeoutMs: number = BV01_REASSEMBLY_TIMEOUT_MS,
		private readonly keepLast: number = BV01_KEEP_LAST_INCOMPLETE,
	) {}

	/** Expires incomplete frames whose first fragment arrived more than timeoutMs before now. */
	sweep(now: number): Bv01Gap[] {
		const gaps: Bv01Gap[] = []
		for (const [key, p] of [...this.frames]) {
			if (now - p.firstAt > this.timeoutMs) {
				gaps.push({ frameId: p.frameId, reason: 'timeout_350ms' })
				this.drop(key)
			}
		}
		return gaps
	}

	/** Accepts one packet. Returns completed frames and any gaps it caused. */
	push(
		bytes: Uint8Array,
		ctx: { callId: string; direction: string; at: number },
	): { completed: Bv01Completed[]; gaps: Bv01Gap[] } {
		const completed: Bv01Completed[] = []
		const gaps = this.sweep(ctx.at)
		const v = validateBv01(bytes)
		if (!v.ok) {
			gaps.push({ frameId: parseFrameIdLoose(bytes), reason: 'invalid_frag', detail: v.reason })
			return { completed, gaps }
		}
		const h = parseBv01Header(bytes)
		const key = `${ctx.callId}|${ctx.direction}|${h.frameId}`
		let p = this.frames.get(key)
		if (!p) {
			p = { key, frameId: h.frameId, firstAt: ctx.at, fragCnt: h.fragCnt, header: headerKey(bytes), slots: new Map() }
			this.frames.set(key, p)
			this.order.push(key)
			while (this.order.length > this.keepLast) {
				const oldest = this.order[0]
				const q = this.frames.get(oldest)
				this.order.shift()
				if (q && q.slots.size < q.fragCnt) {
					this.frames.delete(oldest)
					gaps.push({ frameId: q.frameId, reason: 'evicted_incomplete' })
				}
			}
		}
		if (headerKey(bytes) !== p.header || h.fragCnt !== p.fragCnt) {
			this.drop(key)
			gaps.push({ frameId: h.frameId, reason: 'conflict_drop', detail: 'header_mismatch' })
			return { completed, gaps }
		}
		const existing = p.slots.get(h.fragIdx)
		if (existing) {
			if (bytesEqual(existing, bytes)) return { completed, gaps }
			this.drop(key)
			gaps.push({ frameId: h.frameId, reason: 'conflict_drop' })
			return { completed, gaps }
		}
		p.slots.set(h.fragIdx, bytes)
		if (p.slots.size === p.fragCnt) {
			const parts: Uint8Array[] = []
			let flags = 0
			for (let i = 0; i < p.fragCnt; i++) {
				const slot = p.slots.get(i)!
				flags |= slot[5] & (BV01_FLAG_KEY | BV01_FLAG_CONFIG)
				parts.push(slot.subarray(BV01_HEADER_BYTES))
			}
			const total = parts.reduce((n, x) => n + x.length, 0)
			const payload = new Uint8Array(total)
			let off = 0
			for (const part of parts) {
				payload.set(part, off)
				off += part.length
			}
			completed.push({
				callId: ctx.callId,
				direction: ctx.direction,
				frameId: h.frameId,
				codec: h.codec,
				width: h.width,
				height: h.height,
				flags,
				captureMs: h.captureMs,
				payload,
			})
			this.drop(key)
		}
		return { completed, gaps }
	}

	/** Incomplete frame ids still held. */
	incomplete(): number[] {
		return [...this.frames.values()].map((p) => p.frameId)
	}

	private drop(key: string): void {
		this.frames.delete(key)
		const i = this.order.indexOf(key)
		if (i >= 0) this.order.splice(i, 1)
	}
}

const parseFrameIdLoose = (b: Uint8Array): number =>
	b.length >= 16 ? new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(12, true) : 0

const bytesEqual = (a: Uint8Array, b: Uint8Array): boolean => {
	if (a.length !== b.length) return false
	for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
	return true
}

/**
 * PLI rate limit (§3A.3 D5): a receiver handles at most one PLI per 1000 ms; a sender forces at most one keyframe per 1000 ms.
 * Each method returns true when the event is acted on.
 */
export class PliRateLimiter {
	private lastRecv = Number.NEGATIVE_INFINITY
	private lastForce = Number.NEGATIVE_INFINITY

	acceptRecv(at: number): boolean {
		if (at - this.lastRecv < PLI_MIN_INTERVAL_MS) return false
		this.lastRecv = at
		return true
	}

	forceKeyframe(at: number): boolean {
		if (at - this.lastForce < PLI_MIN_INTERVAL_MS) return false
		this.lastForce = at
		return true
	}
}

/** Caps intersection (§3A.4). Locked wire: top-level integer video 2|3, audioCodecs[] and videoCodecs[] only. */
export type CapsSide = {
	audioCodecs?: ReadonlyArray<{ codec: string }>
	videoCodecs?: ReadonlyArray<{ codec: string }>
	video?: number
	videoMaxFrag?: number
	videoMaxEdge?: number
	/** Local platform without libvpx (iOS): VP8 is never offered or used. */
	noLibvpx?: boolean
}

export type NegotiationResult =
	| {
			audioSend: string | null
			videoSend: string | null
			videoMaxFrag: number
			videoMaxEdge: number
			transitional: boolean
			remoteVideoVersion?: number | null
			reason?: string
	  }
	| null

const CAPS_CODEC_SET = new Set(['opus', 'h264', 'vp8', 'bpcm', 'bjp2'])

/** Missing list: audio falls back to bpcm, video to bjp2 (§3A.3 D2 compatibility). An empty list stays empty. */
const normCodecs = (list: ReadonlyArray<{ codec: string }> | undefined, fallback: string): string[] => {
	if (list === undefined) return [fallback]
	return list
		.filter((x) => x && typeof x === 'object' && typeof x.codec === 'string')
		.map((x) => x.codec)
		.filter((c) => CAPS_CODEC_SET.has(c))
}

export function negotiateVideoCaps(local: CapsSide, remote: CapsSide | null): NegotiationResult {
	if (remote == null) {
		return {
			audioSend: 'bpcm',
			videoSend: 'bjp2',
			videoMaxFrag: local.videoMaxFrag ?? 4,
			videoMaxEdge: local.videoMaxEdge ?? 480,
			transitional: true,
			reason: 'remote_caps_null',
		}
	}
	if (typeof remote.video !== 'number' || (remote.video !== 2 && remote.video !== 3)) return null
	if (typeof local.video !== 'number' || (local.video !== 2 && local.video !== 3)) return null
	const aL = normCodecs(local.audioCodecs, 'bpcm')
	const aR = normCodecs(remote.audioCodecs, 'bpcm')
	let vL = normCodecs(local.videoCodecs, 'bjp2')
	if (local.noLibvpx) vL = vL.filter((c) => c !== 'vp8')
	const vR = normCodecs(remote.videoCodecs, 'bjp2')
	const aHit = aL.filter((c) => aR.includes(c))
	const vHit = vL.filter((c) => vR.includes(c))
	let audioSend: string | null = null
	for (const p of ['opus', 'bpcm']) if (aHit.includes(p)) { audioSend = p; break }
	if (!audioSend && aHit[0]) audioSend = aHit[0]
	let videoSend: string | null = null
	if (remote.video === 2) {
		if (vL.includes('bjp2')) videoSend = 'bjp2'
	} else {
		for (const p of ['h264', 'vp8', 'bjp2']) if (vHit.includes(p)) { videoSend = p; break }
		if (!videoSend && vHit[0]) videoSend = vHit[0]
	}
	return {
		audioSend,
		videoSend,
		videoMaxFrag: Math.min(local.videoMaxFrag ?? 4, remote.videoMaxFrag ?? 4),
		videoMaxEdge: Math.min(local.videoMaxEdge ?? 480, remote.videoMaxEdge ?? 480),
		transitional: audioSend === 'bpcm' || videoSend === 'bjp2',
		remoteVideoVersion: remote.video,
	}
}

/** True when the negotiated video send moves onto a BV01 codec, so the first frame after the switch must be a keyframe. */
export function firstKeyframeRequiredAfterNegotiate(prev: NegotiationResult, next: NegotiationResult): boolean {
	if (!next || next.videoSend == null) return false
	if (next.videoSend !== 'h264' && next.videoSend !== 'vp8') return false
	if (!prev) return true
	return prev.videoSend !== next.videoSend
}

/** NAL unit types in an Annex B byte stream (start codes 00 00 01 or 00 00 00 01). */
export function h264AnnexBNalTypes(stream: Uint8Array): number[] {
	const out: number[] = []
	for (let i = 0; i + 3 < stream.length; i++) {
		if (stream[i] === 0 && stream[i + 1] === 0 && stream[i + 2] === 1) {
			out.push(stream[i + 3] & 0x1f)
			i += 2
		}
	}
	return out
}

/** True when an Annex B access unit carries the sequence and picture parameter sets (type 7 and 8). */
export const h264HasInlineConfig = (stream: Uint8Array): boolean => {
	const t = h264AnnexBNalTypes(stream)
	return t.includes(7) && t.includes(8)
}
