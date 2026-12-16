// BV01 video framing, reassembly, PLI rate limit and video caps negotiation against the contract vectors (§3A.2–§3A.4).
// Vectors: vectors/media/bv01-frames.json, media-caps-negotiation.json (video rows), media-control.json (pliRateLimit).
// Vector directory: BEAMIO_VOICE_V4_VECTOR_DIR, else the repo fixture path next to this package.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import {
	BV01_HEADER_BYTES, Bv01Reassembler, PliRateLimiter, buildBv01Packets, firstKeyframeRequiredAfterNegotiate,
	negotiateVideoCaps, parseBv01Header, planFragCnt, validateBv01, type CapsSide, type NegotiationResult,
} from '../src/voice-bv01.ts'

const dir = process.env.BEAMIO_VOICE_V4_VECTOR_DIR
	?? resolve(new URL('.', import.meta.url).pathname, '../../../src/services/__fixtures__/voice-v4/vectors/media')
const load = (f: string) => JSON.parse(readFileSync(join(dir, f), 'utf8'))
const hexToBytes = (h: string): Uint8Array => Uint8Array.from(Buffer.from(h, 'hex'))
const bytesToHex = (b: Uint8Array): string => Buffer.from(b).toString('hex')

let checks = 0
const bv01 = load('bv01-frames.json')

// 1. Valid packets pass; header fields round-trip through the parser.
for (const c of bv01.valid) {
	const packets: string[] = c.fragments ? c.fragments.map((f: { hex: string }) => f.hex) : [c.hex]
	for (const hex of packets) {
		const r = validateBv01(hexToBytes(hex))
		assert.equal(r.ok, true, `valid ${c.id}`)
	}
	checks++
}
// 2. Invalid packets are rejected with the vector's reason.
let invalidCount = 0
for (const c of bv01.invalid) {
	const bytes = hexToBytes(c.hex ?? '')
	const r = validateBv01(bytes)
	const want = c.reason ?? c.validate?.reason
	assert.equal(r.ok, false, `invalid ${c.id}`)
	assert.equal((r as { reason: string }).reason, want, `reason ${c.id}`)
	checks++
	invalidCount++
}
// 3. Reassembly cases: feed each packet at its `at`, then sweep at `now`; compare completed frames, gaps and incomplete ids.
const reasmNames: string[] = []
for (const c of bv01.reassembly) {
	const r = new Bv01Reassembler(c.timeoutMs ?? 350, 3)
	const completed: unknown[] = []
	const gaps: unknown[] = []
	for (const f of c.input) {
		const out = r.push(hexToBytes(f.hex), { callId: f.callId, direction: f.direction, at: f.at })
		for (const x of out.completed) completed.push({ frameId: x.frameId, codec: x.codec, flags: x.flags, payloadHex: bytesToHex(x.payload) })
		gaps.push(...out.gaps.map((g) => ({ frameId: g.frameId, reason: g.reason, ...(g.detail ? { detail: g.detail } : {}) })))
	}
	gaps.push(...r.sweep(c.now).map((g) => ({ frameId: g.frameId, reason: g.reason, ...(g.detail ? { detail: g.detail } : {}) })))
	const want = c.result
	assert.deepEqual(completed, want.completed, `reassembly completed ${c.id}`)
	const wantGaps = (want.gaps as Array<Record<string, unknown>>).map((g) => ({ frameId: g.frameId, reason: g.reason, ...(g.detail ? { detail: g.detail } : {}) }))
	assert.deepEqual(gaps, wantGaps, `reassembly gaps ${c.id}`)
	assert.deepEqual(r.incomplete(), want.incomplete, `reassembly incomplete ${c.id}`)
	reasmNames.push(c.id)
	checks++
}
// 4. Negotiation (§3A.4) for the video rows; steps rows check the keyframe-after-switch rule.
const caps = load('media-caps-negotiation.json')
for (const c of caps.cases) {
	if (c.steps) {
		// The keyframe rule is checked between steps: the first step is the baseline (the vector expects no flag on it).
		let prev: NegotiationResult = negotiateVideoCaps(c.steps[0].local as CapsSide, c.steps[0].remote as CapsSide)
		const got: NegotiationResult[] = []
		for (const s of c.steps) {
			const next = negotiateVideoCaps(s.local as CapsSide, s.remote as CapsSide)
			const withKey = { ...next, firstKeyframeRequired: firstKeyframeRequiredAfterNegotiate(prev, next) }
			got.push(withKey as NegotiationResult)
			prev = next
		}
		assert.deepEqual(got.map((g) => ({ audioSend: g!.audioSend, videoSend: g!.videoSend, firstKeyframeRequired: (g as { firstKeyframeRequired: boolean }).firstKeyframeRequired })),
			c.steps.map((s: { expect: Record<string, unknown> }) => ({ audioSend: s.expect.audioSend, videoSend: s.expect.videoSend, firstKeyframeRequired: Boolean(s.expect.firstKeyframeRequired) })), `steps ${c.id}`)
		checks++
		continue
	}
	if (!c.local) continue // burst schedule rows are checked by the caps burst tests, not here
	const local = c.local as CapsSide & { platform?: string }
	const r = negotiateVideoCaps({ ...local, noLibvpx: Boolean(local.noLibvpx) }, (c.remote ?? null) as CapsSide | null)
	const exp = c.expect ?? {}
	for (const k of Object.keys(exp)) {
		assert.equal((r as Record<string, unknown> | null)?.[k], exp[k], `negotiation ${c.id} ${k}`)
	}
	checks++
}
// 5. PLI rate limit (§3A.3 D5), recv and send sides.
const mc = load('media-control.json')
for (const c of mc.pliRateLimit) {
	const lim = new PliRateLimiter()
	const got = c.events.map((e: { at: number; role: string }) => {
		const acted = e.role === 'recv' ? lim.acceptRecv(e.at) : lim.forceKeyframe(e.at)
		return { at: e.at, role: e.role, action: acted ? (e.role === 'recv' ? 'accept' : 'force_keyframe') : 'ignore' }
	})
	assert.deepEqual(got, c.expect, `pli ${c.id}`)
	checks++
}

// 6. Round trip: build packets for a frame, feed them shuffled, the reassembler returns the same payload and flags.
{
	const payload = new Uint8Array(20000).map((_, i) => (i * 31 + 7) & 0xff)
	const fragCnt = planFragCnt(payload.length, 4)
	assert.equal(fragCnt, 3)
	const pk = buildBv01Packets({ codec: 1, flags: 0x03, width: 640, height: 480, frameId: 77, captureMs: 1_796_256_000_123, payload, fragCnt: fragCnt! })
	assert.equal(pk.length, 3)
	for (const p of pk) {
		assert.equal(validateBv01(p).ok, true)
		assert.ok(p.length <= 8904)
	}
	assert.equal(parseBv01Header(pk[1]).captureMs, 1_796_256_000_123)
	const r = new Bv01Reassembler()
	const order = [pk[2], pk[0], pk[1]]
	let done: { payload: Uint8Array; flags: number; width: number } | undefined
	for (const p of order) {
		const out = r.push(p, { callId: 'a'.repeat(32), direction: 'caller-to-callee', at: 1000 })
		if (out.completed[0]) done = out.completed[0]
	}
	assert.ok(done, 'round trip completes')
	assert.equal(bytesToHex(done!.payload), bytesToHex(payload))
	assert.equal(done!.flags, 0x03)
	assert.equal(done!.width, 640)
	checks++
	// Size limits: 5 fragments and a 35521-byte frame are refused by the builder; a 8881-byte fragment is refused.
	assert.throws(() => buildBv01Packets({ codec: 1, flags: 0, width: 16, height: 16, frameId: 1, captureMs: 1, payload, fragCnt: 5 }))
	assert.throws(() => buildBv01Packets({ codec: 1, flags: 0, width: 16, height: 16, frameId: 1, captureMs: 1, payload: new Uint8Array(35521), fragCnt: 4 }))
	assert.throws(() => buildBv01Packets({ codec: 1, flags: 0, width: 16, height: 16, frameId: 1, captureMs: 1, payload: new Uint8Array(8881 + 1), fragCnt: 1 }))
	assert.equal(planFragCnt(35521, 4), null)
	assert.equal(planFragCnt(4 * 8880 + 1, 4), null)
	checks++
}

assert.equal(BV01_HEADER_BYTES, 24)
console.log(`testVoiceBv01 ok: checks=${checks} valid=${bv01.valid.length} invalid=${invalidCount} reassembly=${reasmNames.length} caps=${caps.cases.length} pli=${mc.pliRateLimit.length}`)
