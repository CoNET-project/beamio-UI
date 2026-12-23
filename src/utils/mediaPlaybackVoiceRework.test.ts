import { createEndWatchdog, finishVoicePlayback, tickEndWatchdog, toggleMediaPlayback, type WatchdogSample } from './mediaPlaybackControl'

/** Element whose pause() records the position it had at that moment, so the order of pause and rewind is visible. */
function fakeEl(init: { paused?: boolean; ended?: boolean; currentTime?: number; duration?: number } = {}) {
	const el = {
		paused: init.paused ?? true,
		ended: init.ended ?? false,
		currentTime: init.currentTime ?? 0,
		duration: init.duration ?? 2.337,
		pausedAt: [] as number[],
		pause: jest.fn(() => {
			el.pausedAt.push(el.currentTime)
			el.paused = true
		}),
		play: jest.fn(async () => { el.paused = false }),
	}
	return el
}

const sample = (over: Partial<WatchdogSample>): WatchdogSample => ({
	paused: false,
	ended: false,
	currentTime: 0,
	duration: 4.2,
	...over,
})

describe('end watchdog: verdicts per sample (M1)', () => {
	it('events lost, paused=true and ended=true: finish (pause, rewind to 0, icon to Play)', () => {
		const el = fakeEl({ paused: true, ended: true, currentTime: 2.3, duration: 2.337 })
		const onStop = jest.fn()
		tickEndWatchdog(el, createEndWatchdog(2502), onStop)
		expect(el.currentTime).toBe(0)
		expect(el.pause).toHaveBeenCalledTimes(1)
		expect(onStop).toHaveBeenCalledTimes(1)
	})

	it('events lost, paused=false and ended=true (the element still runs): finish, and the position is 0 afterwards', () => {
		const el = fakeEl({ paused: false, ended: true, currentTime: 2.3, duration: 2.337 })
		const onStop = jest.fn()
		tickEndWatchdog(el, createEndWatchdog(2502), onStop)
		expect(el.pausedAt).toEqual([2.3]) // paused while still at the end, then rewound
		expect(el.currentTime).toBe(0)
		expect(el.paused).toBe(true)
		expect(onStop).toHaveBeenCalledTimes(1)
	})

	it('a manual pause (paused=true, ended=false): stop, the icon returns to Play and the position is kept', () => {
		const el = fakeEl({ paused: true, ended: false, currentTime: 1.5, duration: 2.337 })
		const onStop = jest.fn()
		tickEndWatchdog(el, createEndWatchdog(2502), onStop)
		expect(el.currentTime).toBe(1.5)
		expect(el.pause).not.toHaveBeenCalled()
		expect(onStop).toHaveBeenCalledTimes(1)
	})

	it('duration not usable but ended: finish', () => {
		const el = fakeEl({ paused: false, ended: true, currentTime: 1.0, duration: Number.NaN })
		const onStop = jest.fn()
		tickEndWatchdog(el, createEndWatchdog(undefined), onStop)
		expect(el.pause).toHaveBeenCalled()
		expect(el.currentTime).toBe(0)
		expect(onStop).toHaveBeenCalledTimes(1)
	})

	it('duration not usable and not ended: no time-based judgement, even when parked', () => {
		const watchdog = createEndWatchdog(undefined)
		const verdicts = Array.from({ length: 10 }, () => watchdog(sample({ currentTime: 2.0, duration: Number.NaN })))
		expect(verdicts.every(v => v === 'continue')).toBe(true)
	})

	it('a stall in the middle of the clip (buffering) is never finished', () => {
		const watchdog = createEndWatchdog(4200)
		const verdicts = Array.from({ length: 10 }, () => watchdog(sample({ currentTime: 1.0, duration: 4.2 })))
		expect(verdicts.includes('finish')).toBe(false)
	})
})

describe('end watchdog: time source re-read on every sample (M2)', () => {
	it.each([400, 800])(
		'webm duration Infinity at first, then 2.337 s, with a manifest %i ms longer: finishes once the element duration is known',
		extra => {
			const actualSec = 2.337
			const watchdog = createEndWatchdog(actualSec * 1000 + extra)
			const samples = [
				sample({ paused: false, ended: false, currentTime: actualSec, duration: Number.POSITIVE_INFINITY }),
				...Array.from({ length: 6 }, () => sample({ paused: false, ended: false, currentTime: actualSec, duration: actualSec })),
			]
			const verdicts = samples.map(s => watchdog(s))
			expect(verdicts.slice(0, 5).every(v => v === 'continue')).toBe(true)
			expect(verdicts[5]).toBe('finish')
		},
	)
})

describe('finishVoicePlayback: pause first, then rewind (M4)', () => {
	it('pauses before rewinding, and the next tap starts from 0 (no resume from the end)', async () => {
		const el = fakeEl({ paused: false, ended: true, currentTime: 2.337, duration: 2.337 })
		finishVoicePlayback(el)
		expect(el.pausedAt).toEqual([2.337])
		expect(el.paused).toBe(true)
		expect(el.currentTime).toBe(0)
		el.ended = false // a real element is no longer ended once it is back at 0
		await expect(toggleMediaPlayback(el, 'voice')).resolves.toEqual({ state: 'playing' })
		expect(el.currentTime).toBe(0)
	})
})
