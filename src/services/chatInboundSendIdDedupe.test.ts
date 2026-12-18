/**
 * Inbound rule: the receiver shows one row per (conversation, sendId).
 * Same conversation, same sendId twice: one row. After a reload of the stored list: still one row.
 * Different conversations with the same sendId do not swallow each other. Same conversation, different sendIds: both rows.
 */
import { makeMessage } from './chatMessageMerge'

const card = (sendId: string, text: string, createdAt: number) => JSON.stringify({ sendId, text, createdAt, from: 'them' })

describe('inbound dedupe by sendId within a conversation', () => {
	it('the same sendId arriving twice in one conversation shows one row', () => {
		let rows = makeMessage([], card('sid-1', 'hello', 1000), 1000, 'them')
		rows = makeMessage(rows, card('sid-1', 'hello', 1000), 1001, 'them')
		expect(rows.filter((m) => m.sendId === 'sid-1' || m.id === 'sid-1')).toHaveLength(1)
	})

	it('after the stored list is reloaded (JSON round trip) the same sendId still shows one row', () => {
		let rows = makeMessage([], card('sid-2', 'hi', 2000), 2000, 'them')
		const reloaded = JSON.parse(JSON.stringify(rows)) as typeof rows
		rows = makeMessage(reloaded, card('sid-2', 'hi', 2000), 2001, 'them')
		expect(rows.filter((m) => m.sendId === 'sid-2' || m.id === 'sid-2')).toHaveLength(1)
	})

	it('a different conversation with the same sendId is a different list and is not swallowed', () => {
		const convA = makeMessage([], card('sid-3', 'from A', 3000), 3000, 'them')
		const convB = makeMessage([], card('sid-3', 'from B', 3000), 3000, 'them')
		expect(convA).toHaveLength(1)
		expect(convB).toHaveLength(1)
		expect(convB[0].text).toBe('from B')
	})

	it('the same conversation with different sendIds shows both rows', () => {
		let rows = makeMessage([], card('sid-4a', 'one', 4000), 4000, 'them')
		rows = makeMessage(rows, card('sid-4b', 'two', 4001), 4001, 'them')
		expect(rows).toHaveLength(2)
	})
})
