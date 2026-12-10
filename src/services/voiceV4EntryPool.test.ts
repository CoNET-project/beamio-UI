/**
 * A-1: VoiceEntryPool constants + behaviour (item 18 / B6 §4).
 * Exercises the SDK source module directly so pool policy changes are covered here.
 */
import {
	ENTRY_FALLBACK_MIN_AVAILABLE,
	ENTRY_MAX_POSTS_PER_SEC,
	ENTRY_TRANSPORT_COOLDOWN_MS,
	ENTRY_TRANSPORT_FAIL_LIMIT,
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
} from '../../vendor/conet-chat-sdk/src/voice-entry-pool.ts'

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
		expect(ENTRY_TRANSPORT_COOLDOWN_MS).toBe(3000)
		expect(ENTRY_TRANSPORT_FAIL_LIMIT).toBe(3)
		expect(ENTRY_MAX_POSTS_PER_SEC).toBe(15)
		expect(ENTRY_FALLBACK_MIN_AVAILABLE).toBe(2)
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

	it('keeps a probe slot to one unmeasured entry', () => {
		const entries = ['a', 'b', 'c', 'd', 'e', 'f', 'g']
		const ewma = ms([['a', 100], ['b', 120], ['c', 300], ['d', 400], ['e', 500], ['f', 600]])
		const samples = n(entries.slice(0, 6).map((e) => [e, 3] as [string, number]))
		expect(entryLatencyBand(entries, ewma, samples, 23)).toEqual(['g'])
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
		const before = await pool.next(exclude)
		expect(before).toBeTruthy()
		for (let failure = 0; failure < ENTRY_TRANSPORT_FAIL_LIMIT; failure += 1) {
			pool.record(before!.domain, 0, false, 500, true, null, true, 100_000 + failure * 4_000)
		}
		for (let i = 0; i < 20; i += 1) {
			const next = await pool.next(exclude)
			expect(next).toBeTruthy()
			expect(next!.domain).not.toBe(before!.domain)
		}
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
		const first = await a.next(new Set())
		const b = new VoiceEntryPool<Node>(picker, rand)
		const second = await b.next(new Set())
		expect(first).toBeTruthy()
		expect(second).toBeTruthy()
		expect(first!.domain).not.toBe(second!.domain)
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

	it('falls back to one-off full-table picks without adding pool state', async () => {
		seed = 30
		const requested = new Set<string>()
		const trackedPicker = async (count: number, exclude: Set<string>) => {
			const fresh = await picker(count, exclude)
			fresh.forEach((node) => requested.add(node.domain))
			return fresh
		}
		const pool = new VoiceEntryPool<Node>(trackedPicker, rand)
		for (let i = 0; i < 80; i += 1) {
			const node = await pool.next(new Set(), 20_000 + i * 1_100)
			expect(node).toBeTruthy()
			pool.record(node!.domain, means[node!.domain], true, 200, true, null, false, 20_000 + i * 1_100)
			pool.disqualify(node!.domain)
			if (pool.size === 0) break
		}
		expect(requested.size).toBeGreaterThanOrEqual(ENTRY_POOL_MAX_TRIED)
		for (const domain of requested) pool.disqualify(domain)
		const poolSize = pool.size
		const triedDomains = new Set(requested)
		const fallback = await pool.next(new Set(), 120_000)
		expect(fallback).toBeTruthy()
		expect(triedDomains.has(fallback!.domain)).toBe(false)
		expect(pool.size).toBe(poolSize)
	})

	it('keeps sending within the latency band when every band entry reaches 15 POST/s', async () => {
		seed = 8
		const pool = new VoiceEntryPool<Node>(picker, rand)
		for (let i = 0; i < 180; i += 1) {
			const now = 50_000
			const node = await pool.next(new Set(), now)
			expect(node).toBeTruthy()
			pool.record(node!.domain, means[node!.domain], true, 200, true, null, false, now)
		}
		const atLimit = await pool.next(new Set(), 50_000)
		expect(atLimit).toBeTruthy()
	})

	it('ignores record calls for a domain outside this pool', async () => {
		const pool = new VoiceEntryPool<Node>(picker, rand)
		const first = await pool.next(new Set())
		expect(first).toBeTruthy()
		const size = pool.size
		pool.record('not-in-pool', 1, false, 500, true, null, true, 10_000)
		expect(pool.size).toBe(size)
	})
})
