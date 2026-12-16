import assert from 'node:assert/strict'
import { loadOpusCodecModule, OPUS_FRAME_SAMPLES } from '../src/opus/opusCodec.ts'
import { OpusVoiceAudio } from '../src/opus/opusVoiceAudio.ts'

const M = await loadOpusCodecModule()
const N = 22
const sender = new OpusVoiceAudio(M, 24000)
const pcm = new Int16Array(N * OPUS_FRAME_SAMPLES)
for (let i = 0; i < pcm.length; i++) pcm[i] = Math.round(6000 * Math.sin((2 * Math.PI * (300 + (i % 4000) / 10)) / 48000))
const wire: { tick: number; bytes: Uint8Array }[] = []
for (let f = 0; f < N; f++) wire.push({ tick: f * 60, bytes: sender.push(pcm.subarray(f * OPUS_FRAME_SAMPLES, (f + 1) * OPUS_FRAME_SAMPLES), 48000) })
sender.close()

// Arrival on the call clock: packet arrives at its tick, except swapped pairs (slot 4k+1 arrives 60 ms late).
// Lost slots: 9 (successor present -> FEC), 19 and 20 (19 has a lost successor -> PLC; 20 -> FEC from 21).
const receiver = new OpusVoiceAudio(M, 24000)
const arrivalAt = (w: { tick: number }, idx: number) => (idx % 4 === 0 ? w.tick + 60 : w.tick)
const lost = new Set([9, 19, 20])
const pending = wire.map((w, idx) => ({ w, idx })).filter(({ idx }) => !lost.has(idx))
const pulled: Int16Array[] = []
let firstEmitNow = -1
for (let now = 0; now < 60 * N + 1000; now += 60) {
	for (const { w, idx } of pending) if (arrivalAt(w, idx) <= now && !(w as { _done?: boolean })._done) {
		;(w as { _done?: boolean })._done = true
		assert.equal(receiver.receive(w.bytes, w.tick, now).ok, true)
	}
	for (let f = receiver.pull(now); f; f = receiver.pull(now)) { if (firstEmitNow < 0) firstEmitNow = now; pulled.push(f) }
}
const out = pulled
assert.ok(firstEmitNow >= 300, `first emit at ${firstEmitNow}`)
// Start delay: on a fresh object, nothing is due before firstTick + 300 ms.
const probe = new OpusVoiceAudio(M, 24000)
assert.equal(probe.receive(wire[0].bytes, 0, 0).ok, true)
assert.equal(probe.pull(299), null, 'start delay violated (spec 300 ms)')
assert.notEqual(probe.pull(300), null, 'first slot must be due at 300 ms')
probe.close()

assert.equal(out.length, N, `emitted ${out.length} of ${N}`)
for (const f of out) assert.equal(f.length, OPUS_FRAME_SAMPLES)
const s = receiver.stats
assert.equal(s.fecUsed, 2, `fec ${s.fecUsed}`)   // slot 9 and slot 20: successor present with bit0 -> FEC
assert.equal(s.plcUsed, 1, `plc ${s.plcUsed}`)   // slot 19: successor also lost -> PLC
assert.equal(s.rejected, 0)

// Malformed container: container error, no count increment, no crash.
const bad = receiver.receive(new Uint8Array([1, 2, 3]), 99999, 0)
assert.equal(bad.ok, false)
assert.equal((bad as { countIncrement: number }).countIncrement, 0)

// Closed object refuses further use.
receiver.close()
assert.throws(() => receiver.pull(10_000), /voice_audio_closed/)
assert.throws(() => receiver.receive(wire[0].bytes, 0, 0), /voice_audio_closed/)
console.log(`opus voice audio tests passed (emitted ${out.length}, fec ${s.fecUsed}, plc ${s.plcUsed})`)
