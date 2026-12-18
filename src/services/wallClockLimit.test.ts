/**
 * Wall-clock limits: a limit whose deadline has passed on the wall clock runs on a wake even when its timer did not run
 * (a paused page), exactly once, and keeps the result it has with its timer.
 */
import { registerWallClockLimit, installWallClockWake, useWallClockClockForTest, wakeWallClockLimits, wakeWallClockLimitsNow, type WallClockClock } from './wallClockLimit'
import { withStageLimit, awaitRecord, SEND_STAGE_TIMEOUT_MS } from './outgoingSend'

const settle = async () => {
	for (let i = 0; i < 25; i++) await new Promise<void>((r) => setTimeout(r, 0))
}

/** A clock whose timers run only when `advance` is called (and not while paused). The wall clock moves on with `jump` even when paused. */
function makeClock() {
	let now = 1_800_000_000_000
	let seq = 0
	let paused = false
	const timers = new Map<number, { at: number; fn: () => void }>()
	const clock: WallClockClock = {
		now: () => now,
		setTimer: (fn, ms) => {
			const id = ++seq
			timers.set(id, { at: now + Math.max(0, ms), fn })
			return id
		},
		clearTimer: (h) => {
			timers.delete(h as number)
		},
	}
	return {
		clock,
		pause: () => {
			paused = true
		},
		resume: () => {
			paused = false
		},
		jump: (ms: number) => {
			now += ms
		},
		advance: async (ms: number) => {
			const target = now + ms
			if (!paused) {
				for (;;) {
					const due = [...timers.entries()].filter(([, t]) => t.at <= target).sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0]
					if (!due) break
					timers.delete(due[0])
					now = Math.max(now, due[1].at)
					due[1].fn()
					await settle()
				}
			}
			now = target
			await settle()
		},
	}
}

/** 'pending' while the promise has not settled after the work already queued has run */
const stateOf = async (p: Promise<unknown>): Promise<string> =>
	Promise.race([p.then(() => 'resolved', (e: unknown) => `rejected:${e instanceof Error ? e.message : String(e)}`), settle().then(() => 'pending')])

describe('wall-clock limit registry', () => {
	let restore: () => void
	let c: ReturnType<typeof makeClock>
	beforeEach(() => {
		c = makeClock()
		restore = useWallClockClockForTest(c.clock)
	})
	afterEach(() => restore())

	it('runs its callback when its timer runs, and only once', async () => {
		const fire = jest.fn()
		registerWallClockLimit(1_000, fire)
		await c.advance(1_000)
		expect(fire).toHaveBeenCalledTimes(1)
		await c.advance(5_000)
		expect(fire).toHaveBeenCalledTimes(1)
	})

	it('a cancelled limit never runs, even after its deadline and a wake', async () => {
		const fire = jest.fn()
		const cancel = registerWallClockLimit(1_000, fire)
		cancel()
		c.pause()
		c.jump(2_000)
		wakeWallClockLimits()
		await c.advance(2_000)
		expect(fire).not.toHaveBeenCalled()
	})

	it('a wake before the deadline runs nothing', async () => {
		const fire = jest.fn()
		registerWallClockLimit(10_000, fire)
		c.pause()
		c.jump(9_999)
		expect(wakeWallClockLimits()).toBe(0)
		await settle()
		expect(fire).not.toHaveBeenCalled()
	})

	it('a wake with nothing registered does nothing and reports zero', () => {
		expect(wakeWallClockLimits()).toBe(0)
	})

	it('a wake after the deadline runs the callback once, though its timer never ran', async () => {
		const fire = jest.fn()
		registerWallClockLimit(10_000, fire)
		c.pause()
		c.jump(10_000)
		expect(wakeWallClockLimitsNow(() => undefined)).toBe(1)
		await settle()
		expect(fire).toHaveBeenCalledTimes(1)
		// the timer coming back later does not run it again
		c.resume()
		await c.advance(60_000)
		expect(fire).toHaveBeenCalledTimes(1)
		expect(wakeWallClockLimits()).toBe(0)
	})

	it('withStageLimit fails with its code at the wall-clock deadline after a wake', async () => {
		const never = new Promise<void>(() => undefined)
		const p = withStageLimit(never, 'armor_lock_timeout', SEND_STAGE_TIMEOUT_MS)
		c.pause()
		c.jump(SEND_STAGE_TIMEOUT_MS - 1)
		wakeWallClockLimits()
		expect(await stateOf(p)).toBe('pending')
		c.jump(1)
		wakeWallClockLimits()
		expect(await stateOf(p)).toBe('rejected:armor_lock_timeout')
	})

	it('withStageLimit keeps the step result when the step settles before the deadline', async () => {
		const p = withStageLimit(Promise.resolve('done'), 'armor_lock_timeout', SEND_STAGE_TIMEOUT_MS)
		await expect(p).resolves.toBe('done')
	})

	it('awaitRecord reports a timeout after a wake when the record never lands', async () => {
		const never = new Promise<void>(() => undefined)
		const p = awaitRecord(never, SEND_STAGE_TIMEOUT_MS)
		c.pause()
		c.jump(SEND_STAGE_TIMEOUT_MS)
		wakeWallClockLimits()
		await expect(p).resolves.toBe('persist_timeout')
	})

	it.each(['pageshow', 'focus', 'online'])('the %s page event wakes the due limits and calls back once', async (type) => {
		const fire = jest.fn()
		const onWoke = jest.fn()
		registerWallClockLimit(1_000, fire)
		const dispose = installWallClockWake(onWoke)
		c.pause()
		c.jump(1_000)
		window.dispatchEvent(new Event(type))
		await settle()
		expect(fire).toHaveBeenCalledTimes(1)
		expect(onWoke).toHaveBeenCalledTimes(1)
		dispose()
	})

	it('a pointer down on the page wakes the due limits', async () => {
		const fire = jest.fn()
		const onWoke = jest.fn()
		registerWallClockLimit(1_000, fire)
		const dispose = installWallClockWake(onWoke)
		c.pause()
		c.jump(1_000)
		document.dispatchEvent(new Event('pointerdown'))
		await settle()
		expect(fire).toHaveBeenCalledTimes(1)
		dispose()
	})

	it('after dispose the page events wake nothing', async () => {
		const fire = jest.fn()
		registerWallClockLimit(1_000, fire)
		const dispose = installWallClockWake(() => undefined)
		dispose()
		c.pause()
		c.jump(1_000)
		window.dispatchEvent(new Event('focus'))
		await settle()
		expect(fire).not.toHaveBeenCalled()
	})
})
