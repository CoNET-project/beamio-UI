/**
 * Lazy-loaded libopus 1.6.1 WASM encode/decode wrapper (VOIP / 48 kHz / mono / 60 ms).
 * Does not wire into the call path; caps / BOPU are a later segment.
 */

import { createRequire } from 'module'
import path from 'path'

export const OPUS_APPLICATION_VOIP = 2048
export const OPUS_SAMPLE_RATE_HZ = 48000
export const OPUS_CHANNELS = 1
export const OPUS_FRAME_MS = 60
export const OPUS_FRAME_SAMPLES = 2880
export const OPUS_MAX_PACKET_BYTES = 200
export const OPUS_BITRATE_MIN_BPS = 16000
export const OPUS_BITRATE_MAX_BPS = 24000
export const OPUS_BITRATE_DEFAULT_BPS = 20000
export const OPUS_COMPLEXITY = 5
export const OPUS_PACKET_LOSS_PERC = 10
export const OPUS_INBAND_FEC = true
export const OPUS_CBR = true

/** Expected CBR packet sizes (60 ms) for locked bitrates. */
export const OPUS_CBR_PACKET_BYTES: Readonly<Record<number, number>> = {
	16000: 120,
	20000: 150,
	24000: 180,
}

export type OpusWasmEmscriptenModule = {
	HEAP8: Int8Array
	HEAP16: Int16Array
	HEAPU8: Uint8Array
	HEAP32: Int32Array
	_malloc: (n: number) => number
	_free: (p: number) => void
	_opus_wasm_encoder_create: (sr: number, ch: number, app: number, errPtr: number) => number
	_opus_wasm_encoder_destroy: (enc: number) => void
	_opus_wasm_encoder_set_bitrate: (enc: number, bps: number) => number
	_opus_wasm_encoder_set_inband_fec: (enc: number, enable: number) => number
	_opus_wasm_encoder_set_packet_loss_perc: (enc: number, perc: number) => number
	_opus_wasm_encoder_get_lookahead: (enc: number) => number
	_opus_wasm_encode: (enc: number, pcm: number, frame: number, out: number, max: number) => number
	_opus_wasm_decoder_create: (sr: number, ch: number, errPtr: number) => number
	_opus_wasm_decoder_destroy: (dec: number) => void
	_opus_wasm_decode: (
		dec: number,
		data: number,
		len: number,
		pcm: number,
		frame: number,
		decodeFec: number,
	) => number
	_opus_wasm_packet_get_nb_samples: (data: number, len: number, sr: number) => number
}

export type CreateOpusModuleFn = (arg?: Record<string, unknown>) => Promise<OpusWasmEmscriptenModule>

export function clampOpusBitrateBps(bitrateBps: number): number {
	if (!Number.isFinite(bitrateBps)) return OPUS_BITRATE_DEFAULT_BPS
	const n = Math.round(bitrateBps)
	if (n < OPUS_BITRATE_MIN_BPS) return OPUS_BITRATE_MIN_BPS
	if (n > OPUS_BITRATE_MAX_BPS) return OPUS_BITRATE_MAX_BPS
	return n
}

/** True for Node / Jest (jsdom still has window). */
function loadOpusFromFilesystem(): boolean {
	if (typeof process === 'undefined' || !process.versions?.node) return false
	if (process.env.JEST_WORKER_ID) return true
	return typeof window === 'undefined'
}

/** Directory that holds opus_wasm.{mjs,wasm} for the current runtime. */
export function resolveOpusWasmAssetDir(): string {
	if (loadOpusFromFilesystem()) {
		return path.join(process.cwd(), 'public', 'vendor', 'libopus')
	}
	const pub = (typeof process !== 'undefined' && process.env && process.env.PUBLIC_URL) || ''
	const trimmed = String(pub).replace(/\/$/, '')
	return `${trimmed}/vendor/libopus`
}

let loadPromise: Promise<OpusWasmEmscriptenModule> | null = null

export async function loadOpusWasmModule(
	opts?: { assetDir?: string; forceReload?: boolean },
): Promise<OpusWasmEmscriptenModule> {
	if (loadPromise && !opts?.forceReload) return loadPromise
	const assetDir = opts?.assetDir ?? resolveOpusWasmAssetDir()
	const fromFs = loadOpusFromFilesystem()
	loadPromise = (async () => {
		let create: CreateOpusModuleFn
		if (fromFs) {
			// Jest CJS cannot dynamic-import ESM; load the CJS glue (same wasm).
			const req = createRequire(path.join(process.cwd(), 'package.json'))
			create = req(path.join(assetDir, 'opus_wasm.js')) as CreateOpusModuleFn
		} else {
			const href = `${assetDir}/opus_wasm.mjs`
			const mod = await import(/* webpackIgnore: true */ href)
			create = (mod.default || mod) as CreateOpusModuleFn
		}
		return create({
			locateFile: (file: string) => {
				if (fromFs) return path.join(assetDir, file)
				return `${assetDir}/${file}`
			},
		})
	})().catch((err) => {
		loadPromise = null
		throw err
	})
	return loadPromise
}

function readI32(Module: OpusWasmEmscriptenModule, ptr: number): number {
	return Module.HEAP32[ptr >> 2]
}

export class OpusWasmEncoder {
	private readonly Module: OpusWasmEmscriptenModule
	private enc: number
	readonly bitrateBps: number

	private constructor(Module: OpusWasmEmscriptenModule, enc: number, bitrateBps: number) {
		this.Module = Module
		this.enc = enc
		this.bitrateBps = bitrateBps
	}

	/**
	 * Create a VOIP encoder with locked CBR / complexity / FEC / packet-loss settings.
	 * Bitrate is clamped to 16–24 kbps (default 20 kbps).
	 */
	static create(
		Module: OpusWasmEmscriptenModule,
		bitrateBps: number = OPUS_BITRATE_DEFAULT_BPS,
	): OpusWasmEncoder {
		const bps = clampOpusBitrateBps(bitrateBps)
		const errPtr = Module._malloc(4)
		const enc = Module._opus_wasm_encoder_create(
			OPUS_SAMPLE_RATE_HZ,
			OPUS_CHANNELS,
			OPUS_APPLICATION_VOIP,
			errPtr,
		)
		const err = readI32(Module, errPtr)
		Module._free(errPtr)
		if (!enc || err !== 0) throw new Error(`opus encoder create failed (${err})`)
		let r = Module._opus_wasm_encoder_set_bitrate(enc, bps)
		if (r !== 0) {
			Module._opus_wasm_encoder_destroy(enc)
			throw new Error(`opus set_bitrate failed (${r})`)
		}
		r = Module._opus_wasm_encoder_set_inband_fec(enc, OPUS_INBAND_FEC ? 1 : 0)
		if (r !== 0) {
			Module._opus_wasm_encoder_destroy(enc)
			throw new Error(`opus set_inband_fec failed (${r})`)
		}
		r = Module._opus_wasm_encoder_set_packet_loss_perc(enc, OPUS_PACKET_LOSS_PERC)
		if (r !== 0) {
			Module._opus_wasm_encoder_destroy(enc)
			throw new Error(`opus set_packet_loss_perc failed (${r})`)
		}
		return new OpusWasmEncoder(Module, enc, bps)
	}

	getLookaheadSamples(): number {
		return this.Module._opus_wasm_encoder_get_lookahead(this.enc)
	}

	/** Encode one 60 ms frame (2880 samples). Packet is capped at 200 bytes. */
	encodeFrame(pcmFrame: Int16Array): Uint8Array {
		if (pcmFrame.length !== OPUS_FRAME_SAMPLES) {
			throw new Error(`expected ${OPUS_FRAME_SAMPLES} samples, got ${pcmFrame.length}`)
		}
		if (!this.enc) throw new Error('encoder destroyed')
		const M = this.Module
		const pcmPtr = M._malloc(OPUS_FRAME_SAMPLES * 2)
		const outPtr = M._malloc(OPUS_MAX_PACKET_BYTES)
		try {
			M.HEAP16.set(pcmFrame, pcmPtr >> 1)
			const n = M._opus_wasm_encode(this.enc, pcmPtr, OPUS_FRAME_SAMPLES, outPtr, OPUS_MAX_PACKET_BYTES)
			if (n < 0) throw new Error(`opus encode failed (${n})`)
			if (n > OPUS_MAX_PACKET_BYTES) throw new Error(`opus packet ${n} exceeds ${OPUS_MAX_PACKET_BYTES}`)
			return M.HEAPU8.slice(outPtr, outPtr + n)
		} finally {
			M._free(pcmPtr)
			M._free(outPtr)
		}
	}

	encodeAll(pcm: Int16Array, frameCount: number): Uint8Array[] {
		const packets: Uint8Array[] = []
		for (let f = 0; f < frameCount; f++) {
			const start = f * OPUS_FRAME_SAMPLES
			packets.push(this.encodeFrame(pcm.subarray(start, start + OPUS_FRAME_SAMPLES)))
		}
		return packets
	}

	destroy(): void {
		if (this.enc) {
			this.Module._opus_wasm_encoder_destroy(this.enc)
			this.enc = 0
		}
	}
}

export type OpusDecodeMode = 'normal' | 'fec' | 'plc'

export class OpusWasmDecoder {
	private readonly Module: OpusWasmEmscriptenModule
	private dec: number

	private constructor(Module: OpusWasmEmscriptenModule, dec: number) {
		this.Module = Module
		this.dec = dec
	}

	static create(Module: OpusWasmEmscriptenModule): OpusWasmDecoder {
		const errPtr = Module._malloc(4)
		const dec = Module._opus_wasm_decoder_create(OPUS_SAMPLE_RATE_HZ, OPUS_CHANNELS, errPtr)
		const err = readI32(Module, errPtr)
		Module._free(errPtr)
		if (!dec || err !== 0) throw new Error(`opus decoder create failed (${err})`)
		return new OpusWasmDecoder(Module, dec)
	}

	/**
	 * Decode one frame.
	 * - normal: packet bytes, decode_fec=0
	 * - fec: use next packet with decode_fec=1 (recover lost prior frame)
	 * - plc: null/empty data, decode_fec=0
	 */
	decodeFrame(packet: Uint8Array | null, mode: OpusDecodeMode = 'normal'): Int16Array {
		if (!this.dec) throw new Error('decoder destroyed')
		const M = this.Module
		const pcmPtr = M._malloc(OPUS_FRAME_SAMPLES * 2)
		const pktPtr = packet && packet.length > 0 ? M._malloc(Math.max(packet.length, 1)) : 0
		try {
			let samples: number
			if (mode === 'plc' || !packet || packet.length === 0) {
				samples = M._opus_wasm_decode(this.dec, 0, 0, pcmPtr, OPUS_FRAME_SAMPLES, 0)
			} else {
				M.HEAPU8.set(packet, pktPtr)
				const fec = mode === 'fec' ? 1 : 0
				samples = M._opus_wasm_decode(this.dec, pktPtr, packet.length, pcmPtr, OPUS_FRAME_SAMPLES, fec)
			}
			if (samples < 0) throw new Error(`opus decode failed (${samples})`)
			const out = new Int16Array(OPUS_FRAME_SAMPLES)
			out.set(M.HEAP16.subarray(pcmPtr >> 1, (pcmPtr >> 1) + OPUS_FRAME_SAMPLES))
			return out
		} finally {
			M._free(pcmPtr)
			if (pktPtr) M._free(pktPtr)
		}
	}

	/** Decode a full packet sequence (normal path). */
	decodeAll(packets: Uint8Array[]): Int16Array {
		const out = new Int16Array(packets.length * OPUS_FRAME_SAMPLES)
		for (let f = 0; f < packets.length; f++) {
			out.set(this.decodeFrame(packets[f], 'normal'), f * OPUS_FRAME_SAMPLES)
		}
		return out
	}

	packetNbSamples(packet: Uint8Array): number {
		const M = this.Module
		const pktPtr = M._malloc(packet.length)
		try {
			M.HEAPU8.set(packet, pktPtr)
			return M._opus_wasm_packet_get_nb_samples(pktPtr, packet.length, OPUS_SAMPLE_RATE_HZ)
		} finally {
			M._free(pktPtr)
		}
	}

	destroy(): void {
		if (this.dec) {
			this.Module._opus_wasm_decoder_destroy(this.dec)
			this.dec = 0
		}
	}
}

/** Length-prefixed (u16 LE) concatenation used by boundary packet digests. */
export function concatenatePacketsLengthPrefixed(packets: Uint8Array[]): Uint8Array {
	let total = 0
	for (const p of packets) total += 2 + p.length
	const out = new Uint8Array(total)
	let o = 0
	for (const p of packets) {
		out[o++] = p.length & 0xff
		out[o++] = (p.length >> 8) & 0xff
		out.set(p, o)
		o += p.length
	}
	return out
}
