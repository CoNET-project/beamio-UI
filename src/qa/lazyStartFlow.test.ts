import { createLazyStartFlow } from './lazyStartFlow'

describe('lazy startup cancellation boundary', () => {
	it('does not start a late loader result after cancellation', async () => {
		let resolveLoad: ((value: { start: () => void }) => void) | undefined
		const start = jest.fn()
		const canCommit = jest.fn(() => true)
		const flow = createLazyStartFlow(() => new Promise((resolve) => { resolveLoad = resolve }), canCommit, (loaded) => loaded.start())
		const pending = flow.proceed()
		flow.cancel()
		resolveLoad?.({ start })
		expect(await pending).toBe('blocked')
		expect(start).not.toHaveBeenCalled()
	})

	it('rechecks the owner after load before starting', async () => {
		let ownerValid = true
		const start = jest.fn()
		const flow = createLazyStartFlow(async () => ({ start }), () => ownerValid, (loaded) => loaded.start())
		const pending = flow.proceed()
		ownerValid = false
		expect(await pending).toBe('blocked')
		expect(start).not.toHaveBeenCalled()
	})

	it('does not allow a second concurrent or later startup', async () => {
		const start = jest.fn()
		let resolveLoad: ((value: { start: () => void }) => void) | undefined
		const flow = createLazyStartFlow(() => new Promise((resolve) => { resolveLoad = resolve }), () => true, (loaded) => loaded.start())
		const first = flow.proceed()
		expect(await flow.proceed()).toBe('blocked')
		resolveLoad?.({ start })
		expect(await first).toBe('started')
		expect(await flow.proceed()).toBe('blocked')
		expect(start).toHaveBeenCalledTimes(1)
	})

	it('does not let a replacement same-case permit commit a loader begun under an older permit', async () => {
		let activePermit: object = Object.freeze({ revision: 1 })
		const capturedPermit = activePermit
		let resolveLoad: ((value: { start: () => void }) => void) | undefined
		const start = jest.fn()
		const flow = createLazyStartFlow(
			() => new Promise((resolve) => { resolveLoad = resolve }),
			() => activePermit === capturedPermit,
			(loaded) => loaded.start(),
		)
		const pending = flow.proceed()
		activePermit = Object.freeze({ revision: 2 })
		resolveLoad?.({ start })
		expect(await pending).toBe('blocked')
		expect(start).not.toHaveBeenCalled()
	})
})
