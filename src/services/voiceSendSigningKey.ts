/**
 * Picks the signing armor for a voice send at the moment of the click. Pure: it reads only what it is given.
 * Placeholder in the red commit: the real selection lands in the next commit.
 */
export type VoiceSigningProfile = { keyID?: unknown; privateKeyArmor?: unknown } | null | undefined

export type VoiceSigningSources = {
	wallet: string
	locked: boolean
	shellKey: (wallet: string) => string
	memoryProfile: VoiceSigningProfile
	pageProfile: VoiceSigningProfile
	eoaOf: (armor: string) => string
}

export function pickVoiceSigningArmor(_input: VoiceSigningSources): string {
	return ''
}
