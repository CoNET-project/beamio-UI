/**
 * Wall-clock limits for the send chain.
 *
 * A limit is registered with its duration and a callback. The callback runs when the limit's timer fires. A wake (a page
 * event the page already receives, or a user tap) also runs every limit whose wall-clock deadline has passed but whose
 * callback has not run yet, so a limit still ends a wait when its timer did not run (a paused page). Each callback runs
 * exactly once, with the same result it has when the timer runs. No new duration is introduced here: the caller passes
 * the limit it already has.
 */

export type WallClockCancel = () => void

export interface WallClockClock {
	now: () => number
	setTimer: (fn: () => void, ms: number) => unknown
	clearTimer: (handle: unknown) => void
}

const realClock: WallClockClock = {
	now: () => Date.now(),
	setTimer: (fn, ms) => setTimeout(fn, ms),
	clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
}

interface Entry {
	deadline: number
	fire: () => void
	done: boolean
	handle: unknown
}

/** One registry: the limits registered on one clock. */
export function createWallClockLimits(clock: WallClockClock) {
	const entries = new Set<Entry>()
	const run = (e: Entry): void => {
		if (e.done) return
		e.done = true
		entries.delete(e)
		if (e.handle !== undefined) clock.clearTimer(e.handle)
		e.fire()
	}
	return {
		register(ms: number, fire: () => void): WallClockCancel {
			const wait = Math.max(0, ms)
			const e: Entry = { deadline: clock.now() + wait, fire, done: false, handle: undefined }
			entries.add(e)
			e.handle = clock.setTimer(() => run(e), wait)
			return () => {
				if (e.done) return
				e.done = true
				entries.delete(e)
				clock.clearTimer(e.handle)
			}
		},
		/** Runs every limit whose deadline has passed and whose callback has not run. Returns how many ran. */
		wake(): number {
			if (entries.size === 0) return 0
			const now = clock.now()
			let ran = 0
			for (const e of [...entries]) {
				if (e.done || now < e.deadline) continue
				try {
					run(e)
					ran += 1
				} catch {
					// one limit's own error never stops the other limits of this wake
				}
			}
			return ran
		},
	}
}

let active = createWallClockLimits(realClock)

/** Registers `fire` to run after `ms` on the wall clock. Returns the cancel (a no-op once the limit has run). */
export function registerWallClockLimit(ms: number, fire: () => void): WallClockCancel {
	return active.register(ms, fire)
}

/** Runs the limits that are due on the wall clock. Returns how many ran. */
export function wakeWallClockLimits(): number {
	return active.wake()
}

/**
 * Wakes, and when a limit ran, calls `onWoke` once after the current work (a macrotask), so an attempt that the limit
 * ended has released its claim before the queue is kicked again. Returns how many limits ran.
 */
export function wakeWallClockLimitsNow(onWoke: () => void): number {
	const ran = active.wake()
	if (ran > 0) setTimeout(onWoke, 0)
	return ran
}

/**
 * Wakes the limits on the page events the page already gets (pageshow, focus, online, visible, and a pointer down on the page).
 * Returns the dispose.
 */
export function installWallClockWake(onWoke: () => void): () => void {
	if (typeof window === 'undefined' || typeof document === 'undefined') return () => undefined
	const wake = () => {
		wakeWallClockLimitsNow(onWoke)
	}
	const onVisibility = () => {
		if (document.visibilityState === 'visible') wake()
	}
	const targets: Array<[EventTarget, string, () => void, AddEventListenerOptions | undefined]> = [
		[window, 'pageshow', wake, undefined],
		[window, 'focus', wake, undefined],
		[window, 'online', wake, undefined],
		[document, 'visibilitychange', onVisibility, undefined],
		[document, 'pointerdown', wake, { passive: true }],
	]
	for (const [target, type, fn, opts] of targets) target.addEventListener(type, fn, opts)
	return () => {
		for (const [target, type, fn, opts] of targets) target.removeEventListener(type, fn, opts)
	}
}

/** Test only: the clock the limits use from now on. Returns the restore. */
export function useWallClockClockForTest(next: WallClockClock | null): () => void {
	const prev = active
	active = createWallClockLimits(next ?? realClock)
	return () => {
		active = prev
	}
}
