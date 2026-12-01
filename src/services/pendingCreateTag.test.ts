/**
 * The pending record of an interrupted create (0.53.51): { [eoa]: { t, s?, a? } } with non-secret values only; a plain string value is the older
 * format (tag only, s unknown). SYNTHETIC values only.
 */
import { clearPendingCreateTag, markPendingForwardAccepted, markPendingForwardSent, readPendingCreateRecord, readPendingCreateRecordChecked, readPendingCreateTag, writePendingCreateTag } from './pendingCreateTag'

const KEY = 'beamio.pendingCreateTag.v2'
const E1 = '0x' + '1'.repeat(40)
const E2 = '0x' + '2'.repeat(40)
const raw = () => JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, unknown>

beforeEach(() => localStorage.clear())

describe('formats', () => {
	it('a written record is { t } and reads as a non-legacy record without s and a', () => {
		writePendingCreateTag(E1, '@synthtag')
		expect(raw()).toEqual({ [E1]: { t: 'synthtag' } })
		expect(readPendingCreateRecord(E1)).toEqual({ tag: 'synthtag', legacy: false })
		expect(readPendingCreateTag(E1)).toBe('synthtag')
	})

	it('a plain string value is the older format: a tag with s unknown (legacy)', () => {
		localStorage.setItem(KEY, JSON.stringify({ [E1]: 'oldtag' }))
		expect(readPendingCreateRecord(E1)).toEqual({ tag: 'oldtag', legacy: true })
		// a later write for the same wallet turns it into the new format
		writePendingCreateTag(E1, 'oldtag')
		expect(raw()).toEqual({ [E1]: { t: 'oldtag' } })
	})

	it('junk is dropped: bad eoa key, empty tag, non-object values, bad times', () => {
		localStorage.setItem(KEY, JSON.stringify({ nope: 'x', [E1]: { t: '' }, [E2]: { t: 'ok', s: -5, a: 'x' } }))
		expect(readPendingCreateRecord(E1)).toBeNull()
		expect(readPendingCreateRecord(E2)).toEqual({ tag: 'ok', legacy: false })
		localStorage.setItem(KEY, 'not json')
		expect(readPendingCreateRecord(E1)).toBeNull()
	})

	it('s and a must be positive integers', () => {
		localStorage.setItem(KEY, JSON.stringify({ [E1]: { t: 'x', s: 1.5, a: 0 }, [E2]: { t: 'y', s: 1700000000000, a: 1700000000500 } }))
		expect(readPendingCreateRecord(E1)).toEqual({ tag: 'x', legacy: false })
		expect(readPendingCreateRecord(E2)).toEqual({ tag: 'y', s: 1700000000000, a: 1700000000500, legacy: false })
	})
})

describe('s and a', () => {
	it('markPendingForwardSent sets s; a new send cycle drops an older a; markPendingForwardAccepted sets a', () => {
		writePendingCreateTag(E1, 'synthtag')
		markPendingForwardSent(E1, 1700000000000)
		expect(raw()).toEqual({ [E1]: { t: 'synthtag', s: 1700000000000 } })
		markPendingForwardAccepted(E1, 1700000000800)
		expect(raw()).toEqual({ [E1]: { t: 'synthtag', s: 1700000000000, a: 1700000000800 } })
		markPendingForwardSent(E1, 1700000009000)
		expect(raw()).toEqual({ [E1]: { t: 'synthtag', s: 1700000009000 } })
	})

	it('writing the same tag again (a retry of step 1) keeps s and a; another tag starts clean', () => {
		writePendingCreateTag(E1, 'synthtag')
		markPendingForwardSent(E1, 1700000000000)
		markPendingForwardAccepted(E1, 1700000000800)
		writePendingCreateTag(E1, 'synthtag')
		expect(raw()).toEqual({ [E1]: { t: 'synthtag', s: 1700000000000, a: 1700000000800 } })
		writePendingCreateTag(E1, 'another')
		expect(raw()).toEqual({ [E1]: { t: 'another' } })
	})

	it('marks without a record, or with a bad time, do nothing', () => {
		markPendingForwardSent(E1, 1700000000000)
		markPendingForwardAccepted(E1, 1700000000000)
		expect(localStorage.getItem(KEY)).toBeNull()
		writePendingCreateTag(E1, 'synthtag')
		markPendingForwardSent(E1, -1)
		markPendingForwardAccepted(E1, NaN)
		expect(raw()).toEqual({ [E1]: { t: 'synthtag' } })
	})
})

describe('non-secret only, bounded, clearable', () => {
	it('the stored values hold only t, s, a', () => {
		writePendingCreateTag(E1, 'synthtag')
		markPendingForwardSent(E1, 1700000000000)
		markPendingForwardAccepted(E1, 1700000000800)
		for (const v of Object.values(raw())) expect(Object.keys(v as object).sort()).toEqual(['a', 's', 't'])
	})

	it('only the newest 8 wallets are kept', () => {
		for (let i = 1; i <= 10; i++) writePendingCreateTag('0x' + i.toString(16).padStart(40, '0'), `tag${i}`)
		expect(Object.keys(raw())).toHaveLength(8)
		expect(readPendingCreateTag('0x' + (1).toString(16).padStart(40, '0'))).toBe('')
		expect(readPendingCreateTag('0x' + (10).toString(16).padStart(40, '0'))).toBe('tag10')
	})

	it('clear removes one wallet and the key when the last one goes', () => {
		writePendingCreateTag(E1, 'a1')
		writePendingCreateTag(E2, 'b2')
		clearPendingCreateTag(E1)
		expect(Object.keys(raw())).toEqual([E2])
		clearPendingCreateTag(E2)
		expect(localStorage.getItem(KEY)).toBeNull()
	})
})

// r12 (2026-12-01): the checked read tells four things apart: a record, no record (nothing stored for this wallet), a storage that cannot be read, and a
// structure that is damaged (not valid JSON, not an object, or this wallet's own entry is not a record). Only the first two are answers about the record.
describe('r12 the checked read: record, no record, unreadable, corrupt', () => {
	const KEY = 'beamio.pendingCreateTag.v2'
	const W = '0x' + '1'.repeat(40)
	const O = '0x' + '2'.repeat(40)
	beforeEach(() => localStorage.clear())
	it('a record', () => {
		writePendingCreateTag(W, 'tag')
		expect(readPendingCreateRecordChecked(W)).toMatchObject({ ok: true, rec: { tag: 'tag' } })
	})
	it('no record: nothing stored at all, or nothing for this wallet', () => {
		expect(readPendingCreateRecordChecked(W)).toEqual({ ok: true, rec: null })
		writePendingCreateTag(O, 'tag')
		expect(readPendingCreateRecordChecked(W)).toEqual({ ok: true, rec: null })
	})
	it('an unreadable storage is not "no record"', () => {
		const refuse = jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
			throw new Error('unreadable')
		})
		try {
			expect(readPendingCreateRecordChecked(W)).toMatchObject({ ok: false, reason: 'unreadable' })
		} finally {
			refuse.mockRestore()
		}
	})
	it('a damaged structure is not "no record": invalid JSON, a non-object, and this wallet\'s own entry that is not a record', () => {
		localStorage.setItem(KEY, '{not json')
		expect(readPendingCreateRecordChecked(W)).toMatchObject({ ok: false, reason: 'corrupt' })
		localStorage.setItem(KEY, '[1,2]')
		expect(readPendingCreateRecordChecked(W)).toMatchObject({ ok: false, reason: 'corrupt' })
		localStorage.setItem(KEY, JSON.stringify({ [W]: 123 }))
		expect(readPendingCreateRecordChecked(W)).toMatchObject({ ok: false, reason: 'corrupt' })
		localStorage.setItem(KEY, JSON.stringify({ [W]: { t: '' } }))
		expect(readPendingCreateRecordChecked(W)).toMatchObject({ ok: false, reason: 'corrupt' })
		// another wallet's damaged entry is not this wallet's business
		localStorage.setItem(KEY, JSON.stringify({ [O]: 123 }))
		expect(readPendingCreateRecordChecked(W)).toEqual({ ok: true, rec: null })
	})
})

// r13 (2026-12-01): absence is legitimate (a record with no s or a); a value that is present but invalid is corrupt, and so is an empty stored value. Writers
// in this format only store a valid s or a (cleanTime), so an invalid present value is damage, not an older shape.
describe('r13 the checked read: absence is legitimate, an invalid s or a is corrupt, an empty value is corrupt', () => {
	const bads = ['"abc"', '0', '-5', '1.5', 'null', '""', 'true']
	for (const bad of bads) {
		it(`an invalid s ${bad} is corrupt, not a record without s`, () => {
			localStorage.setItem(KEY, JSON.stringify({ [E1]: { t: 'tag', s: JSON.parse(bad) } }))
			expect(readPendingCreateRecordChecked(E1)).toMatchObject({ ok: false, reason: 'corrupt' })
		})
		it(`an invalid a ${bad} is corrupt, not a record without a`, () => {
			localStorage.setItem(KEY, JSON.stringify({ [E1]: { t: 'tag', a: JSON.parse(bad) } }))
			expect(readPendingCreateRecordChecked(E1)).toMatchObject({ ok: false, reason: 'corrupt' })
		})
	}
	it('an empty stored value is corrupt (the writers never store one: they store JSON or remove the key)', () => {
		localStorage.setItem(KEY, '')
		expect(readPendingCreateRecordChecked(E1)).toMatchObject({ ok: false, reason: 'corrupt' })
	})
	it('an empty legacy string value is corrupt', () => {
		localStorage.setItem(KEY, JSON.stringify({ [E1]: '' }))
		expect(readPendingCreateRecordChecked(E1)).toMatchObject({ ok: false, reason: 'corrupt' })
	})
	it('absence is legitimate: a record with no s and no a reads as a record', () => {
		localStorage.setItem(KEY, JSON.stringify({ [E1]: { t: 'tag' } }))
		const r = readPendingCreateRecordChecked(E1)
		expect(r).toEqual({ ok: true, rec: { tag: 'tag', legacy: false } })
	})
	it('a valid s and a read as they are; a historical string value reads as a legacy record', () => {
		localStorage.setItem(KEY, JSON.stringify({ [E1]: { t: 'tag', s: 1_800_000_000_000, a: 1_800_000_001_000 } }))
		expect(readPendingCreateRecordChecked(E1)).toEqual({ ok: true, rec: { tag: 'tag', legacy: false, s: 1_800_000_000_000, a: 1_800_000_001_000 } })
		localStorage.setItem(KEY, JSON.stringify({ [E1]: 'tag' }))
		expect(readPendingCreateRecordChecked(E1)).toEqual({ ok: true, rec: { tag: 'tag', legacy: true } })
	})
})
