import { getHomeHandoffGeneration } from './homeBridgeHandoff'

export type ShellChatWarmupPreview = { eoa: string; generation: number }
let preview: ShellChatWarmupPreview | null = null
const listeners = new Set<() => void>()

export const getShellChatWarmupPreview = (): ShellChatWarmupPreview | null => preview

/** The shell's page owner is public profile state; it must never be derived from a page signing key. */
export function shellChatWarmupOwnerFromProfile(profileOwner: unknown): string {
	const normalized = String(profileOwner || '').trim().toLowerCase()
	return /^0x[0-9a-f]{40}$/.test(normalized) ? normalized : ''
}

export const subscribeShellChatWarmupPreview = (listener: () => void): (() => void) => {
	listeners.add(listener)
	return () => listeners.delete(listener)
}

export function grantShellChatWarmupPreview(eoa: string, generation = getHomeHandoffGeneration()): boolean {
	const normalized = String(eoa || '').trim().toLowerCase()
	if (!/^0x[0-9a-f]{40}$/.test(normalized) || !Number.isInteger(generation)) return false
	preview = { eoa: normalized, generation }
	for (const listener of listeners) listener()
	return true
}

/** Grants the read-only preview only when the native result, shell profile, and captured page owner agree. */
export function grantShellChatWarmupPreviewForOwner(
	nativeEoa: unknown,
	pageOwner: unknown,
	profileOwner: unknown,
	generation: number,
): boolean {
	const native = shellChatWarmupOwnerFromProfile(nativeEoa)
	const page = shellChatWarmupOwnerFromProfile(pageOwner)
	const profile = shellChatWarmupOwnerFromProfile(profileOwner)
	if (!native || native !== page || native !== profile) return false
	return grantShellChatWarmupPreview(native, generation)
}

export function clearShellChatWarmupPreview(): void {
	if (!preview) return
	preview = null
	for (const listener of listeners) listener()
}

export function shellChatWarmupPreviewMatches(eoa: string, generation = getHomeHandoffGeneration()): boolean {
	const normalized = String(eoa || '').trim().toLowerCase()
	return !!preview && !!normalized && preview.eoa === normalized && preview.generation === generation
}
