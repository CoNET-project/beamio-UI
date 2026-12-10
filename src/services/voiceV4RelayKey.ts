/**
 * The relay keyID label of an announced relay public key (R3-P1). The label is the uppercase hex keyID of the key's encryption
 * subkey, which for an infrastructure node equals its registry `domain` (the node table checks keyID === domain). It is page-side
 * material: the Worker receives it as a channel's internal `relay` label and never reads an armor itself.
 */
import { readKey } from 'openpgp'

/** The uppercase encryption-subkey keyID of `armor`, or null when it is not a readable public key with an encryption subkey. */
export async function relayLabelOfArmor(armor: unknown): Promise<string | null> {
  if (typeof armor !== 'string' || !armor.includes('-----BEGIN PGP PUBLIC KEY BLOCK-----')) return null
  try {
    const key = await readKey({ armoredKey: armor })
    return (await key.getEncryptionKey()).getKeyID().toHex().toUpperCase()
  } catch {
    return null
  }
}
