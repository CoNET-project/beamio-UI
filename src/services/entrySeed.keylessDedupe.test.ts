/**
 * 0.53.102 (H39-P1): chatsKeptForAccount keeps a row with no address once, by content (as chatsFloor does), so the union never grows on
 * every write. Rows with an address still dedupe by address; the input rows are not changed.
 */
import { chatsKeptForAccount } from './entrySeed'

type Row = { address?: string; name?: string }

const SAME_ACCOUNT = { keyID: '0xACC' }
const ACCOUNT_LOWER = { keyID: '0xacc' }

describe('chatsKeptForAccount: rows with no address are deduped by content', () => {
	it('keeps one copy of an address-less row that both the base and the latest copy hold', () => {
		const base = { ...SAME_ACCOUNT, chats: [{ name: 'a' } as Row, { name: 'b' } as Row] }
		const latest = { ...ACCOUNT_LOWER, chats: [{ name: 'a' } as Row] }
		const kept = chatsKeptForAccount<Row>(base, latest) ?? []
		expect(kept.map((r) => r.name)).toEqual(['a', 'b'])
	})

	it('does not grow when the union is repeated on its own output (no accumulation across writes)', () => {
		const base = { ...SAME_ACCOUNT, chats: [{ name: 'a' } as Row, { name: 'b' } as Row] }
		const latest = { ...ACCOUNT_LOWER, chats: [{ name: 'a' } as Row, { name: 'b' } as Row] }
		let current = chatsKeptForAccount<Row>(base, latest) ?? []
		for (let i = 0; i < 3; i++) {
			current = chatsKeptForAccount<Row>({ ...SAME_ACCOUNT, chats: current }, latest) ?? []
		}
		expect(current).toHaveLength(2)
	})

	it('still dedupes rows that have an address by address and keeps the latest copy of it', () => {
		const base = { ...SAME_ACCOUNT, chats: [{ address: '0xP', name: 'old' } as Row] }
		const latest = { ...ACCOUNT_LOWER, chats: [{ address: '0xp', name: 'new' } as Row, { address: '0xq', name: 'q' } as Row] }
		const kept = chatsKeptForAccount<Row>(base, latest) ?? []
		expect(kept.map((r) => r.name)).toEqual(['new', 'q'])
	})

	it('another account keeps the base rows only', () => {
		const base = { keyID: '0xOTHER', chats: [{ name: 'x' } as Row] }
		const latest = { keyID: '0xACC', chats: [{ name: 'y' } as Row] }
		expect(chatsKeptForAccount<Row>(base, latest)).toEqual([{ name: 'x' }])
	})
})
