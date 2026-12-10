/**
 * A-1: VoiceEntryPool constants + behaviour (item 18 / B6 §4).
 * Imports the built SDK module so jest stays on the same path as production.
 */
import {
	ENTRY_BAND_MIN_KEEP,
	ENTRY_BAND_MIN_SAMPLES,
	ENTRY_BAND_PROBE_EVERY,
	ENTRY_BAND_RATIO,
	ENTRY_BAND_SLACK_MS,
	ENTRY_BAND_WANT,
	ENTRY_POOL_MAX_TRIED,
	ENTRY_POOL_TARGET,
	VoiceEntryPool,
	entryLatencyBand,
	pickFromBand,
} from '../../vendor/conet-chat-sdk/dist/voice-entry-pool.js'

type Node = { domain: string }

describe('A-1 VoiceEntryPool constants (item 18)', () => {
	it('matches B6 §4 / continuation item 18 verbatim', () => {
		expect(ENTRY_POOL_TARGET).toBe(6)
		expect(ENTRY_POOL_MAX_TRIED).toBe(12)
		expect(ENTRY_BAND_MIN_SAMPLES).toBe(3)
		expect(ENTRY_BAND_RATIO).toBe(1.0)
		expect(ENTRY_BAND_SLACK_MS).toBe(50)
		expect(ENTRY_BAND_MIN_KEEP).toBe(2)
		expect(ENTRY_BAND_WANT).toBe(3)
		expect(ENTRY_BAND_PROBE_EVERY).toBe(8)
		expect(ENTRY_POOL_TARGET * ENTRY_BAND_MIN_SAMPLES).toBe(18)
	})
})

describe('A-1 entryLatencyBand', () => {
	const ms = (pairs: Array<[string, number]>) => new Map(pairs)
	const n = (pairs: Array<[string, number]>) => new Map(pairs)

	it('uses the full candidate set during warm-up (first 18 picks)', () => {
		const entries = ['a', 'b', 'c', 'd', 'e', 'f']
		expect(entryLatencyBand(entries, ms([]), n([]), 0)).toEqual(entries)
		expect(entryLatencyBand(entries, ms([['a', 300]]), n([['a', 3]]), 17)).toEqual(entries)
	})

	it('converges to the close group after warm-up', () => {
		const entries = ['a', 'b', 'c', 'd', 'e', 'f']
		const ewma = ms([['a', 300], ['b', 320], ['c', 345], ['d', 395], ['e', 600], ['f', 700]])
		const samples = n(entries.map((e) => [e, 5] as [string, number]))
		expect(entryLatencyBand(entries, ewma, samples, 18).sort()).toEqual(['a', 'b', 'c'])
	})
})

describe('A-1 VoiceEntryPool behaviour', () => {
	const means: Record<string, number> = {}
	const universe: Node[] = []
	for (let i = 0; i < 25; i += 1) {
		const domain = `e${i}`
		universe.push({ domain })
		means[domain] = 300 + ((i * 37) % 400)
	}
	let seed = 11
	const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648)
	const picker = async (count: number, exclude: Set<string>) => {
		const free = universe.filter((u) => !exclude.has(u.domain))
		const out: Node[] = []
		while (out.length < count && free.length) {
			out.push(free.splice(Math.floor(rand() * free.length), 1)[0])
		}
		return out
	}

	it('never returns excluded domains (relay / mailboxes) and drops failed entries', async () => {
		seed = 11
		const pool = new VoiceEntryPool<Node>(picker, rand)
		const exclude = new Set(['e0', 'e1', 'e2'])
		for (let i = 0; i < 40; i += 1) {
			const node = await pool.next(exclude)
			expect(node).toBeTruthy()
			expect(exclude.has(node!.domain)).toBe(false)
			pool.record(node!.domain, means[node!.domain], true)
		}
		const before = pool.snapshot().map((s) => s.domain)
		expect(before.length).toBeGreaterThan(0)
		pool.record(before[0], 0, false)
		expect(pool.snapshot().some((s) => s.domain === before[0])).toBe(false)
	})

	it('does not reuse the same entry twice in a row when the band has a choice', () => {
		let r = 0
		const rnd = () => ((r = (r * 9301 + 49297) % 233280) / 233280)
		let last: string | null = null
		for (let i = 0; i < 100; i += 1) {
			const pick = pickFromBand(['a', 'b', 'c'], last, rnd)
			expect(pick).not.toBe(last)
			last = pick
		}
	})

	it('starts a fresh pool per call (no cross-call retention)', async () => {
		seed = 99
		const a = new VoiceEntryPool<Node>(picker, rand)
		await a.next(new Set())
		const b = new VoiceEntryPool<Node>(picker, rand)
		await b.next(new Set())
		expect(a.snapshot().map((s) => s.domain).sort()).not.toEqual(b.snapshot().map((s) => s.domain).sort())
	})

	it('keeps the pool within target+2 while hunting for a close band', async () => {
		seed = 21
		const pool = new VoiceEntryPool<Node>(picker, rand)
		let maxSize = 0
		for (let i = 0; i < 400; i += 1) {
			const node = await pool.next(new Set())
			pool.record(node!.domain, means[node!.domain] + (rand() * 40 - 20), true)
			maxSize = Math.max(maxSize, pool.size)
		}
		expect(maxSize).toBeLessThanOrEqual(8)
	})
})
