/**
 * Picks the signing armor for a voice send at the moment of the click. Pure: it reads only what it is given and
 * never writes, logs or reports the key material. Order: the shell session's held key, then the in-memory account
 * profile, then the page copy. Each candidate must derive the draft's wallet; a locked chat yields no key.
 */
import { getSigningPrivateKeyArmor } from './derivedSigningArmor'

export type VoiceSigningProfile = { keyID?: unknown; privateKeyArmor?: unknown } | null | undefined

export type VoiceSigningSources = {
	wallet: string
	locked: boolean
	shellKey: (wallet: string) => string
	memoryProfile: VoiceSigningProfile
	pageProfile: VoiceSigningProfile
	eoaOf: (armor: string) => string
}

const normalize = (value: unknown): string => (typeof value === 'string' ? value.trim().toLowerCase() : '')

export function pickVoiceSigningArmor(input: VoiceSigningSources): string {
	if (input.locked) return ''
	const wallet = normalize(input.wallet)
	if (!wallet) return ''

	const fromShell = (): string => {
		try {
			return input.shellKey(input.wallet) || ''
		} catch {
			return ''
		}
	}
	const fromProfile = (profile: VoiceSigningProfile): string => {
		if (!profile || normalize(profile.keyID) !== wallet) return ''
		return getSigningPrivateKeyArmor(profile)
	}
	const candidates = [fromShell, () => fromProfile(input.memoryProfile), () => fromProfile(input.pageProfile)]

	for (const candidate of candidates) {
		const armor = candidate()
		if (!armor) continue
		try {
			if (normalize(input.eoaOf(armor)) === wallet) return armor
		} catch {
			// Malformed key material counts as a mismatch; its content never leaves this function.
		}
	}
	return ''
}
