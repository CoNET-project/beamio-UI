/**
 * The OpenPGP private-key check of the own backup (J823 行为 3 and 4). A decrypted backup is trusted as the chat key only when it parses
 * as a private key. Any other text (a public key, junk, a broken or empty armor) is not a key and is never returned as pgpKey.
 */
import { readKey } from 'openpgp'

/** The public armor of the private key in `armored`, or null when the text is not a usable OpenPGP private key. */
export async function publicArmorOfPrivateKey(armored: string): Promise<string | null> {
	const text = String(armored || '').trim()
	if (!text) return null
	try {
		const key = await readKey({ armoredKey: text })
		if (!key.isPrivate()) return null
		return key.toPublic().armor()
	} catch {
		return null
	}
}
