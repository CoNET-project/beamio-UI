/**
 * plan A (project decision 2026-11-13): the PGP identity of an account is restored from its encrypted backup, and
 * nothing is generated, registered or overwritten on the user's behalf. This module classifies the chain state. Pure.
 *
 * Failure codes (provisional names, to be confirmed by the interface owner; the spec does not name them yet):
 * - pgp_backup_missing: the record exists (or the local key exists) and the backup is absent.
 * - pgp_backup_undecryptable: the backup is present but cannot be opened with the account key.
 * - pgp_fingerprint_mismatch: the chain holds a different user key than the local key.
 */
import type { OwnChainRead } from './chatOwnRoutePlan'

export type PgpRestoreFailure = 'pgp_backup_missing' | 'pgp_backup_undecryptable' | 'pgp_fingerprint_mismatch' | 'pgp_invalid_private' | 'pgp_registration_missing' | 'pgp_verify_failed'

export const PGP_RESTORE_FAILURES: readonly PgpRestoreFailure[] = [
	'pgp_backup_missing',
	'pgp_backup_undecryptable',
	'pgp_fingerprint_mismatch',
	'pgp_registration_missing',
	// J823 行为 4: a decrypted backup that is not a usable private key (judged invalid_private; silent rotation, no notice).
	'pgp_invalid_private',
	// pgpRestore failed the native challenge-signature gate: nothing was written. A failure with the user's entry; never an automatic retry.
	'pgp_verify_failed',
]

export function isPgpRestoreFailure(value: unknown): value is PgpRestoreFailure {
	return typeof value === 'string' && (PGP_RESTORE_FAILURES as readonly string[]).includes(value)
}

export type PgpClassification =
	| { kind: 'ok' }
	| { kind: 'new_account' }
	| { kind: 'failure'; code: PgpRestoreFailure }
	| { kind: 'read_error'; reason: string }

const norm = (s: string | undefined | null): string => String(s || '').trim().toUpperCase()

/**
 * Classifies the chain state against the local key.
 * - With a local key (a working account): only a chain user key that differs from it is a failure. Any other state keeps the
 *   account as it is, exactly as before; a missing backup alone does not stop a working key.
 * - Without a local key (a restore): an absent record is a new account; a record whose backup is missing or cannot be opened
 *   is a failure. A failed read is never a failure: it is retried.
 */
export function classifyOwnPgp(input: { read: OwnChainRead; localKeyID: string; hasLocalKey: boolean; privateKeyValid?: boolean }): PgpClassification {
	const { read } = input
	if (read.status === 'error') return { kind: 'read_error', reason: read.reason }
	if (input.hasLocalKey) {
		// J823 行为 2: a readable record without a chain user key is a missing registration (no write, no rotation, no wait).
		if (read.status === 'ok' && !norm(read.userKeyID)) return { kind: 'failure', code: 'pgp_registration_missing' }
		if (read.status === 'ok' && norm(input.localKeyID) && norm(read.userKeyID) !== norm(input.localKeyID)) {
			return { kind: 'failure', code: 'pgp_fingerprint_mismatch' }
		}
		return { kind: 'ok' }
	}
	if (read.status === 'empty') return { kind: 'new_account' }
	// J823 行为 2: a record without a chain registration is never a restore, never a rotation and never a write.
	if (!norm(read.userKeyID)) return { kind: 'failure', code: 'pgp_registration_missing' }
	if (read.privateBlob === 'missing') return { kind: 'failure', code: 'pgp_backup_missing' }
	if (read.privateBlob === 'undecryptable') return { kind: 'failure', code: 'pgp_backup_undecryptable' }
	if (read.privateBlob === 'error') return { kind: 'read_error', reason: 'private blob read failed' }
	// J823 行为 4: a decrypted backup that is not a usable private key is invalid_private. Only an explicit false judges it:
	// the caller decrypts the blob and passes its own check (privateKeyValid); without that judgement a readable blob is ok.
	if (input.privateKeyValid === false) return { kind: 'failure', code: 'pgp_invalid_private' }
	return { kind: 'ok' }
}

/**
 * J801 P1: the page asks the worker to replace the own key (rotateOwnPgp) only for a judged unrecoverable backup, that is a
 * missing, an unopenable one, a decrypted text that is not a private key (J823 行为 4) or a chain user key that differs from the local key
 * (J823 行为 1). A failed read, a locked wallet, an unknown result or a missing registration sends no flag and waits or stops.
 */
export function pageRequestsRotate(restore: PgpClassification): boolean {
	return restore.kind === 'failure' && (restore.code === 'pgp_backup_missing' || restore.code === 'pgp_backup_undecryptable' || restore.code === 'pgp_invalid_private' || restore.code === 'pgp_fingerprint_mismatch')
}
