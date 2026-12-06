/**
 * The browser start holds a record that has no valid mnemonic: such a record is not an entry, and the entry gate decides
 * (onboarding when both sides confirm none; an unknown answer is kept and retried). The hold depends on the mnemonic alone:
 * a record with a private key and a record with neither key nor mnemonic are held the same way (the entry table of
 * 2026-12-06). A shell build never holds here; it decides elsewhere.
 */
import { browserMnemonicEntrySignal } from '@/services/accountJudgement'

export function holdsBrowserStart(data: encrypt_keys_object | null | undefined, shell: boolean): boolean {
	if (shell) return false
	return browserMnemonicEntrySignal({ status: 'loaded', data }) !== 'valid_mnemonic'
}
