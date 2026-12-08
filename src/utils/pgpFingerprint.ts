/**
 * The fingerprint a contact's key is compared and verified by (spec.5). It is the OpenPGP standard fingerprint of the
 * public key, as the Chat SDK reads it: lowercase hex, 40 characters for v4 and 64 for v5/v6. It is not a hash of the armor text: the same key
 * can come as armor that differs in line breaks or headers, and the armor hash would then differ.
 */
import { readKey } from 'openpgp'

export async function openPgpFingerprintOfArmor(armor: string): Promise<string> {
	const key = await readKey({ armoredKey: armor.trim() })
	return key.getFingerprint().toLowerCase()
}

/**
 * the OpenPGP fingerprint (lowercase hex) of the key that actually ENCRYPTS to this public key: the encryption subkey that OpenPGP selects (`getEncryptionKey`),
 * or the primary key when it has no encryption subkey. The AddressPGP record's `userPgpKeyID` is the key ID of this subkey (measured on the chain: it is not the
 * primary key's ID), so the first-contact chain trust (chainPgpTrust.ts) compares the record's id with this value, while the pinned/compared fingerprint stays the primary
 * key's (`openPgpFingerprintOfArmor`).
 */
export async function openPgpEncryptionKeyFingerprintOfArmor(armor: string): Promise<string> {
	const key = await readKey({ armoredKey: armor.trim() })
	const enc = await key.getEncryptionKey()
	return enc.getFingerprint().toLowerCase()
}

// The algorithms this client verifies (the call-key rule, the same in the PWA and both SDKs). A key that uses anything else is refused.
// The numbers are the OpenPGP algorithm IDs as openpgp 6.3.0 writes them for the legacy EdDSA/ECDH keys this client generates:
// EdDSA 22 (Ed25519), ECDH 18 (Curve25519); SHA-256 8, SHA-384 9, SHA-512 10. They are written out here rather than read from openpgp's
// `enums` at load time, so that a module which mocks openpgp without `enums` can still load this file.
const PRIMARY_ALGORITHM = 22
const ENCRYPTION_ALGORITHM = 18
const ED25519 = 'ed25519Legacy'
const CURVE25519 = 'curve25519Legacy'
const SHA2_HASHES: ReadonlySet<number> = new Set([8, 9, 10])

function isSha2(hash: number | null | undefined): boolean {
	return hash !== null && hash !== undefined && SHA2_HASHES.has(hash)
}

function curveOf(packet: unknown): string {
	const oid = (packet as { publicParams?: { oid?: { getName?: () => string } } } | null | undefined)?.publicParams?.oid
	return typeof oid?.getName === 'function' ? oid.getName() : ''
}

/**
 * Throws for a public key that uses an algorithm, curve or hash outside the verifiable set: the primary key is EdDSA on Ed25519; every
 * subkey is ECDH on Curve25519 (encrypting) or EdDSA on Ed25519 (signing); every self-certification and binding signature uses SHA-2.
 * The encryption subkey itself is read by openPgpEncryptionKeyFingerprintOfArmor, which refuses a key that has none.
 */
export async function assertVerifiableKeyOfArmor(armor: string): Promise<void> {
	const key = await readKey({ armoredKey: armor.trim() })
	if (key.keyPacket.algorithm !== PRIMARY_ALGORITHM || curveOf(key.keyPacket) !== ED25519) throw new Error('unverifiable primary key')
	if (key.users.length === 0) throw new Error('no user id')
	for (const user of key.users) {
		if (user.selfCertifications.length === 0 || !user.selfCertifications.every((s) => isSha2(s.hashAlgorithm))) {
			throw new Error('unverifiable self-certification')
		}
	}
	for (const sub of key.subkeys) {
		const sp = sub.keyPacket
		const curve = curveOf(sp)
		const allowed = (sp.algorithm === ENCRYPTION_ALGORITHM && curve === CURVE25519) || (sp.algorithm === PRIMARY_ALGORITHM && curve === ED25519)
		if (!allowed) throw new Error('unverifiable subkey')
		if (sub.bindingSignatures.length === 0 || !sub.bindingSignatures.every((s) => isSha2(s.hashAlgorithm))) {
			throw new Error('unverifiable binding signature')
		}
	}
}

/** The fingerprint as the user compares it: groups of four characters, in upper case. */
export function formatFingerprintForCompare(fingerprint: string): string {
	return (fingerprint.toUpperCase().match(/.{1,4}/g) ?? []).join(' ')
}

/**
 * The fingerprint as it is stored with the chat copy (`chatData.keyFingerprint`). The value carries its scheme, so a value stored before the
 * OpenPGP fingerprint was used (an armor SHA-256, from an earlier build) is never read as a baseline: it has no scheme and is treated as none
 * (an old value compared with an OpenPGP fingerprint always differs).
 */
const STORED_SCHEME = 'openpgp:'

export function storedKeyFingerprint(fingerprint: string): string {
	return `${STORED_SCHEME}${fingerprint.toLowerCase()}`
}

/** The OpenPGP fingerprint of a stored value, or undefined when the value is missing or has no OpenPGP scheme (no baseline). */
export function readStoredKeyFingerprint(stored: string | undefined | null): string | undefined {
	if (!stored || !stored.startsWith(STORED_SCHEME)) return undefined
	const fp = stored.slice(STORED_SCHEME.length).trim()
	return /^[0-9a-f]{40}$|^[0-9a-f]{64}$/.test(fp) ? fp : undefined
}
