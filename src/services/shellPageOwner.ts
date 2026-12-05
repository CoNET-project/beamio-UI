/**
 * The shell's page owner is public profile state; it must never be derived from a page signing key.
 * Non-preview helper (moved out of the removed read-only preview module): it normalizes the owner
 * used by the shell start path and by the home handoff context.
 */
export function shellPageOwnerFromProfile(profileOwner: unknown): string {
	const normalized = String(profileOwner || '').trim().toLowerCase()
	return /^0x[0-9a-f]{40}$/.test(normalized) ? normalized : ''
}
