/** @jest-environment node */
import { chatsKeptForAccount, recordAfterAwait } from './entrySeed'

type Row = { address?: string; text: string }

const ACC = `0x${'a'.repeat(40)}`
const OTHER = `0x${'b'.repeat(40)}`

describe('chatsKeptForAccount: a write never empties or rolls back the chats of the same account', () => {
	it('the module copy is empty (or older) while the React profile has the chats: the React chats are kept', () => {
		const base = { keyID: ACC, chats: [] as Row[] }
		const latest = { keyID: ACC, chats: [{ address: '0x1', text: 'restored' }] }
		expect(chatsKeptForAccount<Row>(base, latest)).toEqual([{ address: '0x1', text: 'restored' }])
	})

	it('a base without any chats list keeps the React chats', () => {
		const latest = { keyID: ACC, chats: [{ address: '0x1', text: 'restored' }] }
		expect(chatsKeptForAccount<Row>({ keyID: ACC }, latest)).toEqual([{ address: '0x1', text: 'restored' }])
	})

	it('union by address: the latest copy wins on an address, rows held only by the base are added', () => {
		const base = { keyID: ACC, chats: [{ address: '0x1', text: 'old' }, { address: '0x2', text: 'base only' }] }
		const latest = { keyID: ACC, chats: [{ address: '0x1', text: 'new' }, { address: '0x3', text: 'latest only' }] }
		expect(chatsKeptForAccount<Row>(base, latest)).toEqual([
			{ address: '0x1', text: 'new' },
			{ address: '0x3', text: 'latest only' },
			{ address: '0x2', text: 'base only' },
		])
	})

	it('address case and spacing do not split one chat in two', () => {
		const base = { keyID: ACC, chats: [{ address: ' 0xABC ', text: 'old' }] }
		const latest = { keyID: ACC, chats: [{ address: '0xabc', text: 'new' }] }
		expect(chatsKeptForAccount<Row>(base, latest)).toEqual([{ address: '0xabc', text: 'new' }])
	})

	it('another account keeps the base rows only: nothing is carried across accounts', () => {
		const base = { keyID: OTHER, chats: [{ address: '0x2', text: 'other account' }] }
		const latest = { keyID: ACC, chats: [{ address: '0x1', text: 'this account' }] }
		expect(chatsKeptForAccount<Row>(base, latest)).toEqual([{ address: '0x2', text: 'other account' }])
	})

	it('no latest copy: the base rows as they are', () => {
		const base = { keyID: ACC, chats: [{ address: '0x2', text: 'base' }] }
		expect(chatsKeptForAccount<Row>(base, null)).toEqual([{ address: '0x2', text: 'base' }])
	})

	it('rows without an address are kept as they are, not merged', () => {
		const base = { keyID: ACC, chats: [{ text: 'no address a' }] }
		const latest = { keyID: ACC, chats: [{ text: 'no address b' }] }
		expect(chatsKeptForAccount<Row>(base, latest)).toEqual([{ text: 'no address b' }, { text: 'no address a' }])
	})
})

describe('recordAfterAwait: a late start write does not roll back the module record', () => {
	it('chats and call rows written during the awaits are kept for the same account; only beamio is applied', () => {
		const early = { profiles: [{ keyID: ACC, chats: [], phoneCalls: [] }], beamio: { stale: true } }
		const current = { profiles: [{ keyID: ACC, chats: [{ address: '0x1', text: 'during await' }], phoneCalls: [{ callId: 'c1' }] }] }
		const beamio = { fresh: true }
		const out = recordAfterAwait({ ...early, beamio } as never, current as never)
		expect(out).toBe(current as never)
		expect(out.profiles[0].chats).toEqual([{ address: '0x1', text: 'during await' }])
		expect(out.profiles[0].phoneCalls).toEqual([{ callId: 'c1' }])
		expect(out.beamio).toBe(beamio)
	})

	it('another account in the module record stores the update as it is', () => {
		const update = { profiles: [{ keyID: ACC, chats: [] }], beamio: { fresh: true } }
		const current = { profiles: [{ keyID: OTHER, chats: [{ address: '0x9', text: 'other' }] }] }
		expect(recordAfterAwait(update as never, current as never)).toBe(update as never)
	})

	it('no module record: the update as it is', () => {
		const update = { profiles: [{ keyID: ACC, chats: [] }], beamio: { fresh: true } }
		expect(recordAfterAwait(update as never, null)).toBe(update as never)
	})
})
