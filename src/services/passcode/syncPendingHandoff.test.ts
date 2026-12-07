/**
 * @jest-environment node
 *
 * f3 follow-up (item 1): a sync_pending set is handed to the app's registered mechanism, once, with the cipher and its passcode (when held).
 * No retry is added here. Synthetic values only.
 * D142 B2 (D-07): the hand-off carries no account; the handler is (cipher, passcode?).
 */
import { handOffSyncPending, setSyncPendingHandler } from './syncPendingHandoff'

const CIPHER = { v: 3, mode: 'passcode', ct: 'synthetic' }

afterEach(() => setSyncPendingHandler(null))

describe('sync_pending hand-off', () => {
	it('with no registered mechanism nothing is sent and nothing is retried here', () => {
		expect(handOffSyncPending(CIPHER)).toBe(false)
	})

	it('with the mechanism registered, the cipher is handed over once, with no passcode when none is given', () => {
		const calls: Array<[Record<string, unknown>, string | undefined]> = []
		setSyncPendingHandler((c, p) => {
			calls.push([c, p])
		})
		expect(handOffSyncPending(CIPHER)).toBe(true)
		expect(calls).toEqual([[CIPHER, undefined]])
	})

	it('C20: with a passcode, the mechanism receives the passcode too (a pending sync resend must carry it)', () => {
		const seen: unknown[][] = []
		setSyncPendingHandler((c, p) => {
			seen.push([c, p])
		})
		expect(handOffSyncPending(CIPHER, '482913')).toBe(true)
		expect(seen).toEqual([[CIPHER, '482913']])
	})

	it('removing the registration stops the hand-off', () => {
		const calls: unknown[] = []
		setSyncPendingHandler(() => {
			calls.push(1)
		})
		setSyncPendingHandler(null)
		expect(handOffSyncPending(CIPHER)).toBe(false)
		expect(calls).toHaveLength(0)
	})
})

describe('sync_pending 交给已注册的后台同步（注册后才接管）', () => {
	afterEach(() => setSyncPendingHandler(null))

	it('未注册时不发送，返回 false', () => {
		expect(handOffSyncPending({ v: 3, ct: 'x' }, '482913')).toBe(false)
	})

	it('注册后把密文与口令交给注册方，且 handOff 本身不标记完成（完成只由注册方的读回确认决定）', () => {
		const seen: Array<[Record<string, unknown>, string | undefined]> = []
		setSyncPendingHandler((c, p) => {
			seen.push([c, p])
		})
		const cipher = { v: 3, ct: 'ct-synthetic' }
		expect(handOffSyncPending(cipher, '482913')).toBe(true)
		expect(seen).toEqual([[cipher, '482913']])
	})

	it('注销后不再交接', () => {
		const h = jest.fn()
		setSyncPendingHandler(h)
		setSyncPendingHandler(null)
		expect(handOffSyncPending({ v: 3 }, '482913')).toBe(false)
		expect(h).not.toHaveBeenCalled()
	})
})
