/**
 * BOPU v1 audio container (CONTRACT-V4 r16 §3A.1, inner plaintext kind=0).
 * Header fields are little-endian. The container layer allows pktLen 1..1275
 * and a whole packet of at most 1500 bytes. The Opus production layer caps each
 * packet at 200 bytes and discards the whole packet with countIncrement=1.
 * Sequence numbers are the receiver's job and are not handled here.
 */

export const BOPU_MAGIC = [0x42, 0x4f, 0x50, 0x55] as const
export const BOPU_VERSION = 1
export const BOPU_HEADER_BYTES = 12
export const BOPU_SAMPLE_RATE_HZ = 48000
export const BOPU_FLAG_FEC = 0x01
export const BOPU_CONTAINER_MAX_PACKET_BYTES = 1275
export const BOPU_CONTAINER_MAX_WHOLE_BYTES = 1500
export const BOPU_PRODUCTION_MAX_PACKET_BYTES = 200
export const BOPU_FRAME_MS_ALLOWED = [20, 40, 60] as const
export const BOPU_FRAME_COUNT_MAX = 3
export const BOPU_DEFAULT_FRAME_MS = 60

export type BopuRejectReason =
	| 'too_short'
	| 'too_long'
	| 'bad_magic'
	| 'bad_version'
	| 'reserved_flags'
	| 'bad_frame_ms'
	| 'bad_frame_count'
	| 'frame_budget'
	| 'bad_sample_rate'
	| 'bad_packet_length'
	| 'truncated'
	| 'trailing_bytes'
	| 'production_packet_over_200'

export type BopuDecodeResult =
	| { ok: true; flags: number; frameMs: number; frameCount: number; packets: Uint8Array[] }
	| { ok: false; reason: BopuRejectReason; countIncrement: 0 | 1 }

export type BopuEncodeOptions = {
	frameMs?: number
	flags?: number
	/** When true the encoder also enforces the Opus production cap of 200 bytes per packet. */
	production?: boolean
}

function isFrameMsAllowed(ms: number): boolean {
	return (BOPU_FRAME_MS_ALLOWED as readonly number[]).includes(ms)
}

/** Encodes one BOPU v1 container from already-encoded Opus packets. Throws on invalid input. */
export function encodeBopuV1(packets: readonly Uint8Array[], options: BopuEncodeOptions = {}): Uint8Array {
	const frameMs = options.frameMs ?? BOPU_DEFAULT_FRAME_MS
	// Production path always runs in-band FEC, so bit0 is set on every packet (r2 ruling, 2026-12-15).
	const flags = (options.flags ?? 0) | (options.production ? BOPU_FLAG_FEC : 0)
	if (!isFrameMsAllowed(frameMs)) throw new Error('bopu_bad_frame_ms')
	const frameCount = packets.length
	if (frameCount < 1 || frameCount > BOPU_FRAME_COUNT_MAX) throw new Error('bopu_bad_frame_count')
	if (frameMs * frameCount > 60) throw new Error('bopu_frame_budget')
	if ((flags & ~BOPU_FLAG_FEC) !== 0) throw new Error('bopu_reserved_flags')
	let total = BOPU_HEADER_BYTES
	for (const p of packets) {
		if (p.length < 1 || p.length > BOPU_CONTAINER_MAX_PACKET_BYTES) throw new Error('bopu_bad_packet_length')
		if (options.production && p.length > BOPU_PRODUCTION_MAX_PACKET_BYTES) throw new Error('bopu_production_packet_over_200')
		total += 2 + p.length
	}
	if (total > BOPU_CONTAINER_MAX_WHOLE_BYTES) throw new Error('bopu_too_long')
	const out = new Uint8Array(total)
	out.set(BOPU_MAGIC, 0)
	out[4] = BOPU_VERSION
	out[5] = flags
	out[6] = frameMs
	out[7] = frameCount
	const view = new DataView(out.buffer)
	view.setUint32(8, BOPU_SAMPLE_RATE_HZ, true)
	let offset = BOPU_HEADER_BYTES
	for (const p of packets) {
		view.setUint16(offset, p.length, true)
		out.set(p, offset + 2)
		offset += 2 + p.length
	}
	return out
}

/**
 * Decodes one BOPU v1 container. Any container-level fault rejects the whole packet
 * (countIncrement 0, the seq is not advanced). A production-cap violation rejects the
 * whole packet with countIncrement 1 (§3A.1 r15). Pass productionLayer=true on the
 * negotiated Opus path.
 */
export function decodeBopuV1(buf: Uint8Array, productionLayer = false): BopuDecodeResult {
	const fail = (reason: BopuRejectReason, countIncrement: 0 | 1 = 0): BopuDecodeResult => ({ ok: false, reason, countIncrement })
	if (buf.length > BOPU_CONTAINER_MAX_WHOLE_BYTES) return fail('too_long')
	if (buf.length < BOPU_HEADER_BYTES) return fail('too_short')
	for (let i = 0; i < 4; i++) if (buf[i] !== BOPU_MAGIC[i]) return fail('bad_magic')
	if (buf[4] !== BOPU_VERSION) return fail('bad_version')
	const flags = buf[5]
	if ((flags & ~BOPU_FLAG_FEC) !== 0) return fail('reserved_flags')
	const frameMs = buf[6]
	if (!isFrameMsAllowed(frameMs)) return fail('bad_frame_ms')
	const frameCount = buf[7]
	if (frameCount < 1 || frameCount > BOPU_FRAME_COUNT_MAX) return fail('bad_frame_count')
	if (frameMs * frameCount > 60) return fail('frame_budget')
	const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
	if (view.getUint32(8, true) !== BOPU_SAMPLE_RATE_HZ) return fail('bad_sample_rate')
	const packets: Uint8Array[] = []
	let offset = BOPU_HEADER_BYTES
	for (let i = 0; i < frameCount; i++) {
		if (offset + 2 > buf.length) return fail('truncated')
		const pktLen = view.getUint16(offset, true)
		if (pktLen < 1 || pktLen > BOPU_CONTAINER_MAX_PACKET_BYTES) return fail('bad_packet_length')
		if (offset + 2 + pktLen > buf.length) return fail('truncated')
		packets.push(buf.slice(offset + 2, offset + 2 + pktLen))
		offset += 2 + pktLen
	}
	if (offset !== buf.length) return fail('trailing_bytes')
	if (productionLayer) {
		for (const p of packets) {
			if (p.length > BOPU_PRODUCTION_MAX_PACKET_BYTES) return fail('production_packet_over_200', 1)
		}
	}
	return { ok: true, flags, frameMs, frameCount, packets }
}
