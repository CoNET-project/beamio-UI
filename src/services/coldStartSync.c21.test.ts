/**
 * @jest-environment node
 */
/**
 * C21 (review r11, PWA part): the passcode hold is released at every end of its use, a resend is sent only when the page's
 * current ciphertext still matches, and the first-entry loop on /home stops when the page leaves /home.
 */
import {
	afterCipherSync,
	decideHeldCipherSend,
	handOffWithPasscodeHold,
	heldPasscodeFor,
	holdPasscodeForSync,
	releaseAllPasscodeHolds,
	resetColdStartSyncForTests,
	startFirstHomeLoop,
} from './coldStartSync'

const EOA = '0x9858effd232b4033e47d90003d41ec34ecaeda94'

beforeEach(() => resetColdStartSyncForTests())

describe('C21 a resend is sent only when the page ciphertext is still the held one', () => {
	it('the same ciphertext as the page record: send', () => {
		expect(decideHeldCipherSend({ sendCt: 'CT-1', currentCt: 'CT-1' })).toBe('send')
	})
	it('a different ciphertext on the page record: discard (the hold is for a replaced record)', () => {
		expect(decideHeldCipherSend({ sendCt: 'CT-1', currentCt: 'CT-2' })).toBe('discard')
	})
	it('the page record cannot be read right now (null): wait, keep the hold for the next attempt', () => {
		expect(decideHeldCipherSend({ sendCt: 'CT-1', currentCt: null })).toBe('wait')
	})
})

describe('C21 a pending sync hand-over releases its passcode when nothing takes it', () => {
	it('no mechanism registered: the passcode is released and the hand-over reports false', () => {
		const handOff = jest.fn(() => false)
		expect(handOffWithPasscodeHold({ eoa: EOA, ct: 'CT-1', passcode: '482913', handOff })).toBe(false)
		expect(handOff).toHaveBeenCalledTimes(1)
		expect(heldPasscodeFor(EOA, 'CT-1')).toBeUndefined()
	})
	it('a registered mechanism: the passcode stays held for the resend and the hand-over reports true', () => {
		const handOff = jest.fn(() => true)
		expect(handOffWithPasscodeHold({ eoa: EOA, ct: 'CT-1', passcode: '482913', handOff })).toBe(true)
		expect(heldPasscodeFor(EOA, 'CT-1')).toBe('482913')
	})
})

describe('C21 logout and passcode change or disable release every hold', () => {
	it('releaseAllPasscodeHolds drops the holds of every account', () => {
		holdPasscodeForSync(EOA, '482913', 'CT-1')
		holdPasscodeForSync('0x' + '2'.repeat(40), '111222', 'CT-9')
		releaseAllPasscodeHolds()
		expect(heldPasscodeFor(EOA, 'CT-1')).toBeUndefined()
		expect(heldPasscodeFor('0x' + '2'.repeat(40), 'CT-9')).toBeUndefined()
	})
	it('a synced cipher after a terminal refusal leaves no hold behind', () => {
		afterCipherSync(EOA, 'CT-1', '482913', { kind: 'failed', retryable: false })
		expect(heldPasscodeFor(EOA, 'CT-1')).toBeUndefined()
	})
})

describe('C21 the first-entry loop on /home stops when the page leaves /home', () => {
	type Scheduled = { fn: () => void; ms: number; handle: number }
	const makeClock = () => {
		const timers: Scheduled[] = []
		let next = 1
		return {
			timers,
			schedule: (fn: () => void, ms: number) => {
				const handle = next++
				timers.push({ fn, ms, handle })
				return handle
			},
			clear: (handle: unknown) => {
				const i = timers.findIndex((t) => t.handle === handle)
				if (i >= 0) timers.splice(i, 1)
			},
		}
	}

	it('cancel while Path A is still pending: the run never starts', async () => {
		const clock = makeClock()
		let resolveA!: () => void
		const run = jest.fn(async () => 'done' as const)
		const cancel = startFirstHomeLoop({
			awaitPathA: () => new Promise<void>((r) => { resolveA = r }),
			run,
			delayFor: (n) => 1000 * n,
			schedule: clock.schedule,
			clear: clock.clear,
		})
		cancel()
		resolveA()
		await Promise.resolve()
		await Promise.resolve()
		expect(run).not.toHaveBeenCalled()
	})

	it('cancel while a run is pending: a retry answer after the cancel schedules nothing (the review point: no timer after leaving /home)', async () => {
		const clock = makeClock()
		let resolveRun!: (v: 'retry') => void
		const run = jest.fn(() => new Promise<'retry'>((r) => { resolveRun = r }))
		const cancel = startFirstHomeLoop({
			awaitPathA: async () => undefined,
			run,
			delayFor: (n) => 1000 * n,
			schedule: clock.schedule,
			clear: clock.clear,
		})
		await Promise.resolve()
		await Promise.resolve()
		expect(run).toHaveBeenCalledTimes(1)
		cancel()
		resolveRun('retry')
		await Promise.resolve()
		await Promise.resolve()
		expect(clock.timers).toHaveLength(0)
	})

	it('a retry answer with no cancel schedules one retry at the backoff delay for attempt 1', async () => {
		const clock = makeClock()
		const run = jest.fn(async () => 'retry' as const)
		startFirstHomeLoop({
			awaitPathA: async () => undefined,
			run,
			delayFor: (n) => 1000 * n,
			schedule: clock.schedule,
			clear: clock.clear,
		})
		await Promise.resolve()
		await Promise.resolve()
		await Promise.resolve()
		expect(clock.timers).toHaveLength(1)
		expect(clock.timers[0].ms).toBe(1000)
	})

	it('cancel after a retry is scheduled: the timer is cleared and a fired stale step runs nothing', async () => {
		const clock = makeClock()
		const run = jest.fn(async () => 'retry' as const)
		const cancel = startFirstHomeLoop({
			awaitPathA: async () => undefined,
			run,
			delayFor: (n) => 1000 * n,
			schedule: clock.schedule,
			clear: clock.clear,
		})
		await Promise.resolve()
		await Promise.resolve()
		await Promise.resolve()
		expect(clock.timers).toHaveLength(1)
		const stale = clock.timers[0].fn
		cancel()
		expect(clock.timers).toHaveLength(0)
		stale()
		await Promise.resolve()
		expect(run).toHaveBeenCalledTimes(1)
	})

	it('a done answer schedules nothing', async () => {
		const clock = makeClock()
		startFirstHomeLoop({
			awaitPathA: async () => undefined,
			run: async () => 'done' as const,
			delayFor: (n) => 1000 * n,
			schedule: clock.schedule,
			clear: clock.clear,
		})
		await Promise.resolve()
		await Promise.resolve()
		await Promise.resolve()
		expect(clock.timers).toHaveLength(0)
	})
})
