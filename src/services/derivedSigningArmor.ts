/**
 * Signing armor derived from the mnemonic for an account whose stored `privateKeyArmor` slot is a wrap object
 * (sealed by the passcode). The derived key lives only in this module's memory: it is never written back to the
 * profile or to storage, never logged, and never sent to the shell. One account at a time; the entry is returned
 * only for the same keyID. Cleared when the account is replaced, logged out or reset.
 *
 * This module imports nothing from the app, so both `beamio.ts` (derives) and the readers (get) can use it without a cycle.
 */

type DerivedEntry = { keyID: string; armor: string }

let entry: DerivedEntry | null = null

const normKeyId = (keyID: unknown): string => (typeof keyID === 'string' ? keyID.trim().toLowerCase() : '')

/** Keeps the armor derived for `keyID` (memory only). Replaces any entry of another account. */
export function rememberDerivedSigningArmor(keyID: unknown, armor: string): void {
  const id = normKeyId(keyID)
  entry = id && armor ? { keyID: id, armor } : null
}

/** The derived armor for `keyID`, or '' when none is held for that account. Pure. */
export function derivedSigningArmorFor(keyID: unknown): string {
  const id = normKeyId(keyID)
  if (!entry || !id) return ''
  return entry.keyID === id ? entry.armor : ''
}

/** Drops the derived armor (account replaced, logout, reset). */
export function clearDerivedSigningArmor(): void {
  entry = null
}

/**
 * Pure read of the signing armor of a profile. Never throws, never writes.
 * A non-empty string slot wins (trimmed); otherwise the derived entry for the same keyID; otherwise ''.
 */
export function getSigningPrivateKeyArmor(
  profile: { privateKeyArmor?: unknown; keyID?: unknown } | null | undefined,
): string {
  const slot = profile?.privateKeyArmor
  if (typeof slot === 'string') {
    const trimmed = slot.trim()
    if (trimmed) return trimmed
  }
  return derivedSigningArmorFor(profile?.keyID)
}
