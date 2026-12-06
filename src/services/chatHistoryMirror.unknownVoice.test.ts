/** @jest-environment node */
import type { HistoryEntry } from '@conet.project/chat-sdk'

jest.mock('./chatWorkerBridge', () => ({
	appendWorkerHistory: jest.fn(),
	appendWorkerHistoryAck: jest.fn(),
}))

import { historyEntryMessage, mergeHistoryEntriesIntoMessages } from './chatHistoryMirror'

const body = (message: Record<string, unknown>): string =>
	JSON.stringify({
		id: 'm1',
		sendId: 's1',
		from: 'them',
		text: 'hello',
		createdAt: 1_700_000_000_000,
		status: 'sent',
		...message,
	})

const entry = (messageBody: string, seq = 1): HistoryEntry =>
	({ seq, ts: 1_700_000_000_000, peer: '0x' + '11'.repeat(20), dir: 'in', body: messageBody }) as HistoryEntry

describe('history merge drops unknown voice* (live classifier)', () => {
	it('historyEntryMessage returns null for unknown voice* plaintext', () => {
		expect(historyEntryMessage(entry(body({ text: JSON.stringify({ type: 'voice_call_foo_v1', callId: 'c', sessionId: 's' }) })))).toBeNull()
		expect(historyEntryMessage(entry(body({ text: JSON.stringify({ type: 'voice_end_v2' }) })))).toBeNull()
	})

	it('mergeHistoryEntriesIntoMessages skips unknown voice* (history pull path)', () => {
		const { messages, added } = mergeHistoryEntriesIntoMessages([], [
			entry(body({ sendId: 'keep-text', text: 'hi' }), 1),
			entry(body({ sendId: 'drop-voice', text: JSON.stringify({ type: 'voice_call_foo_v1' }) }), 2),
		])
		expect(added).toBe(1)
		expect(messages).toHaveLength(1)
		expect(messages[0].sendId).toBe('keep-text')
	})

	it('voice bar (voice_message_v1) is still restored', () => {
		const voiceBar = body({
			sendId: 'vb-1',
			text: '',
			voiceMessage: {
				type: 'voice_message_v1',
				fragmentHash: '0x' + 'ab'.repeat(32),
				key: 'k',
				iv: 'i',
				mime: 'audio/webm',
				durationMs: 1200,
				sizeBytes: 40,
			},
		})
		const parsed = historyEntryMessage(entry(voiceBar))
		expect(parsed?.sendId).toBe('vb-1')
		expect((parsed as { voiceMessage?: { type?: string } } | null)?.voiceMessage?.type).toBe('voice_message_v1')
		const { messages, added } = mergeHistoryEntriesIntoMessages([], [entry(voiceBar)])
		expect(added).toBe(1)
		expect((messages[0] as { voiceMessage?: { type?: string } }).voiceMessage?.type).toBe('voice_message_v1')
	})

	it('history restore path (merge only) keeps text and drops unknown voice*', () => {
		// Mirrors historyRestoreApply.ts:167 — restore applies mergeHistoryEntriesIntoMessages.
		const { messages } = mergeHistoryEntriesIntoMessages(
			[{ id: 'local', sendId: 'local', from: 'me', text: 'local', createdAt: 1, status: 'sent' }] as never[],
			[
				entry(body({ sendId: 'hist-ok', text: 'restored text' }), 1),
				entry(body({ sendId: 'hist-bad', text: JSON.stringify({ type: 'voice_end_v2' }) }), 2),
			],
		)
		expect(messages.map((m) => m.sendId).sort()).toEqual(['hist-ok', 'local'])
	})

	it('history keeps a user JSON text nested 20 layers deep (the walk starts at the stored body, depth is not a refusal)', () => {
		let user: unknown = 'x'
		for (let i = 0; i < 20; i += 1) user = { l: user }
		expect(historyEntryMessage(entry(body({ sendId: 'deep-user', text: JSON.stringify(user) })))?.sendId).toBe('deep-user')
	})

	it('history drops an unknown voice* name nested deep in the stored text', () => {
		let nested: unknown = { type: 'voice_call_foo_v1' }
		for (let i = 0; i < 10; i += 1) nested = { wrap: nested }
		expect(historyEntryMessage(entry(body({ sendId: 'deep-voice', text: JSON.stringify(nested) })))).toBeNull()
	})
})
