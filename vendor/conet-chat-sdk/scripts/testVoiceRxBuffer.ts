// r7 receive-buffer scenarios S1–S12 (addendum-rx-buffer, addendum-rx-buffer-2). The receiver is a queue on the
// local clock: at most one 60 ms frame per 60 ms of local time, buffer re-primes when it runs dry, overflow drops the
// oldest audio. captureMs only gives relative position. Each scenario is reported on its own.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { loadOpusCodecModule, OPUS_FRAME_SAMPLES } from '../src/opus/opusCodec.ts'
import { VoiceAudioPath } from '../src/opus/voiceAudioPath.ts'

const M = await loadOpusCodecModule()
const POLL_MS = 20 // page pull cadence (chat.tsx)
const SHIFT_BASE = 3_600_000 // S7 origin for the shifted timeline (sender clock), so shifted values stay >= 0

const pcmFor = (k: number) => {
	const out = new Int16Array(OPUS_FRAME_SAMPLES)
	for (let i = 0; i < out.length; i++) out[i] = Math.round(5000 * Math.sin(((2 * Math.PI * (400 + (k % 7) * 37)) / 48000) * (i + k * 13)))
	return out
}
type Wire = { k: number; tick: number; bytes: Uint8Array }
let wireCache: Wire[] | null = null
function wire(n: number): Wire[] {
	if (wireCache && wireCache.length >= n) return wireCache.slice(0, n)
	const enc = new VoiceAudioPath(M, 20000)
	const out: Wire[] = []
	for (let k = 0; k < n; k++) {
		const e = enc.encode(pcmFor(k), 48000, 60 * k) // sender tick = 60 k on its own clock
		out.push({ k, tick: e.tick, bytes: e.bytes })
	}
	enc.close()
	wireCache = out
	return out
}

type Plan = {
	n: number
	lost?: Set<number>
	arrivalExtra?: (k: number) => number // local arrival delay of frame k (ms)
	captureExtra?: (k: number) => number // sender captureMs jump of frame k (ms)
	base?: number // sender clock origin
	clockShift?: number // whole-timeline shift of every captureMs (S7)
	stall?: { at: number; ms: number } // page pulls stop for ms
	horizonMs?: number
}
type Out = { t: number; pcm: Int16Array; tick: number }
type Sim = {
	outs: Out[]
	arrival: Map<number, number>
	kOfTick: Map<number, number>
	stats: Record<string, number>
	perTickMax: number
	lost: Set<number>
	n: number
}

function simulate(p: Plan): Sim {
	const w = wire(p.n)
	const shift = (p.base ?? 0) + (p.clockShift ?? 0)
	const lost = p.lost ?? new Set<number>()
	const capOf = (k: number) => w[k].tick + shift + (p.captureExtra?.(k) ?? 0)
	const arrival = new Map<number, number>()
	const kOfTick = new Map<number, number>()
	const queue: { at: number; k: number }[] = []
	for (let k = 0; k < p.n; k++) {
		kOfTick.set(capOf(k), k)
		if (lost.has(k)) continue
		const at = 60 * k + (p.arrivalExtra?.(k) ?? 0)
		arrival.set(k, at)
		queue.push({ at, k })
	}
	queue.sort((a, b) => a.at - b.at || a.k - b.k)
	const r = new VoiceAudioPath(M, 20000)
	const outs: Out[] = []
	let qi = 0
	let perTickMax = 0
	const horizon = p.horizonMs ?? 60 * p.n + 2000
	for (let now = 0; now <= horizon; now += POLL_MS) {
		while (qi < queue.length && queue[qi].at <= now) {
			const { k, at } = queue[qi++]
			void r.ingestFrame({ captureMs: capOf(k), seq: k }, w[k].bytes, at)
		}
		if (p.stall && now >= p.stall.at && now < p.stall.at + p.stall.ms) continue
		let got = 0
		for (let f = r.pull(now); f; f = r.pull(now)) {
			got++
			outs.push({ t: now, pcm: f, tick: r.lastPulledTick ?? NaN })
		}
		perTickMax = Math.max(perTickMax, got)
	}
	const stats = { ...(r.stats as unknown as Record<string, number>) }
	r.close()
	return { outs, arrival, kOfTick, stats, perTickMax, lost, n: p.n }
}

/** Delay of each accepted frame: play time minus its local arrival time. */
function delays(s: Sim): Map<number, number> {
	const d = new Map<number, number>()
	for (const o of s.outs) {
		const k = s.kOfTick.get(o.tick)
		if (k === undefined || s.lost.has(k) || !s.arrival.has(k)) continue
		d.set(k, o.t - (s.arrival.get(k) as number))
	}
	return d
}
const silentOutputs = (s: Sim) => s.outs.filter((o) => o.pcm.every((x) => x === 0)).length
const pcmHash = (s: Sim) => {
	const h = createHash('sha256')
	for (const o of s.outs) h.update(Buffer.from(o.pcm.buffer, o.pcm.byteOffset, o.pcm.byteLength))
	return h.digest('hex')
}
const presence = (s: Sim) => s.outs.map((o) => o.t).join(',')
const minOutGap = (s: Sim) => {
	let g = Infinity
	for (let i = 1; i < s.outs.length; i++) g = Math.min(g, s.outs[i].t - s.outs[i - 1].t)
	return g
}
const tailDelays = (s: Sim, count: number) => {
	const d = delays(s)
	const ks = [...d.keys()].sort((a, b) => a - b).slice(-count)
	return ks.map((k) => d.get(k) as number)
}
const metrics = (s: Sim) => {
	const d = [...delays(s).values()]
	return {
		frames: s.n,
		outputs: s.outs.length,
		overflow: s.stats.overflow,
		late: s.stats.late,
		dropped: s.stats.dropped,
		resets: s.stats.resets,
		rebuffers: s.stats.rebuffers,
		fec: s.stats.fecUsed,
		plc: s.stats.plcUsed,
		silentOutputs: silentOutputs(s),
		peakBufferedMs: s.stats.peakBufferedMs,
		minOutGapMs: Number.isFinite(minOutGap(s)) ? minOutGap(s) : null,
		delayMin: d.length ? Math.min(...d) : null,
		delayMax: d.length ? Math.max(...d) : null,
	}
}

const failures: string[] = []
const passes: string[] = []
const table: string[] = []
const check = (name: string, fn: () => void) => {
	try {
		fn()
		passes.push(name)
	} catch (ex) {
		failures.push(`${name}: ${(ex as Error).message.split('\n')[0]}`)
	}
}
const row = (name: string, m: object) => table.push(`${name} ${JSON.stringify(m)}`)

// S1: 1000 frames in order, no loss.
const S1 = simulate({ n: 1000 })
row('S1', metrics(S1))
check('S1 in order 1000 frames: overflow 0, reset 0, dropped 0, concealment 0, all played', () => {
	assert.equal(S1.stats.overflow, 0, 'overflow')
	assert.equal(S1.stats.resets, 0, 'resets')
	assert.equal(S1.stats.dropped, 0, 'dropped')
	assert.equal(S1.stats.plcUsed, 0, 'plc')
	assert.equal(S1.stats.fecUsed, 0, 'fec')
	assert.equal(S1.outs.length, 1000, 'played')
})

// S2: every 10th frame lost over 1000 frames; the last loss (slot 999) is the stream tail.
const s2lost = new Set<number>()
for (let k = 9; k < 1000; k += 10) s2lost.add(k)
const S2 = simulate({ n: 1000, lost: s2lost })
row('S2', metrics(S2))
check('S2 every 10th lost (1000 frames): overflow 0, reset 0, late 0, FEC 99 (tail excluded), PLC 0, no silent output', () => {
	assert.equal(S2.stats.overflow, 0, 'overflow')
	assert.equal(S2.stats.resets, 0, 'resets')
	assert.equal(S2.stats.late, 0, 'late')
	assert.equal(S2.stats.fecUsed, 99, 'fec')
	assert.equal(S2.stats.plcUsed, 0, 'plc')
	assert.equal(silentOutputs(S2), 0, 'silent outputs')
})
check('S2 delay of accepted frames is identical before and after the losses', () => {
	const d = delays(S2)
	const pre = [...d.entries()].filter(([k]) => k < 9).map(([, v]) => v)
	const post = [...d.entries()].filter(([k]) => k >= 10 && k < 999).map(([, v]) => v)
	assert.ok(pre.length > 0 && post.length > 0, 'no delays measured')
	const base = pre[0]
	for (const v of [...pre, ...post]) assert.equal(v, base, `delay ${v} != ${base}`)
})

// S3: two consecutive losses (120 ms): PLC then FEC. Three (180 ms): no concealment, one reset, delay not increased.
const S3a = simulate({ n: 200, lost: new Set([50, 51]) })
row('S3a', metrics(S3a))
check('S3a two consecutive losses: slot 50 PLC, slot 51 FEC, no silence, no reset', () => {
	assert.equal(S3a.stats.plcUsed, 1, 'plc')
	assert.equal(S3a.stats.fecUsed, 1, 'fec')
	assert.equal(S3a.stats.resets, 0, 'resets')
	assert.equal(silentOutputs(S3a), 0, 'silent')
})
const S3b = simulate({ n: 200, lost: new Set([50, 51, 52]) })
row('S3b', metrics(S3b))
check('S3b three consecutive losses: no concealment, exactly one reset, delay not increased', () => {
	assert.equal(S3b.stats.plcUsed, 0, 'plc')
	assert.equal(S3b.stats.fecUsed, 0, 'fec')
	assert.equal(S3b.stats.resets, 1, 'resets')
	const d = delays(S3b)
	const start = d.get(0) as number
	for (const [k, v] of d) if (k >= 53) assert.ok(v <= start, `frame ${k} delay ${v} > start ${start}`)
})

// S4: adjacent pair swapped on arrival: same order out, no drop, identical PCM to the in-order stream.
const S4 = simulate({ n: 200, arrivalExtra: (k) => (k === 100 ? 60 : k === 101 ? -60 : 0) })
const S4ref = simulate({ n: 200 })
row('S4', metrics(S4))
check('S4 swapped neighbours: no drop, no late, PCM identical to the in-order stream', () => {
	assert.equal(S4.stats.dropped, 0, 'dropped')
	assert.equal(S4.stats.late, 0, 'late')
	assert.equal(pcmHash(S4), pcmHash(S4ref), 'PCM hash')
})

// S5: sender silent 2 s, captureMs jumps 2100 at frame 100; 100 more frames afterwards.
const S5 = simulate({
	n: 200,
	arrivalExtra: (k) => (k >= 100 ? 2000 : 0),
	captureExtra: (k) => (k >= 100 ? 2040 : 0),
	horizonMs: 60 * 200 + 4000,
})
row('S5', metrics(S5))
check('S5 2 s silence: concealment <= 120 ms, frames 100..199 accepted and played, delay <= start', () => {
	const concealedMs = (S5.stats.plcUsed + S5.stats.fecUsed) * 60
	assert.ok(concealedMs <= 120, `concealed ${concealedMs} ms`)
	const d = delays(S5)
	const start = d.get(0) as number
	for (let k = 100; k < 200; k++) {
		assert.ok(d.has(k), `frame ${k} not played`)
		assert.ok((d.get(k) as number) <= start, `frame ${k} delay ${d.get(k)} > start ${start}`)
	}
})

// S6: all frames arrive on time, captureMs jumps +300 at frame 100 (sender re-syncs its clock).
const S6 = simulate({ n: 200, captureExtra: (k) => (k >= 100 ? 300 : 0) })
row('S6', metrics(S6))
check('S6 captureMs jumps 300 ms while arrivals stay on time: no concealment, all played, no extra delay', () => {
	assert.equal(S6.stats.plcUsed + S6.stats.fecUsed, 0, 'concealment')
	const d = delays(S6)
	const start = d.get(0) as number
	for (let k = 0; k < 200; k++) {
		assert.ok(d.has(k), `frame ${k} not played`)
		assert.ok((d.get(k) as number) <= start, `frame ${k} delay ${d.get(k)} > start ${start}`)
	}
})

// S7: whole-timeline clock shift of every captureMs (multiples of 60): −3600000, −5040, 0, +5040, +3600000.
// Reference: D = 0 at the same origin. Negative values are skipped where the origin cannot carry them (u64 wire).
const shifts = [-3_600_000, -5_040, 0, 5_040, 3_600_000]
const s7rows: string[] = []
for (const origin of [0, SHIFT_BASE]) {
	check(`S7 captureMs clock shift (origin ${origin}): PCM hash and output timing identical to D = 0 (S1 and S2)`, () => {
		for (const [label, plan] of [
			['S1', { n: 1000 }],
			['S2', { n: 1000, lost: s2lost }],
		] as const) {
			const ref = simulate({ ...plan, base: origin })
			assert.ok(ref.outs.length > 0, `${label} reference produced no output`)
			const h0 = pcmHash(ref)
			const t0 = presence(ref)
			for (const D of shifts) {
				if (origin + D < 0) continue
				const s = simulate({ ...plan, base: origin, clockShift: D })
				s7rows.push(`${label} origin=${origin} D=${D} hash=${pcmHash(s).slice(0, 12)} outputs=${s.outs.length} dropped=${s.stats.dropped}`)
				assert.equal(pcmHash(s), h0, `${label} D=${D} PCM hash`)
				assert.equal(presence(s), t0, `${label} D=${D} output timing`)
			}
		}
	})
}

// S8: delay step. After 100 frames every later frame arrives 400 ms (and 1000 ms) later. Frames are never dropped.
for (const step of [400, 1000]) {
	const S8 = simulate({ n: 300, arrivalExtra: (k) => (k >= 100 ? step : 0), horizonMs: 60 * 300 + 4000 })
	row(`S8-${step}`, metrics(S8))
	check(`S8 delay step +${step} ms: frames after the step dropped 0, all played, stable delay <= 360 ms`, () => {
		assert.equal(S8.stats.dropped, 0, 'dropped')
		assert.equal(S8.stats.late, 0, 'late')
		for (let k = 100; k < 300; k++) assert.ok(delays(S8).has(k), `frame ${k} not played`)
		for (const v of tailDelays(S8, 100)) assert.ok(v <= 360, `stable delay ${v} > 360`)
	})
}

// S9: jitter spike. 400 ms without frames after frame 100; the seven frames due in that window arrive together.
const S9 = simulate({
	n: 300,
	arrivalExtra: (k) => (k >= 100 && k < 107 ? 6400 - 60 * k : 0),
	horizonMs: 60 * 300 + 4000,
})
row('S9', metrics(S9))
check('S9 jitter spike: dropped 0, no new frame rejected, stable delay <= 480 ms', () => {
	assert.equal(S9.stats.dropped, 0, 'dropped')
	assert.equal(S9.stats.late, 0, 'late')
	for (const v of tailDelays(S9, 100)) assert.ok(v <= 480, `stable delay ${v} > 480`)
})

// S10: long burst. 2 s without frames after frame 100; frames 100..132 (33) arrive together; then normal rhythm.
const S10 = simulate({
	n: 200,
	arrivalExtra: (k) => (k < 100 ? 0 : k < 133 ? 8000 - 60 * k : 20),
	horizonMs: 60 * 200 + 4000,
})
row('S10', metrics(S10))
check('S10 long burst: buffered audio never above 480 ms, oldest dropped, no concealment, no new frame rejected, stable delay <= 480', () => {
	assert.ok((S10.stats.peakBufferedMs ?? Infinity) <= 480, `peak ${S10.stats.peakBufferedMs} ms`)
	assert.equal(S10.stats.plcUsed + S10.stats.fecUsed, 0, 'concealment')
	assert.equal(S10.stats.late, 0, 'late')
	const played = new Set([...delays(S10).keys()].filter((k) => k >= 100 && k < 133))
	assert.ok(!played.has(100) && played.has(132), `burst kept the newest: ${[...played].sort((a, b) => a - b).slice(0, 3)}`)
	for (const v of tailDelays(S10, 100)) assert.ok(v <= 480, `stable delay ${v} > 480`)
})

// S11: page stall. Frames keep arriving every 60 ms; the pulling side stops for 500 ms, then resumes.
const S11 = simulate({ n: 300, stall: { at: 6000, ms: 500 }, horizonMs: 60 * 300 + 4000 })
row('S11', metrics(S11))
check('S11 page stall 500 ms: at most one frame per 60 ms, buffer <= 480 ms, no new frame rejected, stable delay <= 480', () => {
	assert.ok(minOutGap(S11) >= 60, `min output gap ${minOutGap(S11)} ms`)
	assert.ok((S11.stats.peakBufferedMs ?? Infinity) <= 480, `peak ${S11.stats.peakBufferedMs} ms`)
	assert.equal(S11.stats.late, 0, 'late')
	for (const v of tailDelays(S11, 100)) assert.ok(v <= 480, `stable delay ${v} > 480`)
})

// S12: the first two frames arrive swapped: both play, output identical to S1 over the same frames.
const S12 = simulate({ n: 200, arrivalExtra: (k) => (k === 0 ? 60 : k === 1 ? -60 : 0) })
row('S12', metrics(S12))
check('S12 first two frames swapped before start: both played, PCM identical to S1', () => {
	assert.equal(S12.outs.length, 200, 'played')
	assert.equal(S12.stats.late, 0, 'late')
	assert.equal(pcmHash(S12), pcmHash(S1_200()), 'PCM hash')
})
function S1_200(): Sim {
	return simulate({ n: 200 })
}

// Steady cadence: at most one frame per poll in a steady stream.
const steady = simulate({ n: 300 })
row('CADENCE', { steadyPerTickMax: steady.perTickMax, minOutGapMs: minOutGap(steady) })
check('steady stream: at most one frame per poll and at least 60 ms between frames', () => {
	assert.equal(steady.perTickMax, 1, 'steady per-tick max')
	assert.ok(minOutGap(steady) >= 60, `min gap ${minOutGap(steady)}`)
})

console.log(table.join('\n'))
console.log(s7rows.join('\n'))
console.log(`voice rx buffer: ${passes.length} passed, ${failures.length} failed`)
for (const f of failures) console.log(`FAIL ${f}`)
if (failures.length) process.exitCode = 1
