/**
 * D stage 2 (DESIGN-D-r1 §二、§四; REVIEW-D-r2 §二 条件 a–d, §五 改法 1–2, §六 test 4–5).
 *
 * The onboarding write scope is process-local and never reaches native. These cases pin: the F1 whitelist for an onboarding create
 * (every unavailable reason is decided, not only the passable ones), the scope lifetime (set, restored on return, restored on throw,
 * nested), owner equality (another owner's save in the same window is not covered), and the other-account native check.
 */
import {
	ONBOARDING_PASSABLE_UNAVAILABLE,
	inOnboardingScopeFor,
	nativeRecordIsOtherAccount,
	onboardingCreatePassable,
	runOnboardingWriteScope,
} from './onboardingWriteScope'

const OWNER_A = `0x${'a'.repeat(40)}`
const OWNER_B = `0x${'b'.repeat(40)}`
const recordOf = (owner: string): { profiles: Array<{ keyID: string }> } => ({ profiles: [{ keyID: owner }] })

/** Every reason readStorageWithStatus can return on `unavailable` (beamio.ts CheckStorageResult, 17 values). */
const ALL_UNAVAILABLE_REASONS = [
	'timeout',
	'indexeddb',
	'invalid_document',
	'vault_unreadable',
	'native_record',
	'native_recovery_needed',
	'native_retry',
	'native_reading',
	'native_unreadable',
	'native_locked',
	'eoa_mismatch',
	'app_update_required',
	'old_shell_upgrade_required',
	'native_not_ready_bounded',
	'native_not_ready_final',
	'native_passcode_not_provided',
	'invalid_phrase',
]

/** F1: the only unavailable reasons an onboarding create may take over (REVIEW-D-r2 条件 b). */
const EXPECTED_PASSABLE = ['native_retry', 'timeout', 'native_not_ready_bounded', 'native_not_ready_final', 'native_passcode_not_provided']

describe('onboardingWriteScope: scope lifetime', () => {
	it('is empty outside any run', () => {
		expect(inOnboardingScopeFor(recordOf(OWNER_A))).toBe(false)
	})

	it('covers the record of the named owner inside the run', async () => {
		await runOnboardingWriteScope(OWNER_A, async () => {
			expect(inOnboardingScopeFor(recordOf(OWNER_A))).toBe(true)
		})
	})

	it('does not cover another owner in the same window (owner equality)', async () => {
		await runOnboardingWriteScope(OWNER_A, async () => {
			expect(inOnboardingScopeFor(recordOf(OWNER_B))).toBe(false)
		})
	})

	it('a null owner means no scope at all', async () => {
		await runOnboardingWriteScope(null, async () => {
			expect(inOnboardingScopeFor(recordOf(OWNER_A))).toBe(false)
		})
	})

	it('a record without an owner is never covered', async () => {
		await runOnboardingWriteScope(OWNER_A, async () => {
			expect(inOnboardingScopeFor({})).toBe(false)
			expect(inOnboardingScopeFor(null)).toBe(false)
		})
	})

	it('is cleared when the run resolves', async () => {
		await runOnboardingWriteScope(OWNER_A, async () => undefined)
		expect(inOnboardingScopeFor(recordOf(OWNER_A))).toBe(false)
	})

	it('is cleared in finally when the run throws', async () => {
		await expect(
			runOnboardingWriteScope(OWNER_A, async () => {
				throw new Error('save_failed')
			})
		).rejects.toThrow('save_failed')
		expect(inOnboardingScopeFor(recordOf(OWNER_A))).toBe(false)
	})

	it('restores the outer scope after a nested run, including a nested throw', async () => {
		await runOnboardingWriteScope(OWNER_A, async () => {
			await runOnboardingWriteScope(OWNER_B, async () => {
				expect(inOnboardingScopeFor(recordOf(OWNER_B))).toBe(true)
				expect(inOnboardingScopeFor(recordOf(OWNER_A))).toBe(false)
			}).catch(() => undefined)
			expect(inOnboardingScopeFor(recordOf(OWNER_A))).toBe(true)
			await expect(
				runOnboardingWriteScope(OWNER_B, async () => {
					throw new Error('inner')
				})
			).rejects.toThrow('inner')
			expect(inOnboardingScopeFor(recordOf(OWNER_A))).toBe(true)
		})
		expect(inOnboardingScopeFor(recordOf(OWNER_A))).toBe(false)
	})
})

describe('onboardingWriteScope: other-account native record', () => {
	it('a native record with no owner keeps the existing refusal rule', () => {
		expect(nativeRecordIsOtherAccount(recordOf(OWNER_A), {})).toBe(false)
		expect(nativeRecordIsOtherAccount(recordOf(OWNER_A), null)).toBe(false)
	})

	it('a native record of a different owner does not refuse the save', () => {
		expect(nativeRecordIsOtherAccount(recordOf(OWNER_A), recordOf(OWNER_B))).toBe(true)
	})

	it('a native record of the same owner is not another account', () => {
		expect(nativeRecordIsOtherAccount(recordOf(OWNER_A), recordOf(OWNER_A))).toBe(false)
	})

	it('owner comparison is case-insensitive (ownerOfRecord lowercases)', () => {
		expect(nativeRecordIsOtherAccount(recordOf(OWNER_A), recordOf(OWNER_A.toUpperCase().replace('0X', '0x')))).toBe(false)
	})
})

describe('onboardingWriteScope: F1 whitelist for an onboarding create', () => {
	it('the passable set is exactly the adopted five reasons', () => {
		expect([...ONBOARDING_PASSABLE_UNAVAILABLE].sort()).toEqual([...EXPECTED_PASSABLE].sort())
	})

	it('a locked store is passable only inside the onboarding scope', () => {
		expect(onboardingCreatePassable({ status: 'locked' }, true)).toBe(true)
		expect(onboardingCreatePassable({ status: 'locked' }, false)).toBe(false)
	})

	it('loaded and empty are never decided by this rule', () => {
		expect(onboardingCreatePassable({ status: 'loaded' }, true)).toBe(false)
		expect(onboardingCreatePassable({ status: 'empty' }, true)).toBe(false)
	})

	it('nothing is passable outside the onboarding scope', () => {
		for (const reason of ALL_UNAVAILABLE_REASONS) {
			expect(onboardingCreatePassable({ status: 'unavailable', reason }, false)).toBe(false)
		}
	})

	it.each(EXPECTED_PASSABLE)('the passable reason %s is taken over inside the scope', reason => {
		expect(onboardingCreatePassable({ status: 'unavailable', reason }, true)).toBe(true)
	})

	it('every other unavailable reason stays refused inside the scope', () => {
		const refused = ALL_UNAVAILABLE_REASONS.filter(r => !EXPECTED_PASSABLE.includes(r))
		expect(refused.length).toBe(ALL_UNAVAILABLE_REASONS.length - EXPECTED_PASSABLE.length)
		for (const reason of refused) {
			expect({ reason, passable: onboardingCreatePassable({ status: 'unavailable', reason }, true) }).toEqual({ reason, passable: false })
		}
	})

	it('an unavailable result without a reason is refused', () => {
		expect(onboardingCreatePassable({ status: 'unavailable' }, true)).toBe(false)
	})
})
