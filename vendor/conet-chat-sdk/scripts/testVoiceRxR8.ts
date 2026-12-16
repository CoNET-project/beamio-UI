// r8 W-1 and W-2 on the Opus receive queue (addendum-rx-tx-decouple, section 2).
// W-1: after the buffer ran dry and re-primed, a frame at or before the last frame handed out is late (dropped, counted).
// W-2: an overflow trim that drops more than 120 ms of audio resets the decoder once; a smaller trim does not.
import assert from 'node:assert/strict'
import { loadOpusCodecModule, OPUS_FRAME_SAMPLES } from '../src/opus/opusCodec.ts'
import { VoiceAudioPath } from '../src/opus/voiceAudioPath.ts'

const M = await loadOpusCodecModule()
const pcmFor = (k: number) => {
	const out = new Int16Array(OPUS_FRAME_SAMPLES)
	for (let i = 0; i < out.length; i++) out[i] = Math.round(4000 * Math.sin(((2 * Math.PI * (300 + (k % 5) * 41)) / 48000) * (i + k * 7)))
	return out
}
const enc = new VoiceAudioPath(M, 20000)
const containers = (n: number) => Array.from({ length: n }, (_, k) => enc.encode(pcmFor(k), 48000, 60 * k).bytes)
const results: string[] = []
const check = (name: string, fn: () => void) => {
	try {
		fn()
		results.push(`PASS ${name}`)
	} catch (ex) {
		results.push(`FAIL ${name}: ${(ex as Error).message.split('\n')[0]}`)
	}
}

// W-1
check('W-1 re-primed queue: frames at or before the last handed-out frame are late; newer frames are accepted', () => {
	const c = containers(45)
	const r = new VoiceAudioPath(M, 20000)
	let next = 0
	let played = 0
	for (let t = 0; t <= 4000; t += 20) {
		while (next < 40 && 60 * next <= t) {
			r.ingestFrame({ captureMs: 60 * next, seq: next }, c[next], t)
			next++
		}
		if (r.pull(t)) played++
	}
	assert.equal(played, 40, 'all 40 frames played (one per 60 ms, no overflow)')
	assert.equal(r.stats.overflow, 0, 'no overflow')
	assert.equal(r.lastPulledTick, 2340, 'last handed-out tick')
	assert.ok(r.stats.rebuffers >= 1, 'queue re-primed after running dry')
	const late0 = r.stats.late
	const t = 4000
	const a = r.ingestFrame({ captureMs: 2280, seq: 38 }, c[38], t)
	const b = r.ingestFrame({ captureMs: 2340, seq: 39 }, c[39], t)
	assert.equal(a.ok, false, 'frame 38 (behind the last handed-out frame) must not be accepted')
	assert.equal(b.ok, false, 'frame 39 (equal to the last handed-out frame) must not be accepted')
	assert.equal(r.stats.late - late0, 2, 'both late frames counted')
	const ok = r.ingestFrame({ captureMs: 2400, seq: 40 }, c[40], t)
	assert.equal(ok.ok, true, 'frame 40 (newer) accepted after re-prime')
	r.close()
})

// W-2
check('W-2 overflow episode dropping more than 120 ms resets the decoder once; a 120 ms episode does not', () => {
	const c = containers(16)
	const r = new VoiceAudioPath(M, 20000)
	for (let k = 0; k < 12; k++) r.ingestFrame({ captureMs: 60 * k, seq: k }, c[k], 0)
	assert.equal(r.stats.overflow, 4, 'four oldest frames dropped (240 ms)')
	assert.equal(r.stats.resets, 1, 'one decoder reset for the episode')
	r.ingestFrame({ captureMs: 720, seq: 12 }, c[12], 0)
	assert.equal(r.stats.resets, 1, 'continuing the same episode does not reset again')
	r.close()
	const s = new VoiceAudioPath(M, 20000)
	for (let k = 0; k < 10; k++) s.ingestFrame({ captureMs: 60 * k, seq: k }, c[k], 0)
	assert.equal(s.stats.overflow, 2, 'two frames dropped (120 ms)')
	assert.equal(s.stats.resets, 0, 'a 120 ms episode does not reset')
	s.close()
})

enc.close()
console.log(results.join('\n'))
const failed = results.filter((x) => x.startsWith('FAIL')).length
console.log(`voice rx r8 (W-1, W-2): ${results.length - failed} passed, ${failed} failed`)
if (failed) process.exitCode = 1
