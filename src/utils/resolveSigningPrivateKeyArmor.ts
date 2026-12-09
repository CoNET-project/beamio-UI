import { ensureProfilePrivateKeyArmorFromMnemonic } from '@/services/beamio'
import { CoNET_Data, setCoNET_Data } from '@/utils/globals'
import { shellChatBlockedNow } from '@/services/shellChatCapability'
import { getSigningPrivateKeyArmor } from '@/services/derivedSigningArmor'
import { getChatAccessState } from '@/services/passcode/chatAccessGuard'

type ProfileWithKey = { privateKeyArmor?: unknown; keyID?: unknown } | null | undefined

/**
 * Signing material for open-claim / EIP-712 flows.
 * Prefer in-memory profile; then `CoNET_Data` (IndexedDB + mnemonic hydrate).
 * Consumer apps may persist `privateKeyArmor` locally — see `beamio-consumer-wallet-signing-storage.mdc`.
 * A sealed (wrap object) slot never throws: its derived armor is read from memory (derivedSigningArmor.ts).
 */
export function resolveSigningPrivateKeyArmor(profile?: ProfileWithKey): string {
	// Option A: a shell without the chat capability holds no page key for signing.
	if (shellChatBlockedNow()) return ''
	// A non-empty string slot wins; otherwise the derived entry for the same keyID. Pure: no write.
	const fromProfile = getSigningPrivateKeyArmor(profile)
	if (fromProfile) return fromProfile
	// Locked UI (chatAccessGuard): no re-derivation from the mnemonic still in memory and no refill of the derived cache until unlock.
	if (getChatAccessState().locked) return ''
	const hydrated = ensureProfilePrivateKeyArmorFromMnemonic(CoNET_Data)
	if (hydrated && hydrated !== CoNET_Data) {
		setCoNET_Data(hydrated)
	}
	return getSigningPrivateKeyArmor(hydrated?.profiles?.[0])
}
