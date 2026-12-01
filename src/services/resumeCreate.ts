/**
 * 0.53.51: the decision to resume an onboarding create that was interrupted (R2271-DEF-CREATE-RESUME-1, design r1..r4).
 *
 * After a restart the device already holds the native key, so the entry gate goes straight to the home and never reaches the create page.
 * `resumeCreateCheck(eoa)` decides, for the wallet the gate just identified, whether the user must be sent back to the create page with the
 * tag locked. It sends the user back ONLY when all of these hold: this device has a pending record for the wallet, and the registry
 * says "unregistered" on TWO different hosts with the right chain id (condition A), and, when step 3 may have been sent, the minimum wait
 * has passed (condition B = B1 AND B2). Any failed, slow, mixed or odd answer is "uncertain": nothing is routed, nothing is cleared.
 *
 * This file is plain logic with injected reads and clocks so every branch is testable. It never logs a tag or an address.
 */
import { clearPendingCreateTag, readPendingCreateRecord, readPendingCreateRecordChecked, type PendingReadResult } from './pendingCreateTag'
import type { RegistrationState } from './beamio'

/** B1 without `a` (step 3 may have been sent; the request may sit in the server queue with the reply lost): 30 min of wall clock since `s`. */
export const RESUME_B1_NO_ACK_MS = 30 * 60_000
/** B1 with `a` (the server said ok:true: only an in-memory queue entry, not a chain write; a restart drops it and a gas-starved payer stalls the queue for days): 24 h since `a`, the upper bound. */
export const RESUME_B1_WITH_ACK_MS = 24 * 60 * 60_000
/** B2: two "unregistered" reads in this process, this far apart on the monotonic clock. */
export const RESUME_B2_READ_GAP_MS = 2 * 60_000
/** The whole check never holds the entry longer than this. */
export const RESUME_CHECK_TIMEOUT_MS = 8_000
const RECHECK_MIN_MS = 30_000
const RECHECK_MAX_MS = 5 * 60_000

export type ResumeVerdict =
	| { kind: 'none' }
	| { kind: 'resume'; tag: string }
	/** `cleared`: THIS check removed the pending record and read the removal back (false: the record is still there, someone else removed it, it could not be read, or the answer was not for the current record) */
	| { kind: 'registered'; cleared?: boolean }
	| { kind: 'uncertain'; why: string; recheckInMs: number }

export type ResumeDeps = {
	/** wall clock, ms */
	now: () => number
	/** monotonic clock, ms (performance.now): not moved by a clock change; may stand still while the device sleeps (that only makes the wait longer) */
	mono: () => number
	/** one host's registration state of (tag, wallet) */
	read: (rpcUrl: string, tag: string, eoa: string) => Promise<RegistrationState>
	primaryUrl: string
	secondaryUrl: string
	timeoutMs?: number
	/**
	 * The device wallet's own address from the trusted window channel (walletEoaAddress: result.eoa; works at G1 and G2). The page record's wallet is what the
	 * registry is asked about, but only the native wallet's answer says the page account and the native account are the same one. When given, a resume is
	 * routed only if it answers an address equal to the record's wallet; locked, unavailable, no answer, or another address: not routed (the home, record kept).
	 */
	nativeEoa?: () => Promise<{ kind: 'address'; eoa: string } | { kind: 'refused'; code: string } | null>
}

/**
 * the "unregistered" reads of this process (monotonic times); reset by anything that is not a consistent "unregistered".
 * r9: kept per pending record (wallet, tag, step 3 mark), not per wallet: the reads are evidence about the registry state of that tag, and another record of the
 * same wallet starts its own history.
 */
const unregisteredReads = new Map<string, number[]>()
const readsKey = (eoa: string, rec: { tag: string; s?: number }): string => `${eoa}|${rec.tag}|${rec.s ?? ''}`
/**
 * r10: how many times the history of a record was reset. A round that relies on the history while it waits for the device wallet checks, when the answer
 * comes, that no other round reset it meanwhile (a concurrent "unknown" takes the evidence away from the round that was already waiting).
 */
const resetEpochs = new Map<string, number>()
const epochOf = (key: string): number => resetEpochs.get(key) ?? 0
const resetReads = (key: string): void => {
	unregisteredReads.delete(key)
	resetEpochs.set(key, epochOf(key) + 1)
}

export function resetResumeCreateForTest(): void {
	unregisteredReads.clear()
	resetEpochs.clear()
	firedFor.clear()
	queued = null
}

/**
 * r11: the stamp of the B2 evidence of a record (how many times its history was reset). A resume route that is queued keeps the stamp of the evidence it was
 * made on; a later reset of that history (another round's "unknown") makes the stamp stale, and the queued route is not started.
 */
export const resumeEvidenceStamp = (eoaRaw: string, rec: { tag: string; s?: number }): number => epochOf(readsKey(eoaRaw.trim().toLowerCase(), rec))
export const resumeEvidenceValid = (eoaRaw: string, rec: { tag: string; s?: number }, stamp: number): boolean => resumeEvidenceStamp(eoaRaw, rec) === stamp

/** A synchronous local read: is there a pending record for this wallet at all? (the only thing the gate does when there is none) */
export function hasPendingCreateRecord(eoa: string): boolean {
	return readPendingCreateRecord(eoa) !== null
}

const withTimeout = (p: Promise<RegistrationState>, ms: number): Promise<RegistrationState> =>
	new Promise((resolve) => {
		const t = setTimeout(() => resolve('unknown'), ms)
		p.then(
			(v) => {
				clearTimeout(t)
				resolve(v)
			},
			() => {
				clearTimeout(t)
				resolve('unknown')
			},
		)
	})

/** The device wallet must be the record's wallet before a resume is routed. null: confirmed (or no source given); otherwise the uncertain verdict. */
async function nativeWalletGate(eoa: string, deps: ResumeDeps): Promise<ResumeVerdict | null> {
	if (!deps.nativeEoa) return null
	const ms = deps.timeoutMs ?? RESUME_CHECK_TIMEOUT_MS
	let answer: Awaited<ReturnType<NonNullable<ResumeDeps['nativeEoa']>>> = null
	try {
		answer = await new Promise((resolve) => {
			const t = setTimeout(() => resolve(null), ms)
			deps.nativeEoa!().then(
				(v) => {
					clearTimeout(t)
					resolve(v)
				},
				() => {
					clearTimeout(t)
					resolve(null)
				},
			)
		})
	} catch {
		answer = null
	}
	if (answer && answer.kind === 'address') {
		if (answer.eoa.trim().toLowerCase() === eoa) return null
		return { kind: 'uncertain', why: 'native_eoa_mismatch', recheckInMs: RECHECK_MAX_MS }
	}
	return { kind: 'uncertain', why: 'native_eoa_unavailable', recheckInMs: RECHECK_MIN_MS * 2 }
}

/**
 * r7: `canAct` says whether the caller still owns this check when its answer arrives (a newer read, a decision, an unmount or another entry since is "no").
 * The verdict is always reported; the one side effect of the check, clearing the pending record on a registered answer, is done only for an owner, and only
 * if the record is still the one that was read (another create operation may have replaced it while the registry was being read).
 */
export async function resumeCreateCheck(eoaRaw: string, deps: ResumeDeps, canAct?: () => boolean, given?: PendingReadResult): Promise<ResumeVerdict> {
	const eoa = eoaRaw.trim().toLowerCase()
	// r12: "no record" is only an answer when the storage was read and holds none for this wallet; a storage that cannot be read, or a damaged one, is uncertain.
	// r13: `given` is the read the caller already made for this entry (the verdict and the record identity are about that one read; it is not read again here).
	const first = given ?? readPendingCreateRecordChecked(eoa)
	if (!first.ok) return { kind: 'uncertain', why: first.reason === 'unreadable' ? 'storage_unreadable' : 'record_corrupt', recheckInMs: RECHECK_MIN_MS }
	const rec = first.rec
	if (!rec) return { kind: 'none' }
	const ms = deps.timeoutMs ?? RESUME_CHECK_TIMEOUT_MS
	const [p, q] = await Promise.all([withTimeout(deps.read(deps.primaryUrl, rec.tag, eoa), ms), withTimeout(deps.read(deps.secondaryUrl, rec.tag, eoa), ms)])
	const key = readsKey(eoa, rec)
	// r9/r11: a check that no longer owns its result, or whose record is no longer the current one (another tag, a changed mark, a record that is gone or could
	// not be read), is not evidence for the current record: it adds nothing to the history, removes nothing from it, clears nothing, and routes nothing.
	const live = (): boolean => (!canAct || canAct()) && recordUnchanged(eoa, rec)
	const stale = (): ResumeVerdict => ({ kind: 'uncertain', why: canAct && !canAct() ? 'not_owner' : 'record_changed', recheckInMs: RECHECK_MIN_MS })
	// positive evidence is enough on its own: the registry holds this account, so there is nothing to resume. The observation is always reported; what it may do
	// to the record and to the history is decided by `live` (the current record, still owned), and `cleared` says whether this call really removed the record.
	if (p === 'registered' || q === 'registered') {
		let cleared = false
		if (live()) {
			resetReads(key)
			cleared = clearPendingCreateRecordIfUnchanged(eoa, rec)
		}
		return { kind: 'registered', cleared }
	}
	if (!live()) return stale()
	// condition A: both hosts say "unregistered"
	if (!(p === 'unregistered' && q === 'unregistered')) {
		resetReads(key)
		return { kind: 'uncertain', why: p === 'unknown' || q === 'unknown' ? 'read_failed' : 'hosts_differ', recheckInMs: RECHECK_MIN_MS * 2 }
	}
	// step 3 never sent (no `s`), or an older record (`s` unknown): condition A alone
	if (rec.legacy || rec.s === undefined) {
		const blocked = await nativeWalletGate(eoa, deps)
		if (!live()) return stale()
		if (blocked) return blocked
		resetReads(key)
		return stampedResume(eoa, rec, key)
	}
	// condition B: B1 (wall clock) AND B2 (two reads in this process, apart on the monotonic clock)
	const now = deps.now()
	const base = rec.a ?? rec.s
	if (now < base) {
		resetReads(key)
		return { kind: 'uncertain', why: 'clock_went_back', recheckInMs: RECHECK_MAX_MS }
	}
	const reads = unregisteredReads.get(key) ?? []
	reads.push(deps.mono())
	if (reads.length > 10) reads.shift()
	unregisteredReads.set(key, reads)
	const epoch0 = epochOf(key)
	const b1Need = rec.a !== undefined ? RESUME_B1_WITH_ACK_MS : RESUME_B1_NO_ACK_MS
	const b1Left = b1Need - (now - base)
	const b2Left = reads.length >= 2 ? RESUME_B2_READ_GAP_MS - (reads[reads.length - 1] - reads[0]) : RESUME_B2_READ_GAP_MS
	if (b1Left <= 0 && b2Left <= 0) {
		const blocked = await nativeWalletGate(eoa, deps)
		if (!live()) return stale()
		// r10: the evidence this round relied on may have been reset by a concurrent round while the device wallet was asked
		if (epochOf(key) !== epoch0) return { kind: 'uncertain', why: 'evidence_reset', recheckInMs: RECHECK_MIN_MS }
		if (blocked) return blocked
		resetReads(key)
		return stampedResume(eoa, rec, key)
	}
	const wait = Math.max(b1Left, b2Left, RECHECK_MIN_MS)
	return { kind: 'uncertain', why: b1Left > 0 ? 'min_wait' : 'second_read_pending', recheckInMs: Math.min(wait, RECHECK_MAX_MS) }
}

type PendingRead = NonNullable<ReturnType<typeof readPendingCreateRecord>>
/** r8: is the pending record still the one that was read (same tag, same step marks)? */
const recordUnchanged = (eoa: string, read: PendingRead): boolean => {
	// r13: the checked read; a record that cannot be read or is damaged is not known to be unchanged
	const now = readPendingCreateRecordChecked(eoa)
	return now.ok && !!now.rec && now.rec.tag === read.tag && now.rec.s === read.s && now.rec.a === read.a
}
/**
 * r12: a resume verdict leaves this service with the B2 stamp it was made on (kept by the verdict object itself, so the verdict's shape is unchanged). Whoever
 * receives it checks THAT stamp: a reset that happens between the verdict and its receipt makes it stale; the receiver never samples a newer one.
 */
const verdictStamps = new WeakMap<object, number>()
export const resumeVerdictStamp = (v: ResumeVerdict): number | undefined => verdictStamps.get(v)
const stampedResume = (eoa: string, rec: PendingRead, key: string): ResumeVerdict => {
	const v = resumeOrChanged(eoa, rec)
	if (v.kind === 'resume') verdictStamps.set(v, epochOf(key))
	return v
}
/** r8: a resume verdict is for the record it was read for; if another operation replaced it meanwhile, the old verdict routes nothing (uncertain: check the new record again) */
const resumeOrChanged = (eoa: string, rec: PendingRead): ResumeVerdict =>
	recordUnchanged(eoa, rec) ? { kind: 'resume', tag: rec.tag } : { kind: 'uncertain', why: 'record_changed', recheckInMs: RECHECK_MIN_MS }

/** r11: true only when this call removed the record and the removal reads back (an unreadable storage, a record that is not the one read, or a removal that did not take is false) */
function clearPendingCreateRecordIfUnchanged(eoa: string, read: PendingRead): boolean {
	try {
		const before = readPendingCreateRecordChecked(eoa)
		if (!before.ok || !before.rec || before.rec.tag !== read.tag || before.rec.s !== read.s || before.rec.a !== read.a) return false
		clearPendingCreateTag(eoa)
		const after = readPendingCreateRecordChecked(eoa)
		return after.ok && after.rec === null
	} catch {
		/* a failed clear leaves the record; the next check clears it */
		return false
	}
}

// ---- the resume route as an event: once per wallet per process, never while the user is busy ---------------------------------------------

/** wallets for which a resume route was already started in this process */
const firedFor = new Set<string>()
let queued: { eoa: string; tag: string; canRoute?: () => boolean } | null = null

/** Marks the wallet as routed in this process. Returns true when it was already marked (a repeat must be ignored). */
export function markResumeFired(eoa: string): boolean {
	const k = eoa.trim().toLowerCase()
	const was = firedFor.has(k)
	firedFor.add(k)
	return was
}

/** True when a resume route was already started for this wallet in this process (read only). */
export const hasResumeFired = (eoa: string): boolean => firedFor.has(eoa.trim().toLowerCase())
/** Forgets the routed mark for the wallet: called when its resume page has ended (completed or closed), so a later interrupted create can route again. */
export const clearResumeFired = (eoa: string): void => {
	firedFor.delete(eoa.trim().toLowerCase())
}

export type ResumeBusyProbe = () => boolean
const busyProbes = new Set<ResumeBusyProbe>()
/** A signal that the user is busy (a call, the settings, the passcode screen, a native flow, the create page itself). Returns the remover. */
export function registerResumeBusyProbe(probe: ResumeBusyProbe): () => void {
	busyProbes.add(probe)
	return () => {
		busyProbes.delete(probe)
	}
}
/** How many busy probes are registered (the gate registers none in a browser). */
export const resumeBusyProbeCount = (): number => busyProbes.size
export const isIdleForResume = (): boolean => {
	for (const p of busyProbes) {
		try {
			if (p()) return false
		} catch {
			return false
		}
	}
	return true
}

/**
 * The later route (after the home is shown): `start` is called at most once per wallet per process, and only when idle; when busy the
 * request waits in a one-entry queue until `flushQueuedResume` is called on an idle signal. A request for a wallet already routed is dropped.
 */
export function requestResumeRoute(eoa: string, tag: string, start: (eoa: string, tag: string) => void, canRoute?: () => boolean): 'started' | 'queued' | 'dropped' {
	const k = eoa.trim().toLowerCase()
	if (firedFor.has(k)) return 'dropped'
	// r7: a request whose entry is no longer the accepted one is dropped; a queued one is asked again when the idle signal comes
	if (canRoute && !canRoute()) return 'dropped'
	if (!isIdleForResume()) {
		queued = { eoa: k, tag, canRoute }
		return 'queued'
	}
	firedFor.add(k)
	queued = null
	start(k, tag)
	return 'started'
}

/** Called on an idle signal (route change, call end, unlock, flow end, foreground, the visible poll). */
export function flushQueuedResume(start: (eoa: string, tag: string) => void): 'started' | 'idle' | 'busy' {
	if (!queued) return 'idle'
	if (firedFor.has(queued.eoa) || (queued.canRoute && !queued.canRoute())) {
		queued = null
		return 'idle'
	}
	if (!isIdleForResume()) return 'busy'
	const q = queued
	queued = null
	firedFor.add(q.eoa)
	start(q.eoa, q.tag)
	return 'started'
}

export function hasQueuedResume(): boolean {
	return queued !== null
}
