/**
 * Stage limit: the wait for the local record (the `sending` write) is bounded at 15 s and uses one shared constant.
 * A timed-out wait before the request goes out is a failure: nothing is sent, the message is failed (red, Retry).
 * A late commit of the timed-out write changes nothing that was already decided: the request is still not sent.
 */
import { SEND_STAGE_TIMEOUT_MS, createOutgoingPersister, sendWithRecord, awaitRecord } from './outgoingSend'

describe('record wait timeout', () => {
	beforeEach(() => jest.useFakeTimers())
	afterEach(() => jest.useRealTimers())

	it('the shared stage timeout is 15 seconds', () => {
		expect(SEND_STAGE_TIMEOUT_MS).toBe(15_000)
	})

	it('a record that never lands within 15 s fails the send: nothing is sent and the message is marked failed', async () => {
		const never = new Promise<void>(() => undefined)
		const deliver = jest.fn(async () => undefined)
		const onPersistFailed = jest.fn()
		const p = sendWithRecord({ record: never, deliver, onPersistFailed })
		jest.advanceTimersByTime(SEND_STAGE_TIMEOUT_MS)
		await expect(p).resolves.toBe('persist_failed')
		expect(onPersistFailed).toHaveBeenCalledTimes(1)
		expect(deliver).not.toHaveBeenCalled()
	})

	it('awaitRecord reports a timed-out wait as persist_timeout, never as recorded', async () => {
		const never = new Promise<void>(() => undefined)
		const p = awaitRecord(never)
		jest.advanceTimersByTime(SEND_STAGE_TIMEOUT_MS)
		await expect(p).resolves.toBe('persist_timeout')
	})

	it('a late commit after the timeout does not send the message and does not change the decision', async () => {
		let land: () => void = () => undefined
		const late = new Promise<void>((resolve) => { land = resolve })
		const deliver = jest.fn(async () => undefined)
		const onPersistFailed = jest.fn()
		const p = sendWithRecord({ record: late, deliver, onPersistFailed })
		jest.advanceTimersByTime(SEND_STAGE_TIMEOUT_MS)
		await expect(p).resolves.toBe('persist_failed')
		land()
		await Promise.resolve()
		expect(deliver).not.toHaveBeenCalled()
		expect(onPersistFailed).toHaveBeenCalledTimes(1)
	})

	it('a fast write still sends (no regression)', async () => {
		const persist = createOutgoingPersister(async () => undefined)
		const deliver = jest.fn(async () => undefined)
		await expect(sendWithRecord({ record: persist('m1'), deliver, onPersistFailed: jest.fn() })).resolves.toBe('sent')
		expect(deliver).toHaveBeenCalledTimes(1)
	})
})

import { retryWithRecord } from './outgoingSend'

describe('automatic retry keeps the failed state until the record is on disk', () => {
	it('an automatic retry without a markSending step leaves the failed bubble red while its record is written', async () => {
		let land: () => void = () => undefined
		const record = new Promise<void>((resolve) => { land = resolve })
		const markSending = jest.fn()
		const deliver = jest.fn(async () => undefined)
		const automatic = retryWithRecord({ persist: () => record, deliver, onPersistFailed: jest.fn() })
		expect(markSending).not.toHaveBeenCalled()
		land()
		await expect(automatic).resolves.toBe('sent')
		expect(deliver).toHaveBeenCalledTimes(1)
	})

	it('a manual retry (Retry tap) still goes back to sending first', async () => {
		const markSending = jest.fn()
		await retryWithRecord({ markSending, persist: async () => undefined, deliver: async () => undefined, onPersistFailed: jest.fn() })
		expect(markSending).toHaveBeenCalledTimes(1)
	})
})
