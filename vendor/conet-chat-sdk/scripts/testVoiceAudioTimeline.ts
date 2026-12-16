// r4 addendum tests: BOPU audio time follows the authenticated captureMs (60 ms grid), not seq.
import assert from 'node:assert/strict'
import { loadOpusCodecModule, OPUS_FRAME_SAMPLES } from '../src/opus/opusCodec.ts'
import { VoiceAudioPath, ceilFrameTick, nextBopuCaptureTick } from '../src/opus/voiceAudioPath.ts'
import { isBopuMagic } from '../src/opus/voiceAudioPath.ts'

const M = await loadOpusCodecModule()
const T0 = 600_000 // multiple of 60 ms
const pcmFor = (k: number) => {
	const out = new Int16Array(OPUS_FRAME_SAMPLES)
	for (let i = 0; i < out.length; i++) out[i] = Math.round(5000 * Math.sin((2 * Math.PI * (400 + k)) / 48000 * (i + k * 7)))
	return out
}
const encodeRun = (n: number, nowOf: (k: number) => number) => {
	const s = new VoiceAudioPath(M, 20000)
	const frames: { tick: number; bytes: Uint8Array }[] = []
	for (let k = 0; k < n; k++) frames.push(s.encode(pcmFor(k), 48000, nowOf(k)))
	s.close()
	return frames
}
const results: string[] = []
const check = (name: string, fn: () => void) => {
	fn()
	results.push(name)
}

// Sender (addendum rule 1-2): continuous frames add exactly 60 ms, with wall-clock jitter below one slot.
check('sender: continuous frames step +60 on the 60 ms grid', () => {
	const frames = encodeRun(30, k => T0 + 60 * k + ((k * 37) % 41) - 20)
	assert.equal(frames[0].tick, T0)
	for (let k = 0; k < frames.length; k++) {
		assert.equal(frames[k].tick, T0 + 60 * k, `frame ${k}`)
		assert.equal(frames[k].tick % 60, 0)
		assert.ok(isBopuMagic(frames[k].bytes))
	}
})

// Sender (addendum rule 3): after an interruption the tick moves forward, stays on the grid, and is not below now.
check('sender: interruption re-anchors forward, never backward', () => {
	const last = T0 + 60 * 9
	const now = last + 1000 // 1 s silence
	const next = nextBopuCaptureTick(now, last, last)
	assert.equal(next, ceilFrameTick(now))
	assert.ok(next >= now && next > last && next % 60 === 0)
	assert.equal(nextBopuCaptureTick(last + 100, last, last), last + 60, 'a gap under two slots is not an interruption')
	assert.equal(nextBopuCaptureTick(last + 130, last, last), ceilFrameTick(last + 130), 'two slots and more re-anchors')
})

// Receiver: frames arrive on the call clock (interleaved with pulls), as in a live call.
type Sent = { tick: number; bytes: Uint8Array; seq: number }
const runReceiver = (frames: Sent[], lost: Set<number>, seqOf: (f: Sent) => number, horizonSlots: number) => {
	const r = new VoiceAudioPath(M, 20000)
	let next = 0
	for (let now = T0; now < T0 + 60 * horizonSlots; now += 60) {
		while (next < frames.length && frames[next].tick <= now) {
			const f = frames[next]
			if (!lost.has(next)) assert.equal(r.ingestFrame({ captureMs: f.tick, seq: seqOf(f) }, f.bytes, now).ok, true, `ingest ${next}`)
			next++
		}
		for (let f = r.pull(now); f; f = r.pull(now)) { void f }
	}
	return r
}

// Receiver (addendum: caps and heartbeat occupy seq): audio ticks are continuous, seq has holes.
check('receiver: seq holes from caps and heartbeat produce no concealment', () => {
	const frames: Sent[] = encodeRun(40, k => T0 + 60 * k).map((f, k) => ({ ...f, seq: 3 * k + 2 }))
	const r = runReceiver(frames, new Set(), f => f.seq, 60)
	assert.equal(r.stats.plcUsed, 0, 'plc must be 0')
	assert.equal(r.stats.fecUsed, 0, 'fec must be 0')
	assert.equal(r.stats.decoded, frames.length)
	assert.equal(r.stats.rejected, 0)
	assert.equal(r.stats.dropped, 0)
	r.close()
})

// Receiver (real loss): one missing 60 ms slot is concealed exactly once.
check('receiver: one real lost BOPU frame is concealed exactly once', () => {
	const frames: Sent[] = encodeRun(30, k => T0 + 60 * k).map((f, k) => ({ ...f, seq: k }))
	const r = runReceiver(frames, new Set([9]), f => f.seq, 45)
	assert.equal(r.stats.fecUsed + r.stats.plcUsed, 1, `concealed ${r.stats.fecUsed}+${r.stats.plcUsed}`)
	assert.equal(r.stats.decoded, frames.length - 1)
	r.close()
})

// Receiver (mute / pause): a long silence resyncs without concealing every missing slot.
check('receiver: a 10 s silence resyncs without a concealment flood', () => {
	const first = encodeRun(10, k => T0 + 60 * k)
	const second = encodeRun(10, k => T0 + 60 * 10 + 10_000 + 60 * k)
	const frames: Sent[] = [...first, ...second].map((f, k) => ({ ...f, seq: k }))
	const r = runReceiver(frames, new Set(), f => f.seq, 400)
	assert.equal(r.stats.plcUsed + r.stats.fecUsed, 0, `concealed ${r.stats.plcUsed}+${r.stats.fecUsed}`)
	assert.equal(r.stats.decoded, 20)
	// r7 queue model: a silence that runs the buffer dry is a re-prime (rebuffers), not a resync.
	assert.ok(r.stats.resynced + r.stats.rebuffers >= 1, 'silence recognised (resync or re-prime)')
	r.close()
})

// Receiver (addendum: discard and count off-grid captureMs).
check('receiver: captureMs off the 60 ms grid is discarded and counted', () => {
	const r = new VoiceAudioPath(M, 20000)
	const frames = encodeRun(2, k => T0 + 60 * k)
	const bad = r.ingestFrame({ captureMs: T0 + 7, seq: 1 }, frames[0].bytes, T0)
	assert.equal(bad.ok, false)
	assert.equal((bad as { reason: string }).reason, 'voice_audio_tick_not_aligned')
	assert.equal(r.stats.misaligned, 1)
	assert.equal(r.stats.rejected, 1)
	assert.equal(r.ingestFrame({ captureMs: frames[0].tick, seq: 2 }, frames[0].bytes, T0).ok, true, 'aligned frame still accepted')
	r.close()
})

// Closed path: late messages are refused, not delivered.
check('closed path refuses late frames and pulls', () => {
	const r = new VoiceAudioPath(M, 20000)
	r.close()
	assert.throws(() => r.pull(T0), /voice_audio_closed/)
	assert.throws(() => r.ingestFrame({ captureMs: T0, seq: 0 }, new Uint8Array(4), T0), /voice_audio_closed/)
})

// Wall-clock magnitude (coordinator r4 follow-up): the same PCM on a Unix-ms timeline must give the same bytes,
// the same receive results and the same decoded samples as on a small base. Nothing may cap or wrap captureMs.
check('wall-clock base (Unix ms, above 2^40) matches the small base sample for sample', () => {
	const B = 1_797_406_944_060 // 60 ms multiple, about 1.797e12 Unix ms
	assert.equal(B % 60, 0)
	assert.ok(B > 2 ** 40 && B < Number.MAX_SAFE_INTEGER)
	const small = encodeRun(30, k => T0 + 60 * k)
	const big = encodeRun(30, k => B + 60 * k)
	for (let k = 0; k < 30; k++) {
		assert.equal(big[k].tick, B + 60 * k, `big tick ${k}`)
		assert.deepEqual(Array.from(big[k].bytes), Array.from(small[k].bytes), `container bytes ${k}`)
	}
	const drain = (base: number, frames: { tick: number; bytes: Uint8Array }[]) => {
		const r = new VoiceAudioPath(M, 20000)
		const out: number[] = []
		for (let k = 0; k < frames.length; k++) {
			const res = r.ingestFrame({ captureMs: frames[k].tick, seq: k }, frames[k].bytes, frames[k].tick)
			assert.equal(res.ok, true, `ingest ${k} at base ${base}`)
			// Playout clock on the same timeline: a slot is due 300 ms after its tick.
			for (let f = r.pull(frames[k].tick + 300); f; f = r.pull(frames[k].tick + 300)) out.push(...Array.from(f))
		}
		for (let f = r.pull(frames[frames.length - 1].tick + 600); f; f = r.pull(frames[frames.length - 1].tick + 600)) out.push(...Array.from(f))
		const st = r.stats
		assert.equal(st.misaligned, 0)
		assert.equal(st.plcUsed, 0, 'no concealment on an in-order wall-clock stream')
		assert.equal(st.resynced, 0)
		r.close()
		return out
	}
	const a = drain(T0, small)
	const b = drain(B, big)
	assert.equal(b.length, a.length)
	assert.ok(a.length >= 30 * OPUS_FRAME_SAMPLES - OPUS_FRAME_SAMPLES, `decoded ${a.length} samples`)
	for (let i = 0; i < a.length; i++) assert.equal(b[i], a[i], `sample ${i}`)
})

console.log(`voice audio timeline tests passed (${results.length}): ${results.join(' | ')}`)
