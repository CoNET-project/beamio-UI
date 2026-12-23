import { createStallDetector, cancelMediaStart, playbackDurationSeconds, toggleMediaPlayback, type PlaybackScheduler } from './mediaPlaybackControl'

/** Minimal element: play() sets paused=false at once; a rejected play() puts it back to paused. */
class SpecMedia {
	paused = true
	currentTime = 0
	duration = 4.2
	ended = false
	playImpl: (el: SpecMedia) => Promise<void> = async () => {}
	play = jest.fn(() => {
		this.paused = false
		return this.playImpl(this).catch((error: unknown) => {
			this.paused = true
			throw error
		})
	})
	pause = jest.fn(() => { this.paused = true })
}

const named = (name: string) => Object.assign(new Error(name), { name })

/** A scheduler that holds callbacks until the test runs them. */
function manualScheduler() {
	const queue: Array<{ cb: () => void; ms: number; cancelled: boolean }> = []
	const schedule: PlaybackScheduler = (cb, ms) => {
		const entry = { cb, ms, cancelled: false }
		queue.push(entry)
		return () => { entry.cancelled = true }
	}
	const runAll = () => {
		while (queue.length) {
			const entry = queue.shift()!
			if (!entry.cancelled) entry.cb()
		}
	}
	return { schedule, queue, runAll }
}

const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve() }

describe('playbackDurationSeconds (duration units)', () => {
	it('uses the element duration when it is a usable number', () => {
		expect(playbackDurationSeconds(4.2, 9000)).toBe(4.2)
	})

	it('falls back to manifest.durationMs (milliseconds to seconds) when the element duration is NaN, Infinity or 0', () => {
		expect(playbackDurationSeconds(Number.NaN, 4200)).toBe(4.2)
		expect(playbackDurationSeconds(Number.POSITIVE_INFINITY, 4200)).toBe(4.2)
		expect(playbackDurationSeconds(0, 4200)).toBe(4.2)
	})

	it('returns null when neither length is usable, so no time-based judgement is made', () => {
		expect(playbackDurationSeconds(Number.NaN, undefined)).toBeNull()
		expect(playbackDurationSeconds(Number.POSITIVE_INFINITY, 0)).toBeNull()
		expect(playbackDurationSeconds(0, Number.NaN)).toBeNull()
	})
})

describe('createStallDetector (end watchdog)', () => {
	it('a clip stopped in the middle (buffering) is never finished', () => {
		const sample = createStallDetector(4.2)
		const results = [1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0].map(sample)
		expect(results.every(r => r === false)).toBe(true)
	})

	it('a clip stopped at its end is finished after 4 samples in a row without progress', () => {
		const sample = createStallDetector(4.2)
		expect([4.2, 4.2, 4.2, 4.2, 4.2].map(sample)).toEqual([false, false, false, false, true])
	})

	it('a stopped position just short of the end still counts (tolerance 0.25 s)', () => {
		const sample = createStallDetector(4.2)
		expect([3.96, 3.96, 3.96, 3.96, 3.96].map(sample)[4]).toBe(true)
		expect([3.9, 3.9, 3.9, 3.9, 3.9].map(createStallDetector(4.2)).includes(true)).toBe(false)
	})

	it('a manifest length shorter than the audio is not truncated while the position keeps moving', () => {
		const sample = createStallDetector(3)
		const positions = [2.9, 3.0, 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8, 3.9, 4.0]
		expect(positions.map(sample).includes(true)).toBe(false)
	})

	it('progress resets the count, so the stall has to be counted again from the start', () => {
		const sample = createStallDetector(4.2)
		expect([4.2, 4.2, 4.2, 4.2, 4.25, 4.25, 4.25, 4.25, 4.25].map(sample)).toEqual([false, false, false, false, false, false, false, false, true])
	})
})

describe('cancelMediaStart and the start in flight', () => {
	it('cancelled during the wait before the retry: no second play() and the element stays paused', async () => {
		const el = new SpecMedia()
		let calls = 0
		el.playImpl = async () => {
			calls++
			throw named('AbortError')
		}
		const timers = manualScheduler()
		const pending = toggleMediaPlayback(el, 'voice', { schedule: timers.schedule })
		await flush()
		cancelMediaStart(el)
		timers.runAll()
		await expect(pending).resolves.toEqual({ state: 'paused' })
		expect(calls).toBe(1)
		expect(el.paused).toBe(true)
	})

	it('cancelled while play() is still pending: the late start does not sound and is not retried', async () => {
		const el = new SpecMedia()
		let resolvePlay: () => void = () => {}
		el.playImpl = () => new Promise<void>(resolve => { resolvePlay = resolve })
		const pending = toggleMediaPlayback(el, 'voice')
		cancelMediaStart(el)
		resolvePlay()
		await expect(pending).resolves.toEqual({ state: 'paused' })
		expect(el.play).toHaveBeenCalledTimes(1)
		expect(el.paused).toBe(true)
	})

	it('a second tap during a start cancels it instead of starting a second play()', async () => {
		const el = new SpecMedia()
		let resolvePlay: () => void = () => {}
		el.playImpl = () => new Promise<void>(resolve => { resolvePlay = resolve })
		const first = toggleMediaPlayback(el, 'voice')
		const second = await toggleMediaPlayback(el, 'voice')
		resolvePlay()
		await expect(first).resolves.toEqual({ state: 'paused' })
		expect(second).toEqual({ state: 'paused' })
		expect(el.play).toHaveBeenCalledTimes(1)
		expect(el.paused).toBe(true)
	})

	it('the retry waits 50 ms and is the only retry', async () => {
		const el = new SpecMedia()
		el.playImpl = async () => { throw named('AbortError') }
		const timers = manualScheduler()
		const pending = toggleMediaPlayback(el, 'voice', { schedule: timers.schedule })
		await flush()
		expect(timers.queue.map(entry => entry.ms)).toEqual([50])
		timers.runAll()
		await expect(pending).resolves.toEqual({ state: 'paused' })
		expect(el.play).toHaveBeenCalledTimes(2)
	})

	it('after a cancel, the next tap starts normally', async () => {
		const el = new SpecMedia()
		const pending = toggleMediaPlayback(el, 'voice')
		cancelMediaStart(el)
		await expect(pending).resolves.toEqual({ state: 'paused' })
		await expect(toggleMediaPlayback(el, 'voice')).resolves.toEqual({ state: 'playing' })
		expect(el.paused).toBe(false)
	})

	it('cancelling a start clears its timer (no callback left after unmount)', async () => {
		const el = new SpecMedia()
		el.playImpl = async () => { throw named('AbortError') }
		const cancelTimer = jest.fn()
		const pending = toggleMediaPlayback(el, 'voice', { schedule: () => cancelTimer })
		await flush()
		cancelMediaStart(el)
		await expect(pending).resolves.toEqual({ state: 'paused' })
		expect(cancelTimer).toHaveBeenCalledTimes(1)
		expect(el.play).toHaveBeenCalledTimes(1)
	})

	it('a NotAllowedError in the retry is reported and not retried again', async () => {
		const el = new SpecMedia()
		let calls = 0
		el.playImpl = async () => {
			calls++
			if (calls === 1) throw named('AbortError')
			throw named('NotAllowedError')
		}
		const timers = manualScheduler()
		const pending = toggleMediaPlayback(el, 'voice', { schedule: timers.schedule })
		await flush()
		timers.runAll()
		await expect(pending).resolves.toEqual({ state: 'error', message: 'Tap again to play the voice message.' })
		expect(el.play).toHaveBeenCalledTimes(2)
	})
})
