// r4 check: the inline module never fetches a .wasm or .mjs at runtime (the Emscripten fetch fallback is unreachable
// because the loader always passes the inline bytes). A fetch stub records every call; the count must stay 0.
import assert from 'node:assert/strict'
import { loadOpusCodecModule, OpusDecoder, OpusEncoder, OPUS_FRAME_SAMPLES } from '../src/opus/opusCodec.ts'

const calls: string[] = []
const realFetch = globalThis.fetch
globalThis.fetch = (async (input: unknown) => {
	calls.push(String(input))
	throw new Error('fetch_forbidden')
}) as unknown as typeof fetch
try {
	const M = await loadOpusCodecModule()
	const enc = OpusEncoder.create(M, 20000)
	const pkt = enc.encodeFrame(new Int16Array(OPUS_FRAME_SAMPLES))
	enc.destroy()
	const dec = OpusDecoder.create(M)
	dec.decodeFrame(pkt, 'normal')
	dec.decodeFrame(null, 'plc')
	dec.destroy()
	assert.equal(calls.length, 0, `runtime fetch calls: ${calls.join(', ')}`)
} finally {
	globalThis.fetch = realFetch
}
console.log('opus inline module: no runtime fetch (0 calls)')
