/**
 * D (DESIGN-D-r1 §二、§四; REVIEW-D-r2 §二 条件 a–d、§五 改法 1–2): the onboarding write scope.
 *
 * A save made by the onboarding (create or restore; never the hold page's restore) may pass the guard that refuses another account's
 * record, for the one owner it names. The scope is a process-local value set around that one save and cleared in `finally`. It is never
 * sent to native and never read by the bridge. A save of another owner in the same window is not covered (owner equality).
 */
import { ownerOfRecord } from './walletRecordGroups'

let scopedOwner: string | null = null

/** Runs one save under the onboarding scope of `owner` (null: no scope). The previous value is restored when the save ends or throws. */
export const runOnboardingWriteScope = async <T>(owner: string | null, run: () => Promise<T>): Promise<T> => {
  const previous = scopedOwner
  scopedOwner = owner
  try {
    return await run()
  } finally {
    scopedOwner = previous
  }
}

/** True when the record being saved is the owner the onboarding scope names. */
export const inOnboardingScopeFor = (temp: unknown): boolean => {
  const owner = scopedOwner
  return !!owner && owner === ownerOfRecord(temp)
}

/**
 * True when the native record names another account (a non-empty owner different from the record being saved). Such a record never
 * refuses an onboarding save. A native record with no owner keeps the existing rule.
 */
export const nativeRecordIsOtherAccount = (temp: unknown, nativeExisting: unknown): boolean => {
  const other = ownerOfRecord(nativeExisting)
  return other !== '' && other !== ownerOfRecord(temp)
}

/**
 * F1 (REVIEW-D-r2 §二 条件 b): the unavailable reasons an onboarding create may take over. Every other reason stays refused:
 * invalid_document, vault_unreadable, eoa_mismatch and native_recovery_needed are a corrupt or foreign record; the rest are not decided here.
 */
export const ONBOARDING_PASSABLE_UNAVAILABLE: ReadonlySet<string> = new Set([
  'native_retry',
  'timeout',
  'native_not_ready_bounded',
  'native_not_ready_final',
  'native_passcode_not_provided',
])

/**
 * F1: an onboarding create may pass a store that is locked (page passcode wrap) or unavailable for a passable reason. Outside the
 * onboarding scope nothing changes: a locked or unavailable store is refused.
 */
export const onboardingCreatePassable = (local: { status: string; reason?: string }, onboardingScope: boolean): boolean => {
  if (!onboardingScope) return false
  if (local.status === 'locked') return true
  return local.status === 'unavailable' && ONBOARDING_PASSABLE_UNAVAILABLE.has(String(local.reason))
}
