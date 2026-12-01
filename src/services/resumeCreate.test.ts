/**
 * The resume-create decision (0.53.51, design r1..r4): record, condition A (two hosts, both unregistered), condition B (B1 wall clock AND B2 two reads in
 * this process apart on the monotonic clock), the older string record, the clock going back, a hung read, and the idle-only event.
 * SYNTHETIC values only; reads and clocks are injected.
 */
import { clearPendingCreateTag, markPendingForwardAccepted, markPendingForwardSent, readPendingCreateRecord, readPendingCreateRecordChecked, writePendingCreateTag } from './pendingCreateTag'
import {
	RESUME_B1_NO_ACK_MS,
	RESUME_B1_WITH_ACK_MS,
	RESUME_B2_READ_GAP_MS,
	flushQueuedResume,
	hasPendingCreateRecord,
	isIdleForResume,
	markResumeFired,
	registerResumeBusyProbe,
	requestResumeRoute,
	resetResumeCreateForTest,
	resumeCreateCheck,
	resumeEvidenceStamp,
	resumeEvidenceValid,
	resumeVerdictStamp,
	type ResumeDeps,
} from './resumeCreate'
import type { RegistrationState } from './beamio'

const KEY = 'beamio.pendingCreateTag.v2'
const E = '0x' + '1'.repeat(40)
const TAG = 'synthtag'
const MIN = 60_000

let nowMs = 1_800_000_000_000
let monoMs = 10_000
let primary: RegistrationState | 'hang' = 'unregistered'
let secondary: RegistrationState | 'hang' = 'unregistered'
const reads: string[] = []

const deps = (over: Partial<ResumeDeps> = {}): ResumeDeps => ({
	now: () => nowMs,
	mono: () => monoMs,
	read: (url) => {
		reads.push(url)
		const v = url === 'P' ? primary : secondary
		return v === 'hang' ? new Promise<RegistrationState>(() => undefined) : Promise.resolve(v)
	},
	primaryUrl: 'P',
	secondaryUrl: 'S',
	timeoutMs: 20,
	nativeEoa: async () => ({ kind: 'address', eoa: E }), // the device wallet is the record's wallet unless a test says otherwise
	...over,
})

beforeEach(() => {
	localStorage.clear()
	resetResumeCreateForTest()
	nowMs = 1_800_000_000_000
	monoMs = 10_000
	primary = 'unregistered'
	secondary = 'unregistered'
	reads.length = 0
})

describe('no record: nothing is read', () => {
	it('returns none with no registry read at all', async () => {
		expect(hasPendingCreateRecord(E)).toBe(false)
		expect(await resumeCreateCheck(E, deps())).toEqual({ kind: 'none' })
		expect(reads).toEqual([])
	})
	it("another wallet's record does not count", async () => {
		writePendingCreateTag('0x' + '2'.repeat(40), TAG)
		expect(await resumeCreateCheck(E, deps())).toEqual({ kind: 'none' })
		expect(reads).toEqual([])
	})
})

describe('step 3 never sent (no s): condition A alone', () => {
	beforeEach(() => writePendingCreateTag(E, TAG))
	it('both hosts unregistered: resume at the FIRST read (one read, no wait)', async () => {
		expect(await resumeCreateCheck(E, deps())).toEqual({ kind: 'resume', tag: TAG })
		expect(reads.sort()).toEqual(['P', 'S']) // exactly one read per host
	})
	it.each([
		['the primary fails', 'unknown', 'unregistered'],
		['the second fails', 'unregistered', 'unknown'],
		['both fail', 'unknown', 'unknown'],
	] as const)('%s: uncertain, nothing routed, the record stays', async (_n, p, q) => {
		primary = p
		secondary = q
		const v = await resumeCreateCheck(E, deps())
		expect(v).toMatchObject({ kind: 'uncertain' })
		expect(readPendingCreateRecord(E)).not.toBeNull()
	})
	it('a hung host (never answers) is uncertain after the timeout, not a wait without end', async () => {
		secondary = 'hang'
		expect(await resumeCreateCheck(E, deps())).toMatchObject({ kind: 'uncertain', why: 'read_failed' })
	})
	it('registered on either host: the record is cleared and the verdict is registered', async () => {
		primary = 'unregistered'
		secondary = 'registered'
		expect(await resumeCreateCheck(E, deps())).toEqual({ kind: 'registered', cleared: true })
		expect(readPendingCreateRecord(E)).toBeNull()
		writePendingCreateTag(E, TAG)
		primary = 'registered'
		secondary = 'unregistered'
		expect(await resumeCreateCheck(E, deps())).toEqual({ kind: 'registered', cleared: true })
		expect(readPendingCreateRecord(E)).toBeNull()
	})
})

describe('older string record (s unknown): A alone, B counts as met', () => {
	beforeEach(() => localStorage.setItem(KEY, JSON.stringify({ [E]: TAG })))
	it('one read with both hosts unregistered routes', async () => {
		expect(await resumeCreateCheck(E, deps())).toEqual({ kind: 'resume', tag: TAG })
	})
	it('A not met (hosts differ): not routed', async () => {
		secondary = 'registered'
		expect(await resumeCreateCheck(E, deps())).toEqual({ kind: 'registered', cleared: true })
		localStorage.setItem(KEY, JSON.stringify({ [E]: TAG }))
		secondary = 'unknown'
		expect(await resumeCreateCheck(E, deps())).toMatchObject({ kind: 'uncertain' })
	})
})

describe('step 3 may have been sent (s): B1 (wall clock) AND B2 (two reads, monotonic gap)', () => {
	const sentAt = () => nowMs
	beforeEach(() => {
		writePendingCreateTag(E, TAG)
		markPendingForwardSent(E, sentAt())
	})

	it('a fresh s: not routed; the first read starts the B2 count', async () => {
		nowMs += 10_000
		expect(await resumeCreateCheck(E, deps())).toMatchObject({ kind: 'uncertain', why: 'min_wait' })
	})

	it('B1 met but B2 not (one read only, or two reads closer than 2 min): not routed', async () => {
		nowMs += RESUME_B1_NO_ACK_MS + MIN
		expect(await resumeCreateCheck(E, deps())).toMatchObject({ kind: 'uncertain', why: 'second_read_pending' })
		monoMs += RESUME_B2_READ_GAP_MS - 1000
		expect(await resumeCreateCheck(E, deps())).toMatchObject({ kind: 'uncertain', why: 'second_read_pending' })
	})

	it('B2 met but B1 not (two reads 2 min apart, still before 5 min since s): not routed', async () => {
		nowMs += 60_000
		await resumeCreateCheck(E, deps())
		monoMs += RESUME_B2_READ_GAP_MS + 1000
		nowMs += RESUME_B2_READ_GAP_MS + 1000
		expect(nowMs - sentAt()).toBeLessThan(RESUME_B1_NO_ACK_MS)
		expect(await resumeCreateCheck(E, deps())).toMatchObject({ kind: 'uncertain', why: 'min_wait' })
	})

	it('both met: B1 (>= 5 min since s) and B2 (second read >= 2 min after the first on the monotonic clock) route', async () => {
		nowMs += RESUME_B1_NO_ACK_MS + MIN
		await resumeCreateCheck(E, deps())
		monoMs += RESUME_B2_READ_GAP_MS
		nowMs += RESUME_B2_READ_GAP_MS
		expect(await resumeCreateCheck(E, deps())).toEqual({ kind: 'resume', tag: TAG })
	})

	it('wall clock moved FORWARD while the monotonic clock did not: B1 met, B2 not, so not routed', async () => {
		nowMs += RESUME_B1_NO_ACK_MS + MIN
		await resumeCreateCheck(E, deps())
		nowMs += 6 * MIN // the system time is set forward; performance.now did not move
		expect(await resumeCreateCheck(E, deps())).toMatchObject({ kind: 'uncertain', why: 'second_read_pending' })
	})

	it('wall clock went BACK (now < s): uncertain, whatever else', async () => {
		nowMs = sentAt() - 1000
		expect(await resumeCreateCheck(E, deps())).toMatchObject({ kind: 'uncertain', why: 'clock_went_back' })
	})

	it('a read that is not "unregistered" on both hosts resets the B2 count', async () => {
		nowMs += RESUME_B1_NO_ACK_MS + MIN
		await resumeCreateCheck(E, deps())
		monoMs += RESUME_B2_READ_GAP_MS + 1000
		secondary = 'unknown'
		await resumeCreateCheck(E, deps())
		secondary = 'unregistered'
		monoMs += 1000
		expect(await resumeCreateCheck(E, deps())).toMatchObject({ kind: 'uncertain', why: 'second_read_pending' })
	})

	const HOUR = 60 * MIN
	const boundary = async (afterMs: number) => {
		// first read after the wait, then a second read 2 min later (B2 met); the verdict of the second read decides
		nowMs += afterMs
		await resumeCreateCheck(E, deps())
		monoMs += RESUME_B2_READ_GAP_MS
		nowMs += RESUME_B2_READ_GAP_MS
		return resumeCreateCheck(E, deps())
	}

	it('without a, B1 is 30 min since s: 29 min does not route, 31 min does', async () => {
		expect(RESUME_B1_NO_ACK_MS).toBe(30 * MIN)
		expect(await boundary(27 * MIN)).toMatchObject({ kind: 'uncertain', why: 'min_wait' }) // 27 + 2 = 29 min
		resetResumeCreateForTest()
		nowMs = 1_800_000_000_000
		monoMs = 10_000
		expect(await boundary(29 * MIN)).toEqual({ kind: 'resume', tag: TAG }) // 29 + 2 = 31 min
	})

	it('with a (the server said ok:true) B1 is 24 h since a: 23 h does not route, 25 h does', async () => {
		markPendingForwardAccepted(E, sentAt())
		expect(RESUME_B1_WITH_ACK_MS).toBe(24 * HOUR)
		expect(await boundary(23 * HOUR - 2 * MIN)).toMatchObject({ kind: 'uncertain', why: 'min_wait' }) // 23 h
		resetResumeCreateForTest()
		nowMs = 1_800_000_000_000
		monoMs = 10_000
		expect(await boundary(25 * HOUR - 2 * MIN)).toEqual({ kind: 'resume', tag: TAG }) // 25 h
	})

	it('with a, the old 30 min and the old 5 min waits do not route', async () => {
		markPendingForwardAccepted(E, sentAt())
		expect(await boundary(60 * MIN)).toMatchObject({ kind: 'uncertain', why: 'min_wait' })
	})

	it('B1 counts from a when there is one (not from the earlier s)', async () => {
		nowMs += 40 * MIN
		markPendingForwardAccepted(E, nowMs - 10 * MIN)
		await resumeCreateCheck(E, deps())
		monoMs += RESUME_B2_READ_GAP_MS
		expect(await resumeCreateCheck(E, deps())).toMatchObject({ kind: 'uncertain', why: 'min_wait' })
	})
})

describe('the idle-only route event (D4)', () => {
	it('starts once per wallet per process; a repeat is dropped', () => {
		const start = jest.fn()
		expect(requestResumeRoute(E, TAG, start)).toBe('started')
		expect(requestResumeRoute(E, TAG, start)).toBe('dropped')
		expect(start).toHaveBeenCalledTimes(1)
	})

	it('a wallet already routed by the gate (markResumeFired) is dropped', () => {
		markResumeFired(E)
		const start = jest.fn()
		expect(requestResumeRoute(E, TAG, start)).toBe('dropped')
		expect(start).not.toHaveBeenCalled()
	})

	it.each(['a call', 'the settings', 'the unlock screen', 'a native flow', 'the create page'])('while %s is on it waits, and it starts on the next idle flush', (_what) => {
		let busy = true
		const off = registerResumeBusyProbe(() => busy)
		const start = jest.fn()
		expect(requestResumeRoute(E, TAG, start)).toBe('queued')
		expect(flushQueuedResume(start)).toBe('busy')
		expect(start).not.toHaveBeenCalled()
		busy = false
		expect(isIdleForResume()).toBe(true)
		expect(flushQueuedResume(start)).toBe('started')
		expect(start).toHaveBeenCalledWith(E, TAG)
		expect(flushQueuedResume(start)).toBe('idle')
		off()
	})

	it('a throwing probe counts as busy (never starts on a doubt)', () => {
		const off = registerResumeBusyProbe(() => {
			throw new Error('x')
		})
		expect(requestResumeRoute(E, TAG, jest.fn())).toBe('queued')
		off()
	})

	it('after a routed resume that completed (record cleared) there is no new route', async () => {
		writePendingCreateTag(E, TAG)
		markResumeFired(E)
		clearPendingCreateTag(E)
		expect(await resumeCreateCheck(E, deps())).toEqual({ kind: 'none' })
		expect(requestResumeRoute(E, TAG, jest.fn())).toBe('dropped')
	})
})

describe('the device wallet must be the record wallet before a resume is routed (walletEoaAddress, trusted window channel)', () => {
	const MIX = '0x' + 'aB'.repeat(20)
	const neverCalled = () => {
		const calls = { n: 0 }
		return { calls, fn: async () => { calls.n += 1; return { kind: 'address' as const, eoa: E } } }
	}
	it('the same wallet (any case): routed, at the first read when step 3 was never sent', async () => {
		writePendingCreateTag(E, TAG)
		expect(await resumeCreateCheck(E, deps({ nativeEoa: async () => ({ kind: 'address', eoa: E.toUpperCase().replace('0X', '0x') }) }))).toEqual({ kind: 'resume', tag: TAG })
	})
	it('the native answer in checksum (mixed) case, the record wallet in lower case: routed', async () => {
		writePendingCreateTag(MIX.toLowerCase(), TAG)
		expect(await resumeCreateCheck(MIX.toLowerCase(), deps({ nativeEoa: async () => ({ kind: 'address', eoa: MIX }) }))).toEqual({ kind: 'resume', tag: TAG })
	})
	it('the record wallet asked in mixed case, the native answer in lower case: routed', async () => {
		writePendingCreateTag(MIX.toLowerCase(), TAG)
		expect(await resumeCreateCheck(MIX, deps({ nativeEoa: async () => ({ kind: 'address', eoa: MIX.toLowerCase() }) }))).toEqual({ kind: 'resume', tag: TAG })
	})
	it('another wallet: not routed (home, record kept)', async () => {
		writePendingCreateTag(E, TAG)
		const v = await resumeCreateCheck(E, deps({ nativeEoa: async () => ({ kind: 'address', eoa: '0x' + '2'.repeat(40) }) }))
		expect(v).toMatchObject({ kind: 'uncertain', why: 'native_eoa_mismatch' })
		expect(readPendingCreateRecord(E)).not.toBeNull()
	})
	it.each([
		['locked', async () => ({ kind: 'refused' as const, code: 'locked' })],
		['unavailable', async () => ({ kind: 'refused' as const, code: 'unavailable' })],
		['no_key', async () => ({ kind: 'refused' as const, code: 'no_key' })],
		['origin_refused', async () => ({ kind: 'refused' as const, code: 'origin_refused' })],
		['no answer (null)', async () => null],
		['throws', async () => { throw new Error('x') }],
		['never answers', () => new Promise<null>(() => undefined)],
	])('%s: treated as "cannot get the wallet now": not routed, not a mismatch, not "no tag"', async (_n, nativeEoa) => {
		writePendingCreateTag(E, TAG)
		const v = await resumeCreateCheck(E, deps({ nativeEoa: nativeEoa as never }))
		expect(v).toMatchObject({ kind: 'uncertain', why: 'native_eoa_unavailable' })
		expect(readPendingCreateRecord(E)).not.toBeNull()
	})
	it('the B path (step 3 may have been sent) asks it too, only once B is met', async () => {
		writePendingCreateTag(E, TAG)
		markPendingForwardSent(E, nowMs)
		const n = neverCalled()
		nowMs += RESUME_B1_NO_ACK_MS + MIN
		await resumeCreateCheck(E, deps({ nativeEoa: n.fn }))
		expect(n.calls.n).toBe(0) // B2 not met yet: not asked
		monoMs += RESUME_B2_READ_GAP_MS
		nowMs += RESUME_B2_READ_GAP_MS
		expect(await resumeCreateCheck(E, deps({ nativeEoa: n.fn }))).toEqual({ kind: 'resume', tag: TAG })
		expect(n.calls.n).toBe(1)
	})
	it('not asked without a record, and not when the registry says registered or the hosts disagree', async () => {
		const n = neverCalled()
		await resumeCreateCheck(E, deps({ nativeEoa: n.fn }))
		writePendingCreateTag(E, TAG)
		secondary = 'registered'
		await resumeCreateCheck(E, deps({ nativeEoa: n.fn }))
		writePendingCreateTag(E, TAG)
		secondary = 'unknown'
		await resumeCreateCheck(E, deps({ nativeEoa: n.fn }))
		expect(n.calls.n).toBe(0)
	})
})

// r7 (2026-11-30): the registry's "registered" answer clears the pending record, and a queued route starts the create page. Both are side effects of a check that
// may answer after its caller was superseded (a newer read, a decision, an unmount) or after the record was replaced by another operation. They act only
// for the caller that still owns the check, and only on the record that was read.
describe('r7 the check and the queued route act only for their owner, on the record that was read', () => {
	it('registered answers after the caller lost ownership: the verdict is still reported, the pending record is NOT cleared', async () => {
		writePendingCreateTag(E, TAG)
		secondary = 'registered'
		let owner = true
		const check = resumeCreateCheck(E, deps(), () => owner)
		owner = false
		expect(await check).toEqual({ kind: 'registered', cleared: false })
		expect(readPendingCreateRecord(E)?.tag).toBe(TAG)
	})

	it('registered answers while another operation replaced the record (a new tag): the new record is kept even for an owner', async () => {
		writePendingCreateTag(E, TAG)
		secondary = 'registered'
		const check = resumeCreateCheck(E, deps({
			read: (url) => {
				if (url === 'S') writePendingCreateTag(E, 'newtag') // another create operation starts while the registry is being read
				return Promise.resolve(url === 'S' ? 'registered' : 'unregistered')
			},
		}), () => true)
		expect(await check).toEqual({ kind: 'registered', cleared: false })
		expect(readPendingCreateRecord(E)?.tag).toBe('newtag')
	})

	it('control: the owner, the record unchanged: the registered answer clears it', async () => {
		writePendingCreateTag(E, TAG)
		secondary = 'registered'
		expect(await resumeCreateCheck(E, deps(), () => true)).toEqual({ kind: 'registered', cleared: true })
		expect(readPendingCreateRecord(E)).toBeNull()
	})

	it('a queued route whose owner is lost before the idle signal is dropped, not started; an owner\'s queued route starts once', () => {
		const start = jest.fn()
		let owner = true
		const off = registerResumeBusyProbe(() => true)
		expect(requestResumeRoute(E, TAG, start, () => owner)).toBe('queued')
		owner = false
		off()
		expect(flushQueuedResume(start)).toBe('idle')
		expect(start).not.toHaveBeenCalled()
		// control
		resetResumeCreateForTest()
		const off2 = registerResumeBusyProbe(() => true)
		expect(requestResumeRoute(E, TAG, start, () => true)).toBe('queued')
		off2()
		expect(flushQueuedResume(start)).toBe('started')
		expect(start).toHaveBeenCalledTimes(1)
	})

	it('an immediate route request whose owner is already lost is dropped, not started', () => {
		const start = jest.fn()
		expect(requestResumeRoute(E, TAG, start, () => false)).toBe('dropped')
		expect(start).not.toHaveBeenCalled()
	})
})

// r8 (2026-11-30): a resume verdict is for the record that was read. When another operation replaced the pending record while the registry was being read,
// the old verdict is not a resume (nothing routes for a tag that is no longer pending): it is uncertain, to be checked again on the new record.
describe('r8 a resume verdict is for the record that was read', () => {
	it('both hosts unregistered, the record replaced (a new tag) while they were read: uncertain, not resume', async () => {
		writePendingCreateTag(E, TAG)
		const verdict = await resumeCreateCheck(E, deps({
			read: (url) => {
				if (url === 'S') writePendingCreateTag(E, 'newtag')
				return Promise.resolve('unregistered')
			},
		}))
		expect(verdict.kind).toBe('uncertain')
		expect(readPendingCreateRecord(E)?.tag).toBe('newtag')
	})

	it('control: the record unchanged: resume', async () => {
		writePendingCreateTag(E, TAG)
		expect(await resumeCreateCheck(E, deps())).toEqual({ kind: 'resume', tag: TAG })
	})
})

// r9 (2026-11-30): the B2 history (the "unregistered" reads of this process) is evidence about one pending record, not about a wallet. It is kept per record
// (wallet, tag, step 3 mark), and a check that no longer owns its result, or whose record was replaced while it ran, neither adds to it nor removes from it.
describe('r9 the B2 read history belongs to the record that was read', () => {
	const METB1 = RESUME_B1_NO_ACK_MS + MIN
	const startRecord = (tag: string) => {
		writePendingCreateTag(E, tag)
		markPendingForwardSent(E, nowMs - METB1) // B1 is met from the start: only B2 is under test
	}
	const round = (over: Partial<ResumeDeps> = {}, canAct?: () => boolean) => resumeCreateCheck(E, deps(over), canAct)

	it('control: the same record, two rounds a gap apart: the first waits, the second routes', async () => {
		startRecord(TAG)
		expect(await round()).toMatchObject({ kind: 'uncertain', why: 'second_read_pending' })
		monoMs += RESUME_B2_READ_GAP_MS
		expect(await round()).toEqual({ kind: 'resume', tag: TAG })
	})

	it('one round of evidence for the old record, then another tag replaces it: the new record\'s first round still waits; its second round routes', async () => {
		startRecord(TAG)
		expect(await round()).toMatchObject({ kind: 'uncertain', why: 'second_read_pending' })
		startRecord('newtag') // another create operation for the same wallet
		monoMs += RESUME_B2_READ_GAP_MS
		expect(await round()).toMatchObject({ kind: 'uncertain', why: 'second_read_pending' })
		monoMs += RESUME_B2_READ_GAP_MS
		expect(await round()).toEqual({ kind: 'resume', tag: 'newtag' })
	})

	it('a check that lost its owner answers "unregistered": it adds no read to the history (the next owner read is the first, not the second)', async () => {
		startRecord(TAG)
		await round({}, () => false)
		monoMs += RESUME_B2_READ_GAP_MS
		expect(await round()).toMatchObject({ kind: 'uncertain', why: 'second_read_pending' })
		monoMs += RESUME_B2_READ_GAP_MS
		expect(await round()).toEqual({ kind: 'resume', tag: TAG })
	})

	it('a check that lost its owner answers "unknown" (a reset): it does not erase the history the owner built', async () => {
		startRecord(TAG)
		expect(await round()).toMatchObject({ kind: 'uncertain', why: 'second_read_pending' })
		await round({ read: (url) => Promise.resolve(url === 'S' ? 'unknown' : 'unregistered') }, () => false)
		monoMs += RESUME_B2_READ_GAP_MS
		expect(await round()).toEqual({ kind: 'resume', tag: TAG })
	})

	it('the record is replaced while a round is being read: that round is not evidence for the new record', async () => {
		startRecord(TAG)
		const replaced = await round({
			read: (url) => {
				if (url === 'S') startRecord('newtag')
				return Promise.resolve('unregistered')
			},
		}, () => true)
		expect(replaced.kind).toBe('uncertain')
		monoMs += RESUME_B2_READ_GAP_MS
		expect(await round()).toMatchObject({ kind: 'uncertain', why: 'second_read_pending' })
		monoMs += RESUME_B2_READ_GAP_MS
		expect(await round()).toEqual({ kind: 'resume', tag: 'newtag' })
	})
})

// r10 (2026-11-30): the B2 evidence a round relies on is the evidence at the moment it routes. A concurrent round of the same record that resets the history
// (an "unknown" answer) while the first round waits for the device wallet's own answer takes that evidence away: the first round does not route on it.
describe('r10 a round does not route on evidence that another round reset while it waited for the device wallet', () => {
	const METB1 = RESUME_B1_NO_ACK_MS + MIN
	const startRecord = () => {
		writePendingCreateTag(E, TAG)
		markPendingForwardSent(E, nowMs - METB1)
	}
	it('round 2 waits for the native answer; round 3 answers unknown (a reset); round 2 does not route when the native answer arrives', async () => {
		startRecord()
		expect(await resumeCreateCheck(E, deps())).toMatchObject({ kind: 'uncertain', why: 'second_read_pending' })
		monoMs += RESUME_B2_READ_GAP_MS
		let answerNative: (v: { kind: 'address'; eoa: string }) => void = () => undefined
		const nativeHeld = () => new Promise<{ kind: 'address'; eoa: string }>((r) => {
			answerNative = r
		})
		const round2 = resumeCreateCheck(E, deps({ nativeEoa: nativeHeld }))
		await new Promise((r) => setTimeout(r, 5)) // the registry reads are done and the device wallet's answer is awaited
		// the concurrent round of the same record: one host does not answer (unknown): the B2 history is reset
		const round3 = await resumeCreateCheck(E, deps({ read: (url) => Promise.resolve(url === 'S' ? 'unknown' : 'unregistered') }))
		expect(round3).toMatchObject({ kind: 'uncertain' })
		answerNative({ kind: 'address', eoa: E })
		expect((await round2).kind).toBe('uncertain')
	})

	it('control: no concurrent reset: the same waiting round routes', async () => {
		startRecord()
		await resumeCreateCheck(E, deps())
		monoMs += RESUME_B2_READ_GAP_MS
		let answerNative: (v: { kind: 'address'; eoa: string }) => void = () => undefined
		const round2 = resumeCreateCheck(E, deps({ nativeEoa: () => new Promise((r) => { answerNative = r }) }))
		await new Promise((r) => setTimeout(r, 5))
		answerNative({ kind: 'address', eoa: E })
		expect(await round2).toEqual({ kind: 'resume', tag: TAG })
	})

	it('a registered answer for a record whose step 3 mark was updated (same tag) keeps the updated record', async () => {
		writePendingCreateTag(E, TAG)
		markPendingForwardSent(E, nowMs - 5 * MIN)
		const verdict = await resumeCreateCheck(E, deps({
			read: (url) => {
				if (url === 'S') markPendingForwardSent(E, nowMs - MIN) // the same tag, its step 3 mark updated
				return Promise.resolve(url === 'S' ? 'registered' : 'unregistered')
			},
		}), () => true)
		expect(verdict).toEqual({ kind: 'registered', cleared: false })
		expect(readPendingCreateRecord(E)?.tag).toBe(TAG)
	})
})

// r11 (2026-12-01): a registered answer touches the record and its B2 history only when it is the answer for the record that is current and it still owns the
// result; it reports whether THIS call removed the record (read back), so that nothing downstream takes a record that is still there, or that someone else
// removed, or that could not be read, for "cleared". A later reset of the evidence takes the queued route's evidence away.
describe('r11 the registered answer acts only on the current record, and says whether it cleared it', () => {
	const METB1 = RESUME_B1_NO_ACK_MS + MIN
	const startRecord = () => {
		writePendingCreateTag(E, TAG)
		markPendingForwardSent(E, nowMs - METB1)
	}
	const registeredRead = (during?: () => void): Partial<ResumeDeps> => ({
		read: (url) => {
			if (url === 'S') during?.()
			return Promise.resolve(url === 'S' ? 'registered' : 'unregistered')
		},
	})

	it('control: the owner, the record unchanged: registered clears it, read back, and says so', async () => {
		startRecord()
		expect(await resumeCreateCheck(E, deps(registeredRead()), () => true)).toEqual({ kind: 'registered', cleared: true })
		expect(readPendingCreateRecord(E)).toBeNull()
	})

	it('a stale registered answer (the same tag and step 3 mark, the ack mark updated meanwhile) changes neither the record nor its B2 history', async () => {
		startRecord()
		expect(await resumeCreateCheck(E, deps())).toMatchObject({ kind: 'uncertain', why: 'second_read_pending' })
		const verdict = await resumeCreateCheck(E, deps(registeredRead(() => markPendingForwardAccepted(E, nowMs - 25 * 60 * MIN))), () => true)
		// the behaviour first: the record is untouched and its B2 history stands (the next round, a gap later, is the second one and routes)
		expect(readPendingCreateRecord(E)?.a).toBeDefined()
		monoMs += RESUME_B2_READ_GAP_MS
		expect(await resumeCreateCheck(E, deps())).toEqual({ kind: 'resume', tag: TAG })
		expect(verdict).toEqual({ kind: 'registered', cleared: false })
	})

	it('a registered answer from a check that lost its owner changes neither the record nor its B2 history', async () => {
		startRecord()
		await resumeCreateCheck(E, deps())
		const verdict = await resumeCreateCheck(E, deps(registeredRead()), () => false)
		expect(readPendingCreateRecord(E)?.tag).toBe(TAG)
		monoMs += RESUME_B2_READ_GAP_MS
		expect(await resumeCreateCheck(E, deps())).toEqual({ kind: 'resume', tag: TAG })
		expect(verdict).toEqual({ kind: 'registered', cleared: false })
	})

	it('another round removed the record first: this call did not clear it', async () => {
		startRecord()
		expect(await resumeCreateCheck(E, deps(registeredRead(() => clearPendingCreateTag(E))), () => true)).toEqual({ kind: 'registered', cleared: false })
	})

	it('the local removal fails (the storage refuses it) and the record is still there: not cleared', async () => {
		startRecord()
		const refuse = jest.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
			throw new Error('storage refuses')
		})
		try {
			expect(await resumeCreateCheck(E, deps(registeredRead()), () => true)).toEqual({ kind: 'registered', cleared: false })
		} finally {
			refuse.mockRestore()
		}
		expect(readPendingCreateRecord(E)?.tag).toBe(TAG)
	})

	it('the local read fails (it looks like no record) at the time of the answer: not cleared', async () => {
		startRecord()
		let unreadable: jest.SpyInstance | undefined
		try {
			// the storage becomes unreadable while the registry is being read (after the check has read the record)
			const verdict = await resumeCreateCheck(E, deps(registeredRead(() => {
				unreadable = jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
					throw new Error('storage unreadable')
				})
			})), () => true)
			expect(verdict).toEqual({ kind: 'registered', cleared: false })
		} finally {
			unreadable?.mockRestore()
		}
		expect(readPendingCreateRecord(E)?.tag).toBe(TAG)
	})

	it('the evidence stamp of a record changes when another round resets its history; a queued route that kept the old stamp is no longer valid', async () => {
		startRecord()
		await resumeCreateCheck(E, deps())
		monoMs += RESUME_B2_READ_GAP_MS
		expect(await resumeCreateCheck(E, deps())).toEqual({ kind: 'resume', tag: TAG })
		const rec = readPendingCreateRecord(E)!
		const stamp = resumeEvidenceStamp(E, rec)
		expect(resumeEvidenceValid(E, rec, stamp)).toBe(true)
		await resumeCreateCheck(E, deps({ read: (url) => Promise.resolve(url === 'S' ? 'unknown' : 'unregistered') }))
		expect(resumeEvidenceValid(E, rec, stamp)).toBe(false)
	})
})

// r12 (2026-12-01): the first read of the record tells "no record" from "could not look" and from "damaged": only the first is `none`. A resume verdict leaves the
// service with the B2 stamp it was made on; whoever receives it uses that stamp (it is not sampled again), so a reset that happens between the verdict and its
// receipt takes the verdict away.
describe('r12 the first read of the record and the stamp of a resume verdict', () => {
	const METB1 = RESUME_B1_NO_ACK_MS + MIN
	it('control: no record at all, or none for this wallet, is none, and nothing is read from the registry', async () => {
		expect(await resumeCreateCheck(E, deps())).toEqual({ kind: 'none' })
		writePendingCreateTag('0x' + '2'.repeat(40), TAG)
		expect(await resumeCreateCheck(E, deps())).toEqual({ kind: 'none' })
		expect(reads).toEqual([])
	})
	it('a storage that cannot be read is uncertain (storage_unreadable), not none; the registry is not asked', async () => {
		writePendingCreateTag(E, TAG)
		const refuse = jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
			throw new Error('unreadable')
		})
		try {
			expect(await resumeCreateCheck(E, deps())).toMatchObject({ kind: 'uncertain', why: 'storage_unreadable' })
		} finally {
			refuse.mockRestore()
		}
		expect(reads).toEqual([])
	})
	it('a damaged structure is uncertain (record_corrupt), not none', async () => {
		localStorage.setItem(KEY, '{not json')
		expect(await resumeCreateCheck(E, deps())).toMatchObject({ kind: 'uncertain', why: 'record_corrupt' })
		localStorage.setItem(KEY, JSON.stringify({ [E]: 123 }))
		expect(await resumeCreateCheck(E, deps())).toMatchObject({ kind: 'uncertain', why: 'record_corrupt' })
		expect(reads).toEqual([])
	})
	it('a resume verdict carries the stamp it was made on; a reset that happens after the verdict was made (before it is received) takes it away', async () => {
		writePendingCreateTag(E, TAG)
		markPendingForwardSent(E, nowMs - METB1)
		await resumeCreateCheck(E, deps())
		monoMs += RESUME_B2_READ_GAP_MS
		const verdict = await resumeCreateCheck(E, deps())
		expect(verdict).toEqual({ kind: 'resume', tag: TAG })
		const stamp = resumeVerdictStamp(verdict)
		expect(typeof stamp).toBe('number')
		const rec = readPendingCreateRecord(E)!
		expect(resumeEvidenceValid(E, rec, stamp!)).toBe(true)
		await resumeCreateCheck(E, deps({ read: (url) => Promise.resolve(url === 'S' ? 'unknown' : 'unregistered') }))
		expect(resumeEvidenceValid(E, rec, stamp!)).toBe(false)
	})
	it('a verdict that did not come from the service has no stamp', () => {
		expect(resumeVerdictStamp({ kind: 'resume', tag: TAG })).toBeUndefined()
	})
})

// r13 (2026-12-01): the service routes on the stored record only when the record reads as a record. An invalid present s or a is corrupt (never the
// history-free path of a record without s); the verdict uses the read it is given (the entry's one read), and does not read the storage again.
describe('r13 the record read is the one the verdict uses; an invalid present s or a is corrupt', () => {
	for (const bad of ['"abc"', '0', 'null', '""']) {
		it(`an invalid s ${bad} is corrupt: uncertain, the registry is not asked, nothing routes`, async () => {
			localStorage.setItem(KEY, JSON.stringify({ [E]: { t: TAG, s: JSON.parse(bad) } }))
			expect(await resumeCreateCheck(E, deps())).toMatchObject({ kind: 'uncertain', why: 'record_corrupt' })
			expect(reads).toEqual([])
		})
		it(`an invalid a ${bad} is corrupt: it does not fall back to the shorter ack wait`, async () => {
			localStorage.setItem(KEY, JSON.stringify({ [E]: { t: TAG, s: nowMs - 10 * MIN, a: JSON.parse(bad) } }))
			expect(await resumeCreateCheck(E, deps())).toMatchObject({ kind: 'uncertain', why: 'record_corrupt' })
			expect(reads).toEqual([])
		})
	}
	it('control: a record with no s and no a is the step-3-never-sent case: resume on condition A', async () => {
		localStorage.setItem(KEY, JSON.stringify({ [E]: { t: TAG } }))
		expect(await resumeCreateCheck(E, deps())).toEqual({ kind: 'resume', tag: TAG })
	})
	it('control: the historical string value is a legacy record: resume on condition A', async () => {
		localStorage.setItem(KEY, JSON.stringify({ [E]: TAG }))
		expect(await resumeCreateCheck(E, deps())).toEqual({ kind: 'resume', tag: TAG })
	})
	it('the verdict uses the read it is given: an unreadable read is uncertain without reading the storage or asking the registry', async () => {
		writePendingCreateTag(E, TAG)
		expect(await resumeCreateCheck(E, deps(), undefined, { ok: false, reason: 'unreadable' })).toMatchObject({ kind: 'uncertain', why: 'storage_unreadable' })
		expect(reads).toEqual([])
	})
	it('the verdict uses the read it is given: a read that says no record is none, even though the storage holds one', async () => {
		writePendingCreateTag(E, TAG)
		expect(await resumeCreateCheck(E, deps(), undefined, { ok: true, rec: null })).toEqual({ kind: 'none' })
		expect(reads).toEqual([])
	})
	it('the read the entry made is used for the record identity too (a record that reads as a record is what the check is about)', async () => {
		writePendingCreateTag(E, TAG)
		const first = readPendingCreateRecordChecked(E)
		expect(first).toMatchObject({ ok: true, rec: { tag: TAG } })
		expect(await resumeCreateCheck(E, deps(), undefined, first)).toEqual({ kind: 'resume', tag: TAG })
	})
})
