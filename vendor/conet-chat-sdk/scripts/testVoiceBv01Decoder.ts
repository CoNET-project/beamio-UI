// BV01 H.264 decoder: codec string from each key frame's SPS (CONTRACT-V4 §3A.2–§3A.4). WebCodecs is replaced by a
// recording fake (Node has no VideoDecoder), so the configure and decode order is checked exactly.
// Negative control: DYNAMIC_OFF=1 pins avc1.42e01e; the named cases below must then go red.
import assert from 'node:assert/strict'
import { Bv01Decoder, h264CodecStringFromSps, type Bv01DecoderHooks } from '../src/voice-bv01-codec.ts'
import type { Bv01Completed } from '../src/voice-bv01.ts'

const supported = new Set(['avc1.420016', 'avc1.42e01e', 'avc1.42e01f', 'avc1.42c01f', 'avc1.420015', 'vp8'])
let refused = new Set<string>()
let log: string[] = []

class FakeVideoDecoder {
	private cfg: { codec: string } | undefined
	private init: { output: (f: unknown) => void }
	constructor(init: { output: (f: unknown) => void }) { this.init = init }
	configure(cfg: { codec: string }) { this.cfg = cfg; log.push(`configure:${cfg.codec}`) }
	decode(chunk: { type: string; timestamp: number }) {
		if (!this.cfg) throw new Error('decode before configure')
		log.push(`decode:${chunk.type}:${this.cfg.codec}`)
		this.init.output({ timestamp: chunk.timestamp, close() {} })
	}
	async flush() {}
	close() {}
	static async isConfigSupported(cfg: { codec: string }) {
		return { supported: supported.has(cfg.codec) && !refused.has(cfg.codec), config: cfg }
	}
}
class FakeChunk { type: string; timestamp: number; data: Uint8Array
	constructor(o: { type: string; timestamp: number; data: Uint8Array }) { this.type = o.type; this.timestamp = o.timestamp; this.data = o.data } }
;(globalThis as Record<string, unknown>).VideoDecoder = FakeVideoDecoder
;(globalThis as Record<string, unknown>).EncodedVideoChunk = FakeChunk

const dynamicOff = process.env.DYNAMIC_OFF === '1'
const sps = (b1: number, b2: number, b3: number) => [0, 0, 0, 1, 0x67, b1, b2, b3, 0xac, 0x2c]
const PPS = [0, 0, 0, 1, 0x68, 0xce, 0x3c, 0x80]
const IDR = [0, 0, 0, 1, 0x65, 0x88, 0x84]
const DELTA = [0, 0, 0, 1, 0x41, 0x9a, 0x00]
const KEY = 1
const CONFIG = 2
const frame = (payload: number[], flags: number, t: number): Bv01Completed => ({
	callId: 'c', direction: 'peer', frameId: t, codec: 1, width: 640, height: 480, flags, captureMs: t, payload: Uint8Array.from(payload),
})
const keyWithSps = (b: [number, number, number], t: number) => frame([...sps(...b), ...PPS, ...IDR], KEY | CONFIG, t)
const delta = (t: number) => frame(DELTA, 0, t)

function makeDecoder(hooks: Bv01DecoderHooks = {}) {
	const out: number[] = []
	let needKey = 0
	let unsupported = 0
	const dec = new Bv01Decoder((f, c) => { out.push(c); void f }, undefined, 'h264', {
		dynamicCodec: dynamicOff ? false : undefined,
		onNeedKey: () => { needKey += 1; hooks.onNeedKey?.() },
		onUnsupported: () => { unsupported += 1; hooks.onUnsupported?.() },
	})
	return { dec, out, needKey: () => needKey, unsupported: () => unsupported }
}

const cases: Array<[string, () => Promise<void>]> = []
const add = (name: string, fn: () => Promise<void>) => cases.push([name, fn])

// Codec string parser
add('parser: 42 00 16 -> avc1.420016', async () => assert.equal(h264CodecStringFromSps(Uint8Array.from(sps(0x42, 0, 0x16))), 'avc1.420016'))
add('parser: 42 e0 1e -> avc1.42e01e', async () => assert.equal(h264CodecStringFromSps(Uint8Array.from(sps(0x42, 0xe0, 0x1e))), 'avc1.42e01e'))
add('parser: no SPS -> null', async () => assert.equal(h264CodecStringFromSps(Uint8Array.from(PPS.concat(IDR))), null))
add('parser: truncated SPS (3 bytes after header ends at next start code) -> null', async () =>
	assert.equal(h264CodecStringFromSps(Uint8Array.from([0, 0, 0, 1, 0x67, 0x42, 0x00, ...PPS, ...IDR])), null))

// Configured per key frame SPS: three strings each configure and decode
for (const [b, want] of [[[0x42, 0x00, 0x16], 'avc1.420016'], [[0x42, 0xe0, 0x1e], 'avc1.42e01e'], [[0x42, 0xe0, 0x1f], 'avc1.42e01f'], [[0x42, 0xc0, 0x1f], 'avc1.42c01f']] as const) {
	add(`configure from SPS ${want} and decode key then delta`, async () => {
		log = []
		const { dec, out } = makeDecoder()
		dec.start()
		dec.push(keyWithSps([...b] as unknown as [number, number, number], 1))
		dec.push(delta(2))
		await dec.idle()
		assert.deepEqual(log, [`configure:${want}`, `decode:key:${want}`, `decode:delta:${want}`])
		assert.equal(out.length, 2)
	})
}

add('mid-stream switch 42 e0 1e -> 42 e0 1f at a new key: old deltas stay with old config, reconfigure before the new key', async () => {
	log = []
	const { dec, out } = makeDecoder()
	dec.start()
	dec.push(keyWithSps([0x42, 0xe0, 0x1e], 1))
	dec.push(delta(2))
	dec.push(keyWithSps([0x42, 0xe0, 0x1f], 3))
	dec.push(delta(4))
	await dec.idle()
	assert.deepEqual(log, [
		'configure:avc1.42e01e', 'decode:key:avc1.42e01e', 'decode:delta:avc1.42e01e',
		'configure:avc1.42e01f', 'decode:key:avc1.42e01f', 'decode:delta:avc1.42e01f',
	])
	assert.equal(out.length, 4)
	assert.equal(dec.stats.reconfigured, 1)
})

add('missing SPS: key without config is not configured or decoded; PLI hook fires; deltas wait', async () => {
	log = []
	const h = makeDecoder()
	h.dec.start()
	h.dec.push(frame([...PPS, ...IDR], KEY, 1))
	h.dec.push(delta(2))
	await h.dec.idle()
	assert.deepEqual(log, [])
	assert.ok(h.needKey() >= 2)
	assert.equal(h.dec.stats.noSps, 1)
})

add('truncated SPS: not configured, not decoded, waits for a key with a usable SPS', async () => {
	log = []
	const h = makeDecoder()
	h.dec.start()
	h.dec.push(frame([0, 0, 0, 1, 0x67, 0x42, 0x00, ...PPS, ...IDR], KEY | CONFIG, 1))
	await h.dec.idle()
	assert.deepEqual(log, [])
	assert.equal(h.dec.stats.noSps, 1)
	h.dec.push(keyWithSps([0x42, 0xe0, 0x1e], 2))
	await h.dec.idle()
	assert.deepEqual(log.slice(0, 2), ['configure:avc1.42e01e', 'decode:key:avc1.42e01e'])
})

add('refused config: not decoded, PLI hook, and BJP2 fallback hook after three refused keys', async () => {
	log = []
	refused = new Set(['avc1.42e01f'])
	try {
		const h = makeDecoder()
		h.dec.start()
		h.dec.push(keyWithSps([0x42, 0xe0, 0x1f], 1))
		h.dec.push(keyWithSps([0x42, 0xe0, 0x1f], 2))
		h.dec.push(keyWithSps([0x42, 0xe0, 0x1f], 3))
		await h.dec.idle()
		assert.deepEqual(log, [])
		assert.ok(h.needKey() >= 3)
		assert.equal(h.unsupported(), 1)
	} finally {
		refused = new Set()
	}
})

// Run
const failed: string[] = []
;(async () => {
	for (const [name, fn] of cases) {
		try {
			await fn()
		} catch (e) {
			failed.push(name)
			console.log(`RED ${name}: ${(e as Error).message.split('\n')[0]}`)
		}
	}
	if (dynamicOff) {
		assert.ok(failed.length > 0, 'negative control: expected red cases with the fixed codec string')
		console.log(`negative control red cases: ${failed.length}`)
		process.exit(0)
	}
	assert.equal(failed.length, 0, `failed: ${failed.join('; ')}`)
	console.log(`testVoiceBv01Decoder ok: cases=${cases.length}`)
})()
