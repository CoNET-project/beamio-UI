/**
 * Entries for one call's media frames (same rules as the iOS / Android shells'
 * `BeamioEntryLatencyBand`).
 *
 * Every frame still goes through a random entry, but only among a few entries
 * picked at random for this call whose post times are close to the fastest.
 * Mixing a 300 ms entry with a 700 ms one put a third of the frames out of
 * order at the peer (2026-11-05: post time spread ~150 ms with random entries,
 * ~20 ms within a band). A new call picks a new set.
 *
 * Privacy: the candidate set is narrowed per call to the measured fast entries
 * (random candidates, at most 12 tried per call, frames on entries within 50 ms
 * of each other, the fastest such group); the entry still changes frame to
 * frame (never twice in a row) and the set is thrown away when the call ends.
 */

/** Post-time samples an entry needs before it is judged. */
export const ENTRY_BAND_MIN_SAMPLES = 3
/**
 * Kept: average ≤ fastest × ratio + slack. Narrower than one 80 ms frame, so
 * frames on different band entries rarely overtake each other.
 */
export const ENTRY_BAND_RATIO = 1.0
export const ENTRY_BAND_SLACK_MS = 50
/** Never fewer than this many entries in the band. */
export const ENTRY_BAND_MIN_KEEP = 2
/** Look for more candidates until this many are close to the fastest. */
export const ENTRY_BAND_WANT = 3
/** One pick in this many measures a not-yet-measured candidate. */
export const ENTRY_BAND_PROBE_EVERY = 8
/** Entries tried at the start of a call (and refilled to). */
export const ENTRY_POOL_TARGET = 6
/** Candidates tried per call at most while looking for close entries. */
export const ENTRY_POOL_MAX_TRIED = 12
/** A transport-failed entry is temporarily skipped for this long. */
export const ENTRY_TRANSPORT_COOLDOWN_MS = 3000
/** Counted transport failures before an entry leaves the call pool. */
export const ENTRY_TRANSPORT_FAIL_LIMIT = 3
/** Soft per-entry POST limit over a rolling second. */
export const ENTRY_MAX_POSTS_PER_SEC = 15
/** Minimum usable entries that keep media selection in the measured band. */
export const ENTRY_FALLBACK_MIN_AVAILABLE = 2
const ENTRY_POOL_MIN = 3
const EWMA_KEEP = 0.7

/** C1b dynamic band floor: max(2, ceil(call POSTs/s / 15)). */
function entryRateBandMinKeep(callPostsPerSec: number): number {
	return Math.max(ENTRY_BAND_MIN_KEEP, Math.ceil(Math.max(0, callPostsPerSec) / ENTRY_MAX_POSTS_PER_SEC))
}

/**
 * Entries allowed to carry the next frame. `pickIndex` counts picks in this call.
 * Warm-up (first target × min-samples picks, or fewer than two measured): all.
 */
export function entryLatencyBand(
	entries: string[],
	ewma: ReadonlyMap<string, number>,
	samples: ReadonlyMap<string, number>,
	pickIndex: number,
	poolTarget = ENTRY_POOL_TARGET,
): string[] {
	if (entries.length <= ENTRY_BAND_MIN_KEEP) return entries
	const measured = entries.filter((e) => (samples.get(e) ?? 0) >= ENTRY_BAND_MIN_SAMPLES)
	if (pickIndex < poolTarget * ENTRY_BAND_MIN_SAMPLES || measured.length < ENTRY_BAND_MIN_KEEP) return entries
	const group = closeGroup(measured, ewma)
	const keep = group.length >= ENTRY_BAND_MIN_KEEP ? group : sortedByTime(measured, ewma).slice(0, ENTRY_BAND_MIN_KEEP)
	const unmeasured = entries.filter((e) => (samples.get(e) ?? 0) < ENTRY_BAND_MIN_SAMPLES)
	if (unmeasured.length && pickIndex % ENTRY_BAND_PROBE_EVERY === ENTRY_BAND_PROBE_EVERY - 1) {
		return [unmeasured[Math.floor(pickIndex / ENTRY_BAND_PROBE_EVERY) % unmeasured.length]]
	}
	return keep
}

function sortedByTime(entries: string[], ewma: ReadonlyMap<string, number>): string[] {
	return entries.slice().sort((a, b) => (ewma.get(a) ?? Infinity) - (ewma.get(b) ?? Infinity))
}

/**
 * The fastest group of entries whose times lie within the band of its first
 * (fastest) member and that has at least two members; else the fastest alone.
 * A lone fast entry does not pull a much slower partner into the band.
 */
function closeGroup(measured: string[], ewma: ReadonlyMap<string, number>): string[] {
	const sorted = sortedByTime(measured, ewma)
	for (let i = 0; i < sorted.length; i += 1) {
		const anchor = ewma.get(sorted[i]) ?? Infinity
		const limit = anchor * ENTRY_BAND_RATIO + ENTRY_BAND_SLACK_MS
		const group = sorted.slice(i).filter((e) => (ewma.get(e) ?? Infinity) <= limit)
		if (group.length >= ENTRY_BAND_MIN_KEEP) return group
	}
	return sorted.slice(0, 1)
}

/** Measured entries in the band (the close group; one entry when none pairs up). */
export function entriesCloseToFastest(
	entries: string[],
	ewma: ReadonlyMap<string, number>,
	samples: ReadonlyMap<string, number>,
): string[] {
	const measured = entries.filter((e) => (samples.get(e) ?? 0) >= ENTRY_BAND_MIN_SAMPLES)
	if (!measured.length) return []
	return closeGroup(measured, ewma)
}

/** Random member of `band`, not `last` when there is a choice. */
export function pickFromBand(band: string[], last: string | null, random: () => number = Math.random): string | null {
	if (!band.length) return null
	const choices = band.length > 1 && last !== null ? band.filter((e) => e !== last) : band
	const list = choices.length ? choices : band
	return list[Math.min(list.length - 1, Math.floor(random() * list.length))]
}

/** Per-call entry pool for media frames. Holds no state beyond the call. */
export class VoiceEntryPool<N extends { domain: string }> {
private warmupRoster: string[] | null = null;
private warmupIssued: Map<string, number> = new Map<string, number>();
private warmupBudgetLeft = 0;
private warmupSealed = false;
	private nodes: N[] = []
	private readonly ewma = new Map<string, number>()
	private readonly samples = new Map<string, number>()
	private readonly dropped = new Set<string>()
	private readonly transportFailCounts = new Map<string, number>()
	private readonly coolUntilMs = new Map<string, number>()
	private readonly postTimesMs = new Map<string, number[]>()
	private callPostTimesMs: number[] = []
	private last: string | null = null
	private pickIndex = 0
	private tried = 0
	private fullTableFallback = false
	private refilling: Promise<void> | null = null

	constructor(
		/** Random candidates, none in `exclude` (the SDK's healthy-entry picker). */
		private readonly pickCandidates: (count: number, exclude: Set<string>) => Promise<N[]>,
		private readonly random: () => number = Math.random,
	) {}

	get size(): number {
		return this.nodes.length
	}

	/** Entry for the next frame; never one in `exclude` (relay, mailboxes, already tried). */
	async next(exclude: Set<string>, nowMs = Date.now()): Promise<N | null> {
		this.expireCooldowns(nowMs)
		// Any selectable, finite measured entry overrides the sticky fallback.
		const hasSelectableMeasured = (): boolean =>
			this.nodes.some((n) => {
				const lat = this.ewma.get(n.domain)
				return this.selectable(n.domain, exclude, nowMs) && (this.samples.get(n.domain) ?? 0) >= ENTRY_BAND_MIN_SAMPLES && lat !== undefined && Number.isFinite(lat)
			})
		this.maybeEnterFullTableFallback(exclude, nowMs)
		if (this.fullTableFallback && !hasSelectableMeasured()) return this.nextFullTable(exclude, nowMs)
		if (this.nodes.filter((n) => this.selectable(n.domain, exclude, nowMs)).length < ENTRY_POOL_MIN) {
			await this.refill(exclude, false, nowMs)
		} else if (this.needsCloserEntries(exclude)) {
			await this.refill(exclude, true, nowMs)
		}
		this.expireCooldowns(nowMs)
		this.maybeEnterFullTableFallback(exclude, nowMs)
		if (this.fullTableFallback && !hasSelectableMeasured()) return this.nextFullTable(exclude, nowMs)
		const avail = this.nodes.filter((n) => this.selectable(n.domain, exclude, nowMs))
		if (!avail.length) return null
		const domains = avail.map((n) => n.domain)
		const measured = new Map<string, number>()
		for (const d of domains) {
			const lat = this.ewma.get(d)
			if ((this.samples.get(d) ?? 0) >= ENTRY_BAND_MIN_SAMPLES && lat !== undefined && Number.isFinite(lat)) {
				measured.set(d, lat)
			}
		}
		let pickBand: string[]
if (this.warmupRoster === null && domains.length > 0) {
  this.warmupRoster = domains.slice(0, 6);
  this.warmupBudgetLeft = this.warmupRoster.length * ENTRY_BAND_MIN_SAMPLES * 2;
}
const warmupRoster = this.warmupRoster ?? [];
if (warmupRoster.length > 0 && (warmupRoster.every((d) => measured.has(d)) || this.warmupBudgetLeft <= 0)) {
  this.warmupSealed = true;
}
const warmupEligible = warmupRoster.filter((d) => !measured.has(d) && domains.includes(d));
if (!this.warmupSealed && warmupEligible.length > 0) {
  const underCap = warmupEligible.filter((d) => this.postsInLastSecond(d, nowMs) < ENTRY_MAX_POSTS_PER_SEC);
  const pool = underCap.length > 0 ? underCap : warmupEligible;
  const pick = pool.reduce((a, b) => ((this.warmupIssued.get(b) ?? 0) < (this.warmupIssued.get(a) ?? 0) ? b : a));
  this.warmupIssued.set(pick, (this.warmupIssued.get(pick) ?? 0) + 1);
  this.warmupBudgetLeft -= 1;
  pickBand = [pick];
}
else
		if (measured.size > 0) {
			// Measured entries only: keep those within the fastest band, so probe slot, minKeep and band expansion cannot pull in cold or slow entries.
			let fastest = Infinity
			for (const lat of measured.values()) fastest = Math.min(fastest, lat)
			const limit = fastest * ENTRY_BAND_RATIO + ENTRY_BAND_SLACK_MS
			const bandDomains: string[] = []
			for (const [d, lat] of measured) {
				if (lat <= limit || lat === fastest) bandDomains.push(d)
			}
			const measuredUnderCap = bandDomains.filter((domain) => this.postsInLastSecond(domain, nowMs) < ENTRY_MAX_POSTS_PER_SEC)
			// If every eligible entry is at the soft cap, keep sending within the band.
			pickBand = measuredUnderCap.length ? measuredUnderCap : bandDomains
		} else {
			const band = entryLatencyBand(domains, this.ewma, this.samples, this.pickIndex)
			const isProbeSlot = this.isProbeBand(band, domains)
			const rateBand = this.expandBandForRate(band, domains, nowMs, isProbeSlot)
			const underCap = rateBand.filter((domain) => this.postsInLastSecond(domain, nowMs) < ENTRY_MAX_POSTS_PER_SEC)
			// If every eligible entry is at the soft cap, keep sending within the band.
			pickBand = underCap.length ? underCap : rateBand
		}
		this.pickIndex += 1
		const domain = pickFromBand(pickBand, this.last, this.random)
		if (domain === null) return null
		this.last = domain
		this.notePost(domain, nowMs)
		return avail.find((n) => n.domain === domain) ?? null
	}

	/** Record one POST outcome using the C1a business/transport distinction. */
	record(
		domain: string,
		ms: number,
		ok: boolean,
		httpStatus?: number | null,
		gotResponse = false,
		businessError?: string | null,
		frameHadOtherSuccess = false,
		nowMs = Date.now(),
	): void {
		if (this.dropped.has(domain) || !this.nodes.some((n) => n.domain === domain)) return
		if (gotResponse && httpStatus === 200 && (businessError ?? '').trim().length > 0) {
			return
		}
		if (!this.nodes.some((n) => n.domain === domain)) return
		if (ok) {
			this.coolUntilMs.delete(domain)
			if (!Number.isFinite(ms) || ms < 0) return
			const prev = this.ewma.get(domain)
			this.ewma.set(domain, prev === undefined ? ms : prev * EWMA_KEEP + ms * (1 - EWMA_KEEP))
			this.samples.set(domain, (this.samples.get(domain) ?? 0) + 1)
			return
		}
		this.coolUntilMs.set(domain, nowMs + ENTRY_TRANSPORT_COOLDOWN_MS)
		if (!frameHadOtherSuccess) return
		const failures = (this.transportFailCounts.get(domain) ?? 0) + 1
		this.transportFailCounts.set(domain, failures)
		if (failures >= ENTRY_TRANSPORT_FAIL_LIMIT) this.removeEntry(domain)
	}

	/** Diagnostics: entries in the pool with their average post time. */
	snapshot(): Array<{ domain: string; ms: number | null; samples: number }> {
		return this.nodes.map((n) => ({
			domain: n.domain,
			ms: this.ewma.has(n.domain) ? Math.round(this.ewma.get(n.domain) as number) : null,
			samples: this.samples.get(n.domain) ?? 0,
		}))
	}

	/** Remove an entry that is no longer eligible without treating it as a failure. */
	disqualify(domain: string): void {
		if (!this.nodes.some((n) => n.domain === domain)) return
		this.removeEntry(domain)
	}

	/**
	 * Fewer than three measured entries close to the fastest, every candidate
	 * measured, and the per-call budget not used up: try two more. Entries far
	 * outside the band then leave the pool so it stays small.
	 */
	private needsCloserEntries(exclude: Set<string>): boolean {
		if (this.tried >= ENTRY_POOL_MAX_TRIED) return false
		const avail = this.nodes.filter((n) => !exclude.has(n.domain)).map((n) => n.domain)
		if (avail.some((e) => (this.samples.get(e) ?? 0) < ENTRY_BAND_MIN_SAMPLES)) return false
		if (this.pickIndex < ENTRY_POOL_TARGET * ENTRY_BAND_MIN_SAMPLES) return false
		return entriesCloseToFastest(avail, this.ewma, this.samples).length < ENTRY_BAND_WANT
	}

	private selectable(domain: string, exclude: Set<string>, nowMs: number): boolean {
		return !exclude.has(domain) && !this.dropped.has(domain) && (this.coolUntilMs.get(domain) ?? 0) <= nowMs
	}

	private expireCooldowns(nowMs: number): void {
		for (const [domain, until] of this.coolUntilMs) if (until <= nowMs) this.coolUntilMs.delete(domain)
	}

	private maybeEnterFullTableFallback(exclude: Set<string>, nowMs: number): void {
		if (this.tried >= ENTRY_POOL_MAX_TRIED &&
			this.nodes.filter((n) => this.selectable(n.domain, exclude, nowMs)).length < ENTRY_FALLBACK_MIN_AVAILABLE) {
			this.fullTableFallback = true
		}
	}

	private async nextFullTable(exclude: Set<string>, nowMs: number): Promise<N | null> {
		const baseExcluded = new Set([...exclude, ...this.dropped])
		for (const [domain, until] of this.coolUntilMs) if (until > nowMs) baseExcluded.add(domain)
		const capped = new Set([...this.postTimesMs.keys()].filter((domain) =>
			!baseExcluded.has(domain) && this.postsInLastSecond(domain, nowMs) >= ENTRY_MAX_POSTS_PER_SEC,
		))
		const attempts: Set<string>[] = []
		const underCap = new Set([...baseExcluded, ...capped])
		if (this.last !== null) underCap.add(this.last)
		attempts.push(underCap)
		if (this.last !== null) attempts.push(new Set([...baseExcluded, ...capped]))
		if (capped.size) {
			const avoidLast = new Set(baseExcluded)
			if (this.last !== null) avoidLast.add(this.last)
			attempts.push(avoidLast, baseExcluded)
		}
		for (const excluded of attempts) {
			try {
				const candidates = await this.pickCandidates(1, excluded)
				const node = candidates.find((candidate) => !baseExcluded.has(candidate.domain))
				if (!node) continue
				this.last = node.domain
				this.notePost(node.domain, nowMs)
				return node
			} catch {
				return null
			}
		}
		return null
	}

	private isProbeBand(band: string[], avail: string[]): boolean {
		if (avail.length <= ENTRY_BAND_MIN_KEEP || band.length !== 1) return false
		const measured = avail.filter((domain) => (this.samples.get(domain) ?? 0) >= ENTRY_BAND_MIN_SAMPLES).length
		return this.pickIndex >= ENTRY_POOL_TARGET * ENTRY_BAND_MIN_SAMPLES && measured >= ENTRY_BAND_MIN_KEEP &&
			this.pickIndex % ENTRY_BAND_PROBE_EVERY === ENTRY_BAND_PROBE_EVERY - 1 &&
			(this.samples.get(band[0]) ?? 0) < ENTRY_BAND_MIN_SAMPLES
	}

	private expandBandForRate(band: string[], avail: string[], nowMs: number, isProbeSlot: boolean): string[] {
		if (!band.length) return band
		const expanded = band.slice()
		const ordered = sortedByTime(avail, this.ewma)
		const unthrottledProbe = isProbeSlot && band.length === 1 &&
			this.postsInLastSecond(band[0], nowMs) < ENTRY_MAX_POSTS_PER_SEC
		if (!unthrottledProbe) {
			const minKeep = entryRateBandMinKeep(this.callPostsInLastSecond(nowMs))
			while (expanded.length < minKeep) {
				const next = ordered.find((domain) => !expanded.includes(domain))
				if (!next) break
				expanded.push(next)
			}
		}
		while (expanded.length && expanded.every((domain) => this.postsInLastSecond(domain, nowMs) >= ENTRY_MAX_POSTS_PER_SEC)) {
			const next = ordered.find((domain) => !expanded.includes(domain))
			if (!next) break
			expanded.push(next)
		}
		return expanded
	}

	private callPostsInLastSecond(nowMs: number): number {
		this.callPostTimesMs = this.callPostTimesMs.filter((time) => nowMs - time < 1000)
		return this.callPostTimesMs.length
	}

	private postsInLastSecond(domain: string, nowMs: number): number {
		const recent = (this.postTimesMs.get(domain) ?? []).filter((time) => nowMs - time < 1000)
		this.postTimesMs.set(domain, recent)
		return recent.length
	}

	private notePost(domain: string, nowMs: number): void {
		const recent = (this.postTimesMs.get(domain) ?? []).filter((time) => nowMs - time < 1000)
		recent.push(nowMs)
		this.postTimesMs.set(domain, recent)
		this.callPostTimesMs = this.callPostTimesMs.filter((time) => nowMs - time < 1000)
		this.callPostTimesMs.push(nowMs)
	}

	private removeEntry(domain: string): void {
		this.nodes = this.nodes.filter((node) => node.domain !== domain)
		this.ewma.delete(domain)
		this.samples.delete(domain)
		this.coolUntilMs.delete(domain)
		this.transportFailCounts.delete(domain)
		this.postTimesMs.delete(domain)
		this.dropped.add(domain)
	}

	/** Back to the target size, or (`closer`) two more after dropping far entries. */
	private async refill(exclude: Set<string>, closer: boolean, nowMs: number): Promise<void> {
		if (this.refilling) return this.refilling
		this.refilling = (async () => {
			if (closer && this.nodes.length >= ENTRY_POOL_TARGET) {
				// Make room: drop measured entries outside the band (slowest first).
				const close = new Set(entriesCloseToFastest(this.nodes.map((n) => n.domain), this.ewma, this.samples))
				const far = this.nodes
					.filter((n) => !close.has(n.domain) && (this.samples.get(n.domain) ?? 0) >= ENTRY_BAND_MIN_SAMPLES)
					.sort((a, b) => (this.ewma.get(b.domain) ?? 0) - (this.ewma.get(a.domain) ?? 0))
				// Keep the pool at most target + 2 after adding two.
				for (const n of far.slice(0, Math.max(0, this.nodes.length - ENTRY_POOL_TARGET))) {
					this.nodes = this.nodes.filter((x) => x !== n)
					this.dropped.add(n.domain)
				}
			}
			const known = new Set<string>([...exclude, ...this.dropped, ...this.nodes.map((n) => n.domain)])
			const avail = this.nodes.filter((n) => this.selectable(n.domain, exclude, nowMs)).length
			const target = closer ? avail + 2 : ENTRY_POOL_TARGET
			const want = Math.min(target - avail, ENTRY_POOL_MAX_TRIED - this.tried)
			if (want <= 0) return
			try {
				const fresh = await this.pickCandidates(want, known)
				for (const n of fresh) {
					if (known.has(n.domain) || this.dropped.has(n.domain) || this.nodes.some((node) => node.domain === n.domain)) continue
					this.nodes.push(n)
					this.tried += 1
				}
			} catch {
				/* keep what we have */
			}
		})()
		try {
			await this.refilling
		} finally {
			this.refilling = null
		}
	}
}
