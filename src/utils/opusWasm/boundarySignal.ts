/**
 * 60s four-segment boundary PCM (opus-boundary.json / D575b).
 * RNG advances only on noise segments; AM = noise * env (no extra scale).
 */

export const OPUS_BOUNDARY_SAMPLE_RATE = 48000
export const OPUS_BOUNDARY_FRAME_SAMPLES = 2880
export const OPUS_BOUNDARY_FRAME_COUNT = 1000
export const OPUS_BOUNDARY_SEED = 20261210
export const OPUS_BOUNDARY_FIRST_960_SHA256 =
	'96e4bfe323da7f8280ce986288e62fa4fe455421162b5842ee3a77c8aa4b56c0'

function nextU32Factory(seed: number): () => number {
	let state = (seed >>> 0) || 0x6d2b79f5
	return () => {
		let x = state >>> 0
		x = (x ^ ((x << 13) >>> 0)) >>> 0
		x = (x ^ (x >>> 17)) >>> 0
		x = (x ^ ((x << 5) >>> 0)) >>> 0
		state = x
		return x
	}
}

function quantizeI16(sampleF64: number): number {
	const y = Math.min(1.0, Math.max(-1.0, sampleF64))
	const s = y * 32767.0
	const q = s >= 0.0 ? Math.floor(s + 0.5) : -Math.floor(-s + 0.5)
	let i16 = q | 0
	if (i16 < -32768) i16 = -32768
	if (i16 > 32767) i16 = 32767
	return i16
}

/** Full 60s Int16LE mono PCM used by boundary encode/decode vectors. */
export function makeOpusBoundaryPcm(): Int16Array {
	const nextU32 = nextU32Factory(OPUS_BOUNDARY_SEED)
	const n = OPUS_BOUNDARY_FRAME_COUNT * OPUS_BOUNDARY_FRAME_SAMPLES
	const pcm = new Int16Array(n)
	const f0 = 100.0
	const f1 = 8000.0
	const T = 10.0
	const fullM1db = Math.pow(10.0, -1.0 / 20.0)
	const twoPi = 2.0 * Math.PI
	const sr = OPUS_BOUNDARY_SAMPLE_RATE
	for (let i = 0; i < n; i++) {
		const t = i / sr
		let sample = 0.0
		if (i < sr * 20) {
			const noise = nextU32() / 2147483648.0 - 1.0
			const env = 0.5 + 0.5 * Math.sin(twoPi * 4.0 * t)
			sample = noise * env
		} else if (i < sr * 30) {
			sample = 0.0
		} else if (i < sr * 40) {
			let u = (t - 30.0) / T
			if (u < 0.0) u = 0.0
			if (u > 1.0) u = 1.0
			const phase = twoPi * T * (f0 * u + 0.5 * (f1 - f0) * u * u)
			const phaseMod = phase - twoPi * Math.floor(phase / twoPi)
			sample = Math.sin(phaseMod)
		} else {
			const noise = nextU32() / 2147483648.0 - 1.0
			sample = noise * fullM1db
		}
		pcm[i] = quantizeI16(sample)
	}
	return pcm
}
