/**
 * The page side of the dial reserve (contract C1, C2, C7). The waiter, its outcome and the decisions are pure; C7 is read from
 * the iOS capability table the shell injects.
 */
import { NATIVE_DIALER_ACK_MS } from './nativeDialerAck'
import {
	awaitPrepareReply,
	awaitsPrepareReply,
	DIAL_RESERVE_CAPABILITY,
	dialReserveDeclared,
	isPrepareDialerReply,
	prepareOutcomeProceeds,
} from './nativeDialReserve'

type IosGlobals = { CashTreesIOS?: unknown; __CT_IOS_CAPS__?: unknown }
const host = window as unknown as IosGlobals

afterEach(() => {
	delete host.CashTreesIOS
	delete host.__CT_IOS_CAPS__
	jest.useRealTimers()
})

describe('C7 voice.dial-reserve.v1 declaration', () => {
	it('an iOS shell that declares the capability reads as declared', async () => {
		host.CashTreesIOS = {}
		host.__CT_IOS_CAPS__ = { [DIAL_RESERVE_CAPABILITY]: true }
		await expect(dialReserveDeclared()).resolves.toBe(true)
	})

	it('an iOS shell that does not declare it reads as not declared', async () => {
		host.CashTreesIOS = {}
		host.__CT_IOS_CAPS__ = { 'recovery.page-input.v1': true }
		await expect(dialReserveDeclared()).resolves.toBe(false)
	})
})

describe('C1 wait decision', () => {
	it('an undeclared shell does not wait: the old order holds', () => {
		expect(awaitsPrepareReply({ nativePrepared: true, reserveDeclared: false })).toBe(false)
	})

	it('a browser, where nothing was prepared, does not wait', () => {
		expect(awaitsPrepareReply({ nativePrepared: false, reserveDeclared: true })).toBe(false)
	})

	it('a declared shell that took the prepare waits for its answer', () => {
		expect(awaitsPrepareReply({ nativePrepared: true, reserveDeclared: true })).toBe(true)
	})

	it('only a started dialer lets the offer go out; a refusal and a timeout do not', () => {
		expect(prepareOutcomeProceeds('started')).toBe(true)
		expect(prepareOutcomeProceeds('failed')).toBe(false)
		expect(prepareOutcomeProceeds('timeout')).toBe(false)
	})
})

describe('C2 prepare reply', () => {
	it('a callDialerStarted or callDialerFailed without a prepareId is not a prepare reply', () => {
		expect(isPrepareDialerReply({ action: 'callDialerStarted', callId: 'c1' })).toBe(false)
		expect(isPrepareDialerReply({ action: 'callDialerFailed', sessionId: 's1' })).toBe(false)
	})

	it('callDialerStarted and callDialerFailed with a prepareId are prepare replies; other actions are not', () => {
		expect(isPrepareDialerReply({ action: 'callDialerStarted', prepareId: 'p1' })).toBe(true)
		expect(isPrepareDialerReply({ action: 'callDialerFailed', prepareId: 'p1', reason: 'busy' })).toBe(true)
		expect(isPrepareDialerReply({ action: 'callBusy', prepareId: 'p1' })).toBe(false)
	})
})

describe('C1/C2 waiter', () => {
	it('a started reply settles the waiter as started', async () => {
		const waiter = awaitPrepareReply('p1')
		expect(waiter.reply({ action: 'callDialerStarted', prepareId: 'p1' })).toBe(true)
		await expect(waiter.outcome).resolves.toBe('started')
	})

	it('a busy refusal settles as failed, never as started', async () => {
		const waiter = awaitPrepareReply('p1')
		expect(waiter.reply({ action: 'callDialerFailed', prepareId: 'p1', reason: 'busy' })).toBe(true)
		await expect(waiter.outcome).resolves.toBe('failed')
	})

	it('a reply for another prepareId is ignored and the waiter keeps waiting', async () => {
		jest.useFakeTimers()
		const waiter = awaitPrepareReply('p1')
		expect(waiter.reply({ action: 'callDialerStarted', prepareId: 'p2' })).toBe(false)
		let settled = false
		void waiter.outcome.then(() => { settled = true })
		await Promise.resolve()
		expect(settled).toBe(false)
		expect(waiter.reply({ action: 'callDialerStarted', prepareId: 'p1' })).toBe(true)
		await expect(waiter.outcome).resolves.toBe('started')
	})

	it('a reply that arrives before anyone awaits the outcome is kept', async () => {
		const waiter = awaitPrepareReply('p1')
		waiter.reply({ action: 'callDialerStarted', prepareId: 'p1' })
		await new Promise((resolve) => setTimeout(resolve, 0))
		await expect(waiter.outcome).resolves.toBe('started')
	})

	it('no answer within NATIVE_DIALER_ACK_MS (8000 ms) is a timeout, and not before', async () => {
		expect(NATIVE_DIALER_ACK_MS).toBe(8000)
		jest.useFakeTimers()
		const waiter = awaitPrepareReply('p1')
		let outcome: string | null = null
		void waiter.outcome.then((o) => { outcome = o })
		jest.advanceTimersByTime(NATIVE_DIALER_ACK_MS - 1)
		await Promise.resolve()
		expect(outcome).toBeNull()
		jest.advanceTimersByTime(1)
		await expect(waiter.outcome).resolves.toBe('timeout')
	})

	it('a reply after the timeout is ignored', async () => {
		jest.useFakeTimers()
		const waiter = awaitPrepareReply('p1', 100)
		jest.advanceTimersByTime(100)
		await expect(waiter.outcome).resolves.toBe('timeout')
		expect(waiter.reply({ action: 'callDialerStarted', prepareId: 'p1' })).toBe(false)
	})
})
