/**
 * Item 7 (PM r3 F1, 2026-12-04): parseWalletStatusResult keeps two additive fields for an explicit `unreadable` answer.
 * The normalised notReadyReason (R-29) is unchanged for every answer. Synthetic values only.
 */
import { parseWalletStatusResult } from './accountPresence'

const isAddr = (a: string) => /^0x[0-9a-fA-F]{40}$/.test(a)
const parse = (result: unknown) => parseWalletStatusResult(result, isAddr)

describe('item 7 r3 F1: explicit unreadable answers keep unreadableExplicit and a checked reasonCategory', () => {
	it('explicit unreadable with a category: both fields are set, notReadyReason stays unreadable', () => {
		expect(parse({ status: 'not_ready', notReadyReason: 'unreadable', reason: 'record_unreadable' })).toEqual({
			status: 'not_ready',
			notReadyReason: 'unreadable',
			unreadableExplicit: true,
			reasonCategory: 'record_unreadable',
		})
	})
	it('explicit unreadable without a reason: unreadableExplicit only, no reasonCategory key at all', () => {
		const out = parse({ status: 'not_ready', notReadyReason: 'unreadable' })
		expect(out).toEqual({ status: 'not_ready', notReadyReason: 'unreadable', unreadableExplicit: true })
		expect(Object.keys(out)).not.toContain('reasonCategory')
	})
	it('an empty or non-string reason is not kept', () => {
		for (const reason of ['', 42, null, { x: 1 }]) {
			const out = parse({ status: 'not_ready', notReadyReason: 'unreadable', reason })
			expect(out).toEqual({ status: 'not_ready', notReadyReason: 'unreadable', unreadableExplicit: true })
			expect(Object.keys(out)).not.toContain('reasonCategory')
		}
	})
	it('a category outside [a-z0-9_] is not kept (uppercase, spaces, punctuation)', () => {
		for (const reason of ['Record_Unreadable', 'record unreadable', 'record-unreadable', 'record.unreadable']) {
			const out = parse({ status: 'not_ready', notReadyReason: 'unreadable', reason })
			expect(Object.keys(out)).not.toContain('reasonCategory')
			expect(out).toMatchObject({ unreadableExplicit: true })
		}
	})
	it('a category of 64 characters is kept; 65 characters is not', () => {
		const ok = 'a'.repeat(64)
		const tooLong = 'a'.repeat(65)
		expect(parse({ status: 'not_ready', notReadyReason: 'unreadable', reason: ok })).toMatchObject({ reasonCategory: ok })
		expect(Object.keys(parse({ status: 'not_ready', notReadyReason: 'unreadable', reason: tooLong }))).not.toContain('reasonCategory')
	})
	it('a digit-bearing category is kept: [a-z0-9_] only', () => {
		expect(parse({ status: 'not_ready', notReadyReason: 'unreadable', reason: 'mnemonic_unverified2' })).toMatchObject({ reasonCategory: 'mnemonic_unverified2' })
	})
})

describe('item 7 r3 F1: normalised answers are unchanged (R-29), and gain no explicit fields', () => {
	it('R-29: an unknown notReadyReason is still normalised to unreadable, and carries no explicit field', () => {
		expect(parse({ status: 'not_ready', notReadyReason: 'rollback_pending' })).toEqual({ status: 'not_ready', notReadyReason: 'unreadable' })
		expect(parse({ status: 'not_ready' })).toEqual({ status: 'not_ready', notReadyReason: 'unreadable' })
	})
	it('R-29: a missing notReadyReason with a reason is still normalised, with no explicit field (a reason alone is not explicit)', () => {
		const out = parse({ status: 'not_ready', reason: 'record_unreadable' })
		expect(out).toEqual({ status: 'not_ready', notReadyReason: 'unreadable' })
		expect(Object.keys(out)).not.toContain('unreadableExplicit')
	})
	it('the other reasons are returned as before, with no explicit field, even when a reason is present', () => {
		for (const notReadyReason of ['key_only', 'g1_uninitialized', 'passcode_not_provided']) {
			expect(parse({ status: 'not_ready', notReadyReason, reason: 'record_unreadable' })).toEqual({ status: 'not_ready', notReadyReason })
		}
	})
	it('the other statuses are unchanged', () => {
		expect(parse({ status: 'no_key' })).toEqual({ status: 'no_key' })
		expect(parse({ status: 'unknown' })).toEqual({ status: 'unknown' })
	})
})
