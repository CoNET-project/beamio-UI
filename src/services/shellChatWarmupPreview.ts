import { getHomeHandoffGeneration } from './homeBridgeHandoff'

export type ShellChatWarmupPreview = { eoa: string; generation: number }
let preview: ShellChatWarmupPreview | null = null
const listeners = new Set<() => void>()

export const getShellChatWarmupPreview = (): ShellChatWarmupPreview | null => preview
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

export function clearShellChatWarmupPreview(): void {
	if (!preview) return
	preview = null
	for (const listener of listeners) listener()
}

export function shellChatWarmupPreviewMatches(eoa: string, generation = getHomeHandoffGeneration()): boolean {
	const normalized = String(eoa || '').trim().toLowerCase()
	return !!preview && !!normalized && preview.eoa === normalized && preview.generation === generation
}
