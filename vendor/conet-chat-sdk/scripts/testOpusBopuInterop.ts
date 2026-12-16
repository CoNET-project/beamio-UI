/**
 * Cross-end BOPU v1 vector generation and codec-level self-decode (converted from the former jest test).
 * Runs only when BOPU_INTEROP_OUT is set (the task directory); otherwise prints nothing.
 * Input PCM: BOPU_INTEROP_PCM (48 kHz mono int16 LE, 1000 frames of 2880 samples).
 * Run: npx tsx scripts/testOpusBopuInterop.ts
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { describe, beforeAll, it, expect, run as runSpecs } from './miniSpec.ts'
import { decodeBopuV1, encodeBopuV1 } from '../src/voice-opus-bopu.ts'
import { OpusEncoder as OpusWasmEncoder, OpusDecoder as OpusWasmDecoder, loadOpusCodecModule, type OpusWasmEmscriptenModule } from '../src/opus/opusCodec.ts'
import { OPUS_BOUNDARY_FRAME_COUNT, OPUS_BOUNDARY_FRAME_SAMPLES, OPUS_BOUNDARY_SAMPLE_RATE, makeOpusBoundaryPcm } from './opusBoundarySignal.ts'

/**
 * Cross-end BOPU v1 vector generation and codec-level self-decode.
 * Runs only when BOPU_INTEROP_OUT is set (the task directory); otherwise skipped.
 * Input PCM: BOPU_INTEROP_PCM (48 kHz mono int16 LE, 1000 frames of 2880 samples).
 */

const loadNodeOpusModule = (): Promise<OpusWasmEmscriptenModule> => loadOpusCodecModule()

const OUT = process.env.BOPU_INTEROP_OUT || ''
const PCM_PATH = process.env.BOPU_INTEROP_PCM || ''
const END = 'web'
const PCM_SHA256 = '9de91019d9f5c033f67462c6967b0462b67090120a62b153fa138b37609a6512'

const run = OUT && PCM_PATH ? it : it.skip


function sha256Hex(bytes: Uint8Array | Buffer): string {
	return createHash('sha256').update(bytes).digest('hex')
}

function toHex(u: Uint8Array): string {
	return Buffer.from(u.buffer, u.byteOffset, u.byteLength).toString('hex')
}

function fromHex(s: string): Uint8Array {
	return new Uint8Array(Buffer.from(s, 'hex'))
}

describe('BOPU v1 interop vectors (web)', () => {
	run('encodes 1000 frames at 20 and 24 kbps and self-decodes them', async () => {
		const raw = fs.readFileSync(PCM_PATH)
		expect(sha256Hex(raw)).toBe(PCM_SHA256)
		const pcm = new Int16Array(raw.buffer, raw.byteOffset, raw.byteLength / 2)
		expect(pcm.length).toBe(OPUS_BOUNDARY_FRAME_COUNT * OPUS_BOUNDARY_FRAME_SAMPLES)
		const Module: OpusWasmEmscriptenModule = await loadNodeOpusModule()
		fs.mkdirSync(path.join(OUT, 'interop'), { recursive: true })

		for (const kbps of [20, 24]) {
			const enc = OpusWasmEncoder.create(Module, kbps * 1000)
			const packets = enc.encodeAll(pcm, OPUS_BOUNDARY_FRAME_COUNT)
			enc.destroy()
			expect(packets.length).toBe(OPUS_BOUNDARY_FRAME_COUNT)
			const lines: string[] = [
				JSON.stringify({
					v: 1,
					end: END,
					libopus: '1.6.1-fixed',
					rate: 48000,
					ch: 1,
					frameMs: 60,
					kbps,
					pcmSha256: PCM_SHA256,
					frames: OPUS_BOUNDARY_FRAME_COUNT,
				}),
			]
			packets.forEach((p, i) => {
				const bopu = encodeBopuV1([p], { frameMs: 60, production: true })
				lines.push(JSON.stringify({ i, tickMs: i * 60, bopu: toHex(bopu) }))
			})
			const vecPath = path.join(OUT, 'interop', `vectors-${END}-${kbps}.jsonl`)
			fs.writeFileSync(vecPath, lines.join('\n') + '\n')

			// Self-decode from the written vector file, through the container decoder.
			const parsed = fs.readFileSync(vecPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
			const header = parsed[0]
			expect(header.kbps).toBe(kbps)
			const dec = OpusWasmDecoder.create(Module)
			const chunks: Int16Array[] = []
			const errors: string[] = []
			for (const row of parsed.slice(1)) {
				const r = decodeBopuV1(fromHex(row.bopu), true)
				if (!r.ok) {
					errors.push(`${row.i}:${r.reason}`)
					continue
				}
				chunks.push(dec.decodeFrame(r.packets[0], 'normal'))
			}
			dec.destroy()
			const total = chunks.reduce((n, c) => n + c.length, 0)
			const out = new Int16Array(total)
			let off = 0
			for (const c of chunks) {
				out.set(c, off)
				off += c.length
			}
			const decodeResult = {
				decoder: END,
				encoder: END,
				kbps,
				frames: OPUS_BOUNDARY_FRAME_COUNT,
				decodedFrames: chunks.length,
				errors,
				pcmSha256: sha256Hex(Buffer.from(out.buffer, out.byteOffset, out.byteLength)),
			}
			fs.writeFileSync(
				path.join(OUT, 'interop', `decode-${END}-from-${END}-${kbps}.json`),
				JSON.stringify(decodeResult, null, 2) + '\n',
			)
			expect(errors).toEqual([])
			expect(chunks.length).toBe(OPUS_BOUNDARY_FRAME_COUNT)
		}
	})
})

await runSpecs()
