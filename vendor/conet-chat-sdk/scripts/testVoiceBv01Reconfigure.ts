// BV01 encoder reconfigure: after a successful configure, opts.width/height hold the size actually configured
// (clamped to BV01_MAX_EDGE). A refused configure throws and leaves them unchanged. WebCodecs is not in Node, so a
// fake VideoEncoder records what the encoder configures.
import assert from 'node:assert/strict'
import { Bv01Encoder } from '../src/voice-bv01-codec.ts'
import { BV01_MAX_EDGE } from '../src/voice-bv01.ts'

type Size = { width: number; height: number }
const configured: Size[] = []
let refuseNext = false

class FakeVideoEncoder {
	static async isConfigSupported(cfg: Size & Record<string, unknown>) {
		return { supported: true, config: cfg }
	}
	constructor(_init: unknown) {}
	configure(cfg: Size) {
		if (refuseNext) {
			refuseNext = false
			throw new TypeError('configure refused (fake)')
		}
		configured.push({ width: cfg.width, height: cfg.height })
	}
	encode() {}
	close() {}
}
;(globalThis as unknown as { VideoEncoder: unknown }).VideoEncoder = FakeVideoEncoder

let checks = 0
const enc = new Bv01Encoder({ codec: 'h264', width: 640, height: 480, maxFrag: 4, onPacket: () => {} })
await enc.start()
const opts = (enc as unknown as { opts: Size }).opts

// 1. A plain reconfigure: opts follow the configured size.
assert.deepEqual({ w: opts.width, h: opts.height }, { w: 640, h: 480 })
enc.reconfigure(480, 360)
assert.equal(configured.at(-1)?.width, 480)
assert.deepEqual({ w: opts.width, h: opts.height }, { w: 480, h: 360 })
checks++

// 2. A size above the edge cap is clamped, and opts hold the clamped size, not the requested one.
enc.reconfigure(5000, 4000)
assert.deepEqual({ w: configured.at(-1)?.width, h: configured.at(-1)?.height }, { w: BV01_MAX_EDGE, h: BV01_MAX_EDGE })
assert.deepEqual({ w: opts.width, h: opts.height }, { w: BV01_MAX_EDGE, h: BV01_MAX_EDGE })
checks++

// 3. A refused configure throws, and opts keep the last size that was actually configured.
enc.reconfigure(320, 240)
assert.deepEqual({ w: opts.width, h: opts.height }, { w: 320, h: 240 })
refuseNext = true
assert.throws(() => enc.reconfigure(160, 120), TypeError)
assert.deepEqual({ w: opts.width, h: opts.height }, { w: 320, h: 240 })
checks++

// 4. Other exports and the reconfigure signature are unchanged: only the opts sync was added.
assert.equal(typeof enc.reconfigure, 'function')
assert.equal(enc.reconfigure.length, 2)
checks++

console.log(`testVoiceBv01Reconfigure: ${checks} checks passed`)
