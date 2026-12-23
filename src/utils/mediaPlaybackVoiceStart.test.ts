import { toggleMediaPlayback } from './mediaPlaybackControl'

/**
 * Element that follows the HTML media rules used by the voice message player:
 * play() sets paused=false at once; a play() that is rejected puts it back to paused;
 * ended is true only when the position is at the end, so a seek back to 0 clears it.
 */
class SpecMedia {
	paused = true
	private reachedEnd = false
	currentTime = 0
	duration = 4.2
	get ended(): boolean {
		return this.reachedEnd && this.currentTime >= this.duration
	}
	set ended(value: boolean) {
		this.reachedEnd = value
	}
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

describe('voice toggle: first play, end position and retry (H48)', () => {
	it('an element that reports ended while paused=false is not treated as playing', async () => {
		const el = new SpecMedia()
		el.paused = false
		el.currentTime = 4.2
		el.ended = true
		await expect(toggleMediaPlayback(el, 'voice')).resolves.toEqual({ state: 'playing' })
		expect(el.pause).not.toHaveBeenCalled()
		expect(el.play).toHaveBeenCalledTimes(1)
	})

	it('a finished voice message is rewound to 0 before it plays again', async () => {
		const el = new SpecMedia()
		el.ended = true
		el.currentTime = 4.2
		let positionAtPlay = -1
		el.playImpl = async (self) => { positionAtPlay = self.currentTime }
		await expect(toggleMediaPlayback(el, 'voice')).resolves.toEqual({ state: 'playing' })
		expect(positionAtPlay).toBe(0)
	})

	it('a position at the end of the clip (not yet ended) is rewound before play', async () => {
		const el = new SpecMedia()
		el.currentTime = 4.2
		let positionAtPlay = -1
		el.playImpl = async (self) => { positionAtPlay = self.currentTime }
		await toggleMediaPlayback(el, 'voice')
		expect(positionAtPlay).toBe(0)
	})

	it('an AbortError on the first play() is retried once and the message starts', async () => {
		const el = new SpecMedia()
		let calls = 0
		el.playImpl = async () => {
			calls++
			if (calls === 1) throw named('AbortError')
		}
		await expect(toggleMediaPlayback(el, 'voice')).resolves.toEqual({ state: 'playing' })
		expect(el.play).toHaveBeenCalledTimes(2)
	})

	it('a second AbortError after the retry is not retried again', async () => {
		const el = new SpecMedia()
		el.playImpl = async () => { throw named('AbortError') }
		await expect(toggleMediaPlayback(el, 'voice')).resolves.toEqual({ state: 'paused' })
		expect(el.play).toHaveBeenCalledTimes(2)
	})

	it('a non-abort error after the retry is reported, and the retry stops there', async () => {
		const el = new SpecMedia()
		let calls = 0
		el.playImpl = async () => {
			calls++
			if (calls === 1) throw named('AbortError')
			throw named('NotSupportedError')
		}
		await expect(toggleMediaPlayback(el, 'voice')).resolves.toEqual({
			state: 'error',
			message: 'Voice message format is not supported on this device.',
		})
		expect(el.play).toHaveBeenCalledTimes(2)
	})

	it('a NotAllowedError is reported at once and not retried', async () => {
		const el = new SpecMedia()
		el.playImpl = async () => { throw named('NotAllowedError') }
		await expect(toggleMediaPlayback(el, 'voice')).resolves.toEqual({
			state: 'error',
			message: 'Tap again to play the voice message.',
		})
		expect(el.play).toHaveBeenCalledTimes(1)
	})

	it('an instant end after play() is rewound and retried once', async () => {
		const el = new SpecMedia()
		let calls = 0
		el.playImpl = async (self) => {
			calls++
			if (calls === 1) {
				self.currentTime = self.duration
				self.ended = true
				self.paused = true
			}
		}
		await expect(toggleMediaPlayback(el, 'voice')).resolves.toEqual({ state: 'playing' })
		expect(el.play).toHaveBeenCalledTimes(2)
		expect(el.currentTime).toBe(0)
	})

	it('a pause mid-clip keeps the position, and the next tap resumes from there', async () => {
		const el = new SpecMedia()
		el.paused = false
		el.currentTime = 1.5
		await expect(toggleMediaPlayback(el, 'voice')).resolves.toEqual({ state: 'paused' })
		expect(el.currentTime).toBe(1.5)
		await expect(toggleMediaPlayback(el, 'voice')).resolves.toEqual({ state: 'playing' })
		expect(el.currentTime).toBe(1.5)
	})
})
