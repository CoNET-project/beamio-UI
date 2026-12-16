/**
 * libopus 1.6.1 boundary checks on the inline SDK module (converted from the former jest test).
 * Run: npx tsx scripts/testOpusCodecBoundary.ts
 */
import { createHash } from 'node:crypto'
import { describe, beforeAll, it, expect, run as runSpecs } from './miniSpec.ts'
import { OpusEncoder as OpusWasmEncoder, OpusDecoder as OpusWasmDecoder, loadOpusCodecModule, clampOpusBitrateBps, concatenatePacketsLengthPrefixed, OPUS_APPLICATION_VOIP, OPUS_SAMPLE_RATE_HZ, OPUS_FRAME_SAMPLES, OPUS_MAX_PACKET_BYTES, OPUS_PACKET_LOSS_PERC, OPUS_CBR_PACKET_BYTES, type OpusWasmEmscriptenModule } from '../src/opus/opusCodec.ts'
import { OPUS_BOUNDARY_FRAME_COUNT, OPUS_BOUNDARY_FRAME_SAMPLES, OPUS_BOUNDARY_FIRST_960_SHA256, makeOpusBoundaryPcm } from './opusBoundarySignal.ts'

/** Node harness: CJS glue plus wasm bytes read from the same public asset directory. */
// Inline SDK module: bytes come from the generated base64 wasm, no asset directory and no fetch.
export function loadNodeOpusModule(): Promise<OpusWasmEmscriptenModule> {
	return loadOpusCodecModule()
}

const PACKETS_24K_SHA256 =
	'524f001cf9bd1b7708e3c19b426e6dd6e3c5dfb0be5af0f5f701a5915d068b76'
const DECODED_24K_SELF_SHA256 =
	'c201a9eebb4230bc3630d3817dd593da74b061fa3df8478bd68f8f61387bb658'

function sha256Hex(bytes: Uint8Array | Buffer): string {
	return createHash('sha256').update(bytes).digest('hex')
}

function sha256First960(pcm: Int16Array): string {
	const buf = Buffer.from(pcm.buffer, pcm.byteOffset, 960 * 2)
	return sha256Hex(buf)
}


describe('opusWasm (libopus 1.6.1 fixed_point)', () => {
	let Module: OpusWasmEmscriptenModule
	let pcm: Int16Array

	beforeAll(async () => {
		Module = await loadNodeOpusModule()
		pcm = makeOpusBoundaryPcm()
	})

	it('clamps bitrate to 16–24 kbps with default 20 kbps', () => {
		expect(clampOpusBitrateBps(20000)).toBe(20000)
		expect(clampOpusBitrateBps(1000)).toBe(16000)
		expect(clampOpusBitrateBps(32000)).toBe(24000)
		expect(clampOpusBitrateBps(Number.NaN)).toBe(20000)
	})

	it('boundary PCM first 960 samples match the vector digest', () => {
		expect(pcm.length).toBe(OPUS_BOUNDARY_FRAME_COUNT * OPUS_BOUNDARY_FRAME_SAMPLES)
		expect(sha256First960(pcm)).toBe(OPUS_BOUNDARY_FIRST_960_SHA256)
	})

	it('encodes 24 kbps CBR as 180-byte packets matching the Android vector digest', () => {
		const enc = OpusWasmEncoder.create(Module, 24000)
		const probe = OpusWasmDecoder.create(Module)
		try {
			const packets = enc.encodeAll(pcm, OPUS_BOUNDARY_FRAME_COUNT)
			expect(packets.length).toBe(OPUS_BOUNDARY_FRAME_COUNT)
			for (let i = 0; i < packets.length; i++) {
				expect(packets[i].length).toBe(OPUS_CBR_PACKET_BYTES[24000])
				expect(packets[i].length).toBeLessThanOrEqual(OPUS_MAX_PACKET_BYTES)
				expect(probe.packetNbSamples(packets[i])).toBe(OPUS_FRAME_SAMPLES)
			}
			const digest = sha256Hex(concatenatePacketsLengthPrefixed(packets))
			expect(digest).toBe(PACKETS_24K_SHA256)
		} finally {
			enc.destroy()
			probe.destroy()
		}
	})

	it('decodes 24 kbps packets to the self-decode PCM digest', () => {
		const enc = OpusWasmEncoder.create(Module, 24000)
		const dec = OpusWasmDecoder.create(Module)
		try {
			const packets = enc.encodeAll(pcm, OPUS_BOUNDARY_FRAME_COUNT)
			const decoded = dec.decodeAll(packets)
			expect(decoded.length).toBe(pcm.length)
			const buf = Buffer.from(decoded.buffer, decoded.byteOffset, decoded.byteLength)
			expect(sha256Hex(buf)).toBe(DECODED_24K_SELF_SHA256)
		} finally {
			enc.destroy()
			dec.destroy()
		}
	})

	it('supports FEC (decode_fec=1) and PLC paths on a dropped voiced frame', () => {
		const enc = OpusWasmEncoder.create(Module, 24000)
		const packets = enc.encodeAll(pcm, OPUS_BOUNDARY_FRAME_COUNT)
		enc.destroy()

		const dropIndex = 5
		const decFec = OpusWasmDecoder.create(Module)
		try {
			for (let f = 0; f < dropIndex; f++) {
				decFec.decodeFrame(packets[f], 'normal')
			}
			const fecFrame = decFec.decodeFrame(packets[dropIndex + 1], 'fec')
			expect(fecFrame.length).toBe(OPUS_FRAME_SAMPLES)
			expect(fecFrame.some((s) => s !== 0)).toBe(true)
		} finally {
			decFec.destroy()
		}

		const decPlc = OpusWasmDecoder.create(Module)
		try {
			for (let f = 0; f < dropIndex; f++) {
				decPlc.decodeFrame(packets[f], 'normal')
			}
			const plcFrame = decPlc.decodeFrame(null, 'plc')
			expect(plcFrame.length).toBe(OPUS_FRAME_SAMPLES)
		} finally {
			decPlc.destroy()
		}
	})

	it('negative: asserting exact CBR packet bytes fails when bitrate is forced to 32 kbps', () => {
		// Temporary construction stays in this test only (not production clamp path).
		const errPtr = Module._malloc(4)
		const encPtr = Module._opus_wasm_encoder_create(
			OPUS_SAMPLE_RATE_HZ,
			1,
			OPUS_APPLICATION_VOIP,
			errPtr,
		)
		const err = Module.HEAP32[errPtr >> 2]
		Module._free(errPtr)
		expect(encPtr).toBeTruthy()
		expect(err).toBe(0)
		expect(Module._opus_wasm_encoder_set_bitrate(encPtr, 32000)).toBe(0)
		expect(Module._opus_wasm_encoder_set_inband_fec(encPtr, 1)).toBe(0)
		expect(Module._opus_wasm_encoder_set_packet_loss_perc(encPtr, OPUS_PACKET_LOSS_PERC)).toBe(0)

		const pcmPtr = Module._malloc(OPUS_FRAME_SAMPLES * 2)
		const outPtr = Module._malloc(4000)
		const sizes: number[] = []
		try {
			const frames = 20
			for (let f = 0; f < frames; f++) {
				Module.HEAP16.set(
					pcm.subarray(f * OPUS_FRAME_SAMPLES, (f + 1) * OPUS_FRAME_SAMPLES),
					pcmPtr >> 1,
				)
				const n = Module._opus_wasm_encode(encPtr, pcmPtr, OPUS_FRAME_SAMPLES, outPtr, 9999)
				expect(n).toBeGreaterThan(0)
				sizes.push(n)
			}
			const expected24k = OPUS_CBR_PACKET_BYTES[24000]
			const allExact180 = sizes.every((n) => n === expected24k)
			expect(allExact180).toBe(false)
		} finally {
			Module._free(pcmPtr)
			Module._free(outPtr)
			Module._opus_wasm_encoder_destroy(encPtr)
		}
	})
})

await runSpecs()
