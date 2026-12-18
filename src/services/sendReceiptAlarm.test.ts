/**
 * Receipt-timeout rule: a node that has answered the POST, with only the local receipt write over the 15 s stage limit, is Sent and raises an alarm.
 * The alarm carries the stage and a short sendId prefix only: never the content, an address, a key or an identity.
 */
import { receiptStageAlarm, isStageTimeout } from './outgoingSend'

describe('receipt write timeout alarm', () => {
	it('a stage timeout is recognised by its code', () => {
		expect(isStageTimeout(new Error('armor_lock_timeout'))).toBe(true)
		expect(isStageTimeout(new Error('queue_item_gone'))).toBe(false)
		expect(isStageTimeout('armor_lock_timeout')).toBe(false)
	})

	it('the alarm holds the event, the stage and an 8-character sendId prefix, and nothing else', () => {
		const a = receiptStageAlarm('0123456789abcdef-SYNTHETIC', 'receipt_write')
		expect(a).toEqual({ event: 'send_receipt_write_timeout_marked_sent', stage: 'receipt_write', sendIdPrefix: '01234567' })
		expect(Object.keys(a).sort()).toEqual(['event', 'sendIdPrefix', 'stage'])
	})
})
