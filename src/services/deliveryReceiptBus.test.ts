// the delivery receipt as an event.
import { emitDeliveryReceipt, hasDeliveryReceipt, onDeliveryReceipt, resetDeliveryReceiptBusForTest } from './deliveryReceiptBus'

describe('deliveryReceiptBus', () => {
	beforeEach(() => resetDeliveryReceiptBusForTest())

	it('listeners hear the sendId; an unsubscribed listener does not; one that throws does not stop the others', () => {
		const heard: string[] = []
		const off = onDeliveryReceipt((id, from) => heard.push(`a:${id}:${from}`))
		onDeliveryReceipt(() => { throw new Error('boom') })
		onDeliveryReceipt((id, from) => heard.push(`c:${id}:${from}`))
		emitDeliveryReceipt('s1', '0xAA')
		expect(heard).toEqual(['a:s1:0xaa', 'c:s1:0xaa']) // the sender of the receipt is carried, lower case
		off()
		emitDeliveryReceipt('s2', '0xaa')
		expect(heard).toEqual(['a:s1:0xaa', 'c:s1:0xaa', 'c:s2:0xaa'])
	})

	it('a receipt is remembered for this page load, so a conversation opened later finds it; an empty id is ignored', () => {
		emitDeliveryReceipt('s1', '0xaa')
		emitDeliveryReceipt('', '0xaa')
		emitDeliveryReceipt('s3', '')
		expect(hasDeliveryReceipt('s1', '0xaa')).toBe(true)
		expect(hasDeliveryReceipt('s1', '0xAA')).toBe(true)
		expect(hasDeliveryReceipt('s1', '0xbb')).toBe(false) // the same sendId from another contact is another receipt
		expect(hasDeliveryReceipt('s2', '0xaa')).toBe(false)
		expect(hasDeliveryReceipt('', '0xaa')).toBe(false)
		expect(hasDeliveryReceipt('s3', '')).toBe(false)
	})

	it('the memory is bounded (the oldest are forgotten)', () => {
		for (let i = 0; i < 1100; i++) emitDeliveryReceipt('id' + i, '0xaa')
		expect(hasDeliveryReceipt('id0', '0xaa')).toBe(false)
		expect(hasDeliveryReceipt('id1099', '0xaa')).toBe(true)
	})
})

