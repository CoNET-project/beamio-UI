import { cancelMediaStart, toggleMediaPlayback, type PlaybackScheduler } from './mediaPlaybackControl'

/** Element that follows the HTML media rules: play() sets paused=false at once; a rejected play() puts it back to paused. */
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

/** Holds the 50 ms window until the test runs it. */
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

describe('voice start: the 50 ms window after play() (H48 r2)', () => {
	it('onChange runs as soon as play() settles, before the 50 ms window ends (icon is not held back)', async () => {
		const el = new SpecMedia()
		const onChange = jest.fn(() => { expect(el.paused).toBe(false) })
		const timers = manualScheduler()
		const pending = toggleMediaPlayback(el, 'voice', { schedule: timers.schedule, onChange })
		await flush()
		expect(onChange).toHaveBeenCalledTimes(1)
		timers.runAll()
		await expect(pending).resolves.toEqual({ state: 'playing' })
	})

	it('a start that stops inside the 50 ms window after play() is retried once and plays', async () => {
		const el = new SpecMedia()
		const timers = manualScheduler()
		const pending = toggleMediaPlayback(el, 'voice', { schedule: timers.schedule })
		await flush()
		el.paused = true // the browser stopped it inside the window
		timers.runAll()
		await expect(pending).resolves.toEqual({ state: 'playing' })
		expect(el.play).toHaveBeenCalledTimes(2)
	})

	it('a short clip (<= 0.3 s) that played through inside the window is not replayed', async () => {
		const el = new SpecMedia()
		el.duration = 0.2
		const timers = manualScheduler()
		const pending = toggleMediaPlayback(el, 'voice', { schedule: timers.schedule })
		await flush()
		el.currentTime = 0.2
		el.ended = true
		el.paused = true
		timers.runAll()
		await expect(pending).resolves.toEqual({ state: 'paused' })
		expect(el.play).toHaveBeenCalledTimes(1)
	})

	it('a cancel during the window after a successful play leaves the element paused and does not retry', async () => {
		const el = new SpecMedia()
		const timers = manualScheduler()
		const pending = toggleMediaPlayback(el, 'voice', { schedule: timers.schedule })
		await flush()
		cancelMediaStart(el)
		timers.runAll()
		await expect(pending).resolves.toEqual({ state: 'paused' })
		expect(el.play).toHaveBeenCalledTimes(1)
		expect(el.paused).toBe(true)
	})

	it('a NotAllowedError is reported at once and not retried (no window)', async () => {
		const el = new SpecMedia()
		el.playImpl = async () => { throw named('NotAllowedError') }
		const timers = manualScheduler()
		await expect(toggleMediaPlayback(el, 'voice', { schedule: timers.schedule })).resolves.toEqual({
			state: 'error',
			message: 'Tap again to play the voice message.',
		})
		expect(timers.queue).toHaveLength(0)
		expect(el.play).toHaveBeenCalledTimes(1)
	})
})
