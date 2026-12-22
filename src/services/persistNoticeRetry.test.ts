/**
 * @jest-environment node
 */
/**
 * H47 (Try again): the notice's retry runs one save and waits for it to settle. A second press while one is in flight starts no
 * second save. Success clears the notice; a failure, also with the same code, lets the user press again. Synthetic: no account, no store.
 */
import { clearPersistFailed, isPersistFailed, isPersistRetrying, persistFailedName, resetPersistNotice, retryPersist, setPersistFailed, setPersistRetry } from './persistNoticeStatus'

describe('H47 Try again: one settled save per press (persistNoticeStatus)', () => {
	beforeEach(() => resetPersistNotice())

	it('success: the retry resolves true, is not in flight afterwards, and the notice clears through the save', async () => {
		setPersistFailed('page_idb_unknown')
		setPersistRetry(async () => {
			clearPersistFailed()
			return true
		})
		expect(isPersistRetrying()).toBe(false)
		const p = retryPersist()
		expect(isPersistRetrying()).toBe(true)
		await expect(p).resolves.toBe(true)
		expect(isPersistRetrying()).toBe(false)
		expect(isPersistFailed()).toBe(false)
	})

	it('failure: the retry resolves false and the button is enabled again; the same code shown again is still pressable', async () => {
		let calls = 0
		setPersistRetry(async () => {
			calls += 1
			setPersistFailed('page_idb_unknown')
			return false
		})
		await expect(retryPersist()).resolves.toBe(false)
		expect(isPersistRetrying()).toBe(false)
		expect(persistFailedName()).toBe('page_idb_unknown')
		await expect(retryPersist()).resolves.toBe(false)
		expect(calls).toBe(2)
		expect(isPersistRetrying()).toBe(false)
	})

	it('a press during the save starts no second save: both presses share one promise', async () => {
		let calls = 0
		let finish: (v: boolean) => void = () => undefined
		setPersistRetry(() => {
			calls += 1
			return new Promise<boolean>((resolve) => {
				finish = resolve
			})
		})
		const a = retryPersist()
		const b = retryPersist()
		expect(b).toBe(a)
		expect(calls).toBe(1)
		expect(isPersistRetrying()).toBe(true)
		finish(true)
		await expect(a).resolves.toBe(true)
		expect(isPersistRetrying()).toBe(false)
	})

	it('no registered retry: resolves false and changes nothing', async () => {
		setPersistRetry(null)
		await expect(retryPersist()).resolves.toBe(false)
		expect(isPersistRetrying()).toBe(false)
	})

	it('a save that throws: resolves false and the button is enabled again', async () => {
		setPersistRetry(async () => {
			throw new Error('synthetic')
		})
		await expect(retryPersist()).resolves.toBe(false)
		expect(isPersistRetrying()).toBe(false)
	})
})
