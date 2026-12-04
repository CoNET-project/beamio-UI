import { pageMnemonicField } from '@/services/pageMnemonicField'
import { ethers } from 'ethers'

/** Local PouchDB wallet has a plaintext 12-word mnemonic (consumer apps may persist it). */
export function hasLocalPlaintextMnemonic(data: encrypt_keys_object | null | undefined): boolean {
	return Boolean(typeof data?.mnemonicPhrase === 'string' && data.mnemonicPhrase.trim())
}

/** Local profile has a derived EOA private key armor (may exist without mnemonicPhrase briefly). */
export function hasLocalPrivateKeyArmor(data: encrypt_keys_object | null | undefined): boolean {
	const armor = data?.profiles?.[0]?.privateKeyArmor
	return Boolean(typeof armor === 'string' && armor.trim())
}

/** Any local signing material (mnemonic and/or privateKeyArmor). */
export function hasLocalSigningMaterial(data: encrypt_keys_object | null | undefined): boolean {
	return hasLocalPlaintextMnemonic(data) || hasLocalPrivateKeyArmor(data)
}

/**
 * 1423/1428: the only account credential is a valid BIP39 mnemonic. It must be present, validate, and derive an EOA. A private key
 * armor or a device hint is never account evidence (no legacy private-key compatibility).
 */
export function hasValidMnemonic(data: encrypt_keys_object | null | undefined): boolean {
	const phrase = typeof data?.mnemonicPhrase === 'string' ? data.mnemonicPhrase.trim() : ''
	if (!phrase) return false
	try {
		return /^0x[0-9a-fA-F]{40}$/.test(ethers.Wallet.fromPhrase(phrase).address)
	} catch {
		return false
	}
}

/**
 * Page-side unrecognised secret: a record with no mnemonic that still carries a non-empty secret-class field the reader did not recognise is not an
 * empty record. Checked on the record after the start read has opened every recognised wrap, so what remains is: a secret-named field whose value is an
 * object or another non-string shape (privateKeyArmor, mnemonicPhrase, ...), or a non-empty `*Wrap` sibling (privateKeyArmorWrap, pgpKey.privateKeyArmorWrap,
 * a top-level privateKeyArmorWrap). A string key or phrase is handled by the existing rules; an address alone is not a secret. Scans the top level,
 * profiles[*] and profiles[*].pgpKey only (never the chat containers).
 */
export function hasUnrecognizedSecret(data: encrypt_keys_object | null | undefined): boolean {
	const nonEmpty = (v: unknown): boolean => v !== undefined && v !== null && v !== '' && !(typeof v === 'object' && Object.keys(v as object).length === 0)
	const SECRET_KEY = /(privatekey|mnemonic|secret|seed)/i
	const flagged = (o: unknown): boolean => {
		if (!o || typeof o !== 'object' || Array.isArray(o)) return false
		for (const [k, v] of Object.entries(o as Record<string, unknown>)) {
			const wrap = /Wrap$/.test(k)
			if ((wrap || SECRET_KEY.test(k)) && nonEmpty(v) && (wrap || typeof v !== 'string')) return true
		}
		return false
	}
	const d = data as unknown as Record<string, unknown> | null | undefined
	if (!d || typeof d !== 'object') return false
	if (flagged(d)) return true
	const profiles = Array.isArray(d.profiles) ? (d.profiles as unknown[]).flat() : []
	for (const p of profiles) {
		if (flagged(p)) return true
		if (p && typeof p === 'object' && flagged((p as Record<string, unknown>).pgpKey)) return true
	}
	return false
}

/** Registered Beamio account in local storage (EOA + @beamioTag), independent of mnemonic presence. */
export function hasCompletedBeamioAccount(data: encrypt_keys_object | null | undefined): boolean {
	if (!data) return false
	const eoa = data.profiles?.[0]?.keyID
	if (!eoa || !ethers.isAddress(eoa)) return false
	const accountName = data.beamio?.accountName
	if (!accountName || typeof accountName !== 'string' || !accountName.trim()) return false
	return true
}

/**
 * Trusted-empty local wallet blob: no signing secrets and no completed Beamio account.
 * Must enter first-time onboarding — never "Wallet storage is unavailable".
 */
export function isTrustedEmptyWalletBlob(data: encrypt_keys_object | null | undefined): boolean {
	if (!data) return true
	return !hasLocalSigningMaterial(data) && !hasCompletedBeamioAccount(data)
}

/**
 * Existing account on device but no plaintext mnemonic — must recover via BeamioTag + password
 * (CoNET chain) before using the app. See `beamio-consumer-wallet-signing-storage.mdc`.
 */
export function consumerAppNeedsWalletRecover(data: encrypt_keys_object | null | undefined): boolean {
	return hasCompletedBeamioAccount(data) && !hasLocalPlaintextMnemonic(data)
}

/**
 * Scheme A: the page sends an account without a plaintext mnemonic to its own recovery only outside a shell. In a
 * shell the native side holds the EOA key and owns recovery (the page recovery entry throws native_recovery_only there).
 */
export function pageWalletRecoverNeeded(data: encrypt_keys_object | null | undefined, shell: boolean): boolean {
	// in the browser a record with only a private key (no valid mnemonic) goes to onboarding, and its data is kept.
	// The browser recovery route is not used for it (no plaintext mnemonic means no account credential here, E7).
	if (!shell && hasLocalPrivateKeyArmor(data) && !hasLocalPlaintextMnemonic(data)) return false
	return !shell && consumerAppNeedsWalletRecover(data)
}

/** Scheme A: a plaintext mnemonic is required by the page only outside a shell (the shell holds the EOA key). */
export function pagePlaintextMnemonicMissing(data: encrypt_keys_object | null | undefined, shell: boolean): boolean {
	return !shell && !hasLocalPlaintextMnemonic(data)
}

/** Normalized @beamioTag (no leading @) from local wallet blob, if present. */
export function knownBeamioAccountNameFromStorage(
	data: encrypt_keys_object | null | undefined,
): string {
	const raw = data?.beamio?.accountName
	if (typeof raw !== 'string') return ''
	const trimmed = raw.trim().replace(/^@+/, '')
	return trimmed
}

/** `?beamioTag=` from current page URL (restore / deep link). */
export function beamioTagFromUrlSearch(): string {
	if (typeof window === 'undefined') return ''
	const raw = new URLSearchParams(window.location.search).get('beamioTag')?.trim()
	if (!raw) return ''
	return raw.replace(/^@+/, '')
}

/**
 * The page mnemonic verdict (2026-11-30). Three answers are kept apart:
 * - `none`: the record holds no phrase (nothing to judge);
 * - `eoa`: a valid BIP-39 phrase (Wallet.fromPhrase: English list, empty passphrase, m/44'/60'/0'/0/0, index 0) and its EOA;
 * - `invalid`: a CONFIRMED BIP-39 invalid phrase. Only ethers' own structure errors count (length, word at index N, checksum); the
 *   phrase cannot be a mnemonic of any wallet;
 * - `undecidable`: the derivation did not finish for another reason (a runtime fault, a realm or BytesLike error). Whether the phrase is valid
 *   is unknown, so it is neither a verdict of invalid nor of no mnemonic.
 * The structure check is ethers' own message for the pinned 6.16 package (test: consumerWalletGate.mnemonicVerdict.test.ts, real vectors).
 */
export type MnemonicEoaVerdict = { kind: 'none' } | { kind: 'eoa'; eoa: string } | { kind: 'invalid' } | { kind: 'undecidable' }

const BIP39_STRUCTURE_ERROR = /^invalid mnemonic (length|word at index \d+|checksum)\b/

/**
 * S25 D1: true only when the error of an ethers derivation attempt is one of BIP-39's structure errors (length, word at index N, checksum).
 * It is the one criterion for a confirmed invalid phrase, shared by the page verdict below and the native pre-read (nativeRecovery).
 */
export function isBip39StructureRejection(ex: unknown): boolean {
	const e = (ex ?? {}) as { code?: unknown; shortMessage?: unknown }
	return e.code === 'INVALID_ARGUMENT' && typeof e.shortMessage === 'string' && BIP39_STRUCTURE_ERROR.test(e.shortMessage)
}

export function mnemonicEoaVerdict(data: encrypt_keys_object | null | undefined): MnemonicEoaVerdict {
	const phrase = typeof data?.mnemonicPhrase === 'string' ? data.mnemonicPhrase.trim() : ''
	if (!phrase) return { kind: 'none' }
	let address: unknown
	try {
		address = ethers.Wallet.fromPhrase(phrase).address
	} catch (ex: unknown) {
		return isBip39StructureRejection(ex) ? { kind: 'invalid' } : { kind: 'undecidable' }
	}
	return typeof address === 'string' && /^0x[0-9a-fA-F]{40}$/.test(address) ? { kind: 'eoa', eoa: address.toLowerCase() } : { kind: 'undecidable' }
}

/**
 * 1423 / 1428: the EOA derived from the page's valid mnemonic, or '' when there is no valid mnemonic (invalid or undecidable alike).
 * Callers that must tell a confirmed invalid phrase from an undecidable derivation use mnemonicEoaVerdict.
 */
export function validMnemonicEoa(data: encrypt_keys_object | null | undefined): string {
	const verdict = mnemonicEoaVerdict(data)
	return verdict.kind === 'eoa' ? verdict.eoa : ''
}

/**
 * A shell record that carries only the EOA private-key copy and no mnemonic (R94). Such a copy is not an account: when both sides confirm
 * that there is no mnemonic (the page record here, and the native walletEoaAddress answering no_key), the start goes on to onboarding.
 * A record with a mnemonic, or a completed Beamio account, is never judged here (the native recovery route keeps it). Read-only.
 */
export function isKeyOnlyCopyWithoutMnemonic(data: encrypt_keys_object | null | undefined): boolean {
	if (!data) return false
	// any mnemonicPhrase value other than absent (a phrase, a v3 envelope, or an unknown shape) is never a key-only copy
	if (pageMnemonicField(data).kind !== 'absent') return false
	if (hasCompletedBeamioAccount(data)) return false
	return hasLocalPrivateKeyArmor(data)
}
