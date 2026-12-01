import { createOneShotStarter } from './startExistingPwa'

describe('one-shot lazy application starter', () => {
	it('invokes the synchronous loader once even when called repeatedly', () => {
		const load = jest.fn()
		const start = createOneShotStarter(load)
		expect(start()).toBe(true)
		expect(start()).toBe(false)
		expect(load).toHaveBeenCalledTimes(1)
	})

	it('does not retry a partial module-evaluation failure', () => {
		const load = jest.fn(() => { throw new Error('synthetic module evaluation failure') })
		const start = createOneShotStarter(load)
		expect(start).toThrow('synthetic module evaluation failure')
		expect(start()).toBe(false)
		expect(load).toHaveBeenCalledTimes(1)
	})
})
