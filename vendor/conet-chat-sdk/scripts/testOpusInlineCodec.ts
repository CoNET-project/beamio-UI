import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import {
	OPUS_FRAME_SAMPLES,
	OpusDecoder,
	OpusEncoder,
	decodeInlineOpusWasm,
	loadOpusCodecModule,
} from '../src/opus/opusCodec.ts'
import { OPUS_WASM_BYTES, OPUS_WASM_SHA256 } from '../src/opus/opusWasmInline.ts'

const WASM_FILE_SHA256 = 'b2e4da9292fa5007237b1f71f41bc0e2205885603d9a8a3670765c392a3c2dc1'

// 1. Inline bytes decode back to the exact wasm file (full hash, not a prefix).
const bytes = decodeInlineOpusWasm()
assert.equal(bytes.length, OPUS_WASM_BYTES)
assert.equal(createHash('sha256').update(bytes).digest('hex'), WASM_FILE_SHA256)
assert.equal(OPUS_WASM_SHA256, WASM_FILE_SHA256)

// 2. Instantiate once, encode a frame at 20 kbps (CBR 150 B), decode 2880 samples.
const pcmPath = process.env.BOPU_INTEROP_PCM || ''
const M1 = await loadOpusCodecModule()
const M2 = await loadOpusCodecModule()
assert.equal(M1, M2, 'module must be instantiated once')
const enc = OpusEncoder.create(M1, 20000)
const dec = OpusDecoder.create(M1)
const pcm = new Int16Array(OPUS_FRAME_SAMPLES)
for (let i = 0; i < pcm.length; i++) pcm[i] = Math.round(8000 * Math.sin((2 * Math.PI * 440 * i) / 48000))
const pkt = enc.encodeFrame(pcm)
assert.equal(pkt.length, 150)
const out = dec.decodeFrame(pkt, 'normal')
assert.equal(out.length, OPUS_FRAME_SAMPLES)
dec.destroy()
enc.destroy()

// 3. When the PCM vector input is present, the first packet must match the shared vector byte for byte.
if (pcmPath && fs.existsSync(pcmPath)) {
	const raw = fs.readFileSync(pcmPath)
	const all = new Int16Array(raw.buffer, raw.byteOffset, raw.byteLength / 2)
	const e2 = OpusEncoder.create(M1, 20000)
	const first = e2.encodeFrame(all.subarray(0, OPUS_FRAME_SAMPLES))
	e2.destroy()
	const refFile = process.env.BOPU_INTEROP_REF20 || ''
	if (refFile && fs.existsSync(refFile)) {
		const line = fs.readFileSync(refFile, 'utf8').split('\n')[1]
		const hex = JSON.parse(line).bopu as string
		assert.equal(Buffer.from(first).toString('hex'), hex.slice(2 * 14), 'first packet differs from shared vector')
	}
}

console.log('opus inline codec tests passed')
