/**
 * r94: the page side of `pwaWalletSync` and `nativeMnemonicPreread` (spec §十一, the decided contract v3.2), as narrowed by SPEC v4 (PWA 0.53.83).
 *
 * Request, plaintext (only an account with no passcode): {type:"pwaWalletSync", reqId, phrase}.
 * Request, cipher (an account with a passcode): {type:"pwaWalletSync", reqId, cipher, passcode}. The page opens the cipher with the passcode and
 * checks the phrase before anything is sent (sendPwaWalletSyncCipher); an account with a passcode never sends its plaintext.
 * The request carries no eoa and no seq. `trustedOrigin` is set by the shell, never by the page.
 * The mnemonic is sent only as `phrase`, never logged.
 *
 * Reply (the flat envelope {type:"ack", reqId, ok, result? | error?, reason?}). The answer is read from ok and error only; result.code is not read:
 *   ok:true                                              → ok
 *   ok:false error = untrusted_source | key_over_bridge_refused | bad_request | stale_seq | locked | unlock_failed | verify_failed → that code
 *   ok:false error = write_failed, reason = internal_state | storage_write          → write_failed (+reason)
 *   anything else, a malformed ok, a timeout, no channel → no_answer
 * Only no_answer and write_failed are retried (isRetryableSyncCode). The reply never blocks the entry to /home.
 */
import { sendShellWalletSyncCommand, shellRecordTransportKind } from './shellRecordTransport'
import type { ShellSyncAnswer } from './shellMnemonicSync'
import { canonicalPhrase } from './mnemonicCanonical'
import { mnemonicEoa } from './shellLegacyIdbInit'
import { publishNativePwaLog } from '@/utils/cashTreesNativePwaLog'
import { prereadReqIdFor, pwaWalletSyncReqIdFor } from './reqIdSpaces'
import { isMnemonicCipherEnvelope } from './pageMnemonicField'
import { admitSeq, currentSyncGeneration, throughPwaSyncGate } from './pwaSyncRestoreGate'
import { isShellSignedOut } from './shellSignedOutMarker'
import { openMnemonicV3 } from './passcode/mnemonicCipherV3'

const ERROR_CODES: ReadonlySet<string> = new Set(['untrusted_source', 'key_over_bridge_refused', 'bad_request', 'stale_seq', 'write_failed', 'locked'])
const WRITE_FAILED_REASONS: ReadonlySet<string> = new Set(['internal_state', 'storage_write', 'rollback_pending', 'old_copy_unverified'])
/** The only codes retried in the background (SPEC v4 §3, send side). Every other code is final. */
const RETRYABLE_CODES: ReadonlySet<string> = new Set(['no_answer', 'write_failed'])
const PHRASE_RE = /^[a-z]+( [a-z]+)*$/
const PASSCODE_RE = /^[0-9]{6}$/

/** The reply as the page reads it. `reason` is set for write_failed only. */
export type PwaSyncReply = { code: ShellSyncAnswer; reason?: 'internal_state' | 'storage_write' | 'rollback_pending' | 'old_copy_unverified' }

/** The native preread answer (spec §十一, nativeMnemonicPreread). */
export type PrereadState = 'valid' | 'absent' | 'unknown'

/** The transport can carry the sync (a window channel, or the iOS chat channel). Otherwise the sync is unavailable, not failed. */
export function pwaWalletSyncTransportAvailable(): boolean {
	const kind = shellRecordTransportKind()
	return kind === 'window' || kind === 'chat'
}

/** The one retry rule of the sync (SPEC v4 §3): true only for no_answer and write_failed. */
export function isRetryableSyncCode(code: string): boolean {
	return RETRYABLE_CODES.has(code)
}

const isPlain = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)

/**
 * The request number of a transaction: one reqId per seq, so a retry of the same transaction is the same request.
 * A separate range from the record reads. The number itself is never sent (the request carries no seq).
 */
function reqIdFor(seq: number): number {
	return pwaWalletSyncReqIdFor(seq)
}

/** A qualifying mnemonic: it passes the word list and the checksum, and derives (mnemonicEoa). No account is compared. */
function isQualifiedPhrase(canon: string): boolean {
	try {
		return mnemonicEoa(canon) !== ''
	} catch {
		return false
	}
}

/**
 * Sends one plaintext pwaWalletSync request and maps the reply. Never throws.
 * The phrase is sent in its canonical form (the SDK rule, mnemonicCanonical.ts). A phrase that does not pass the checksum or the word list is
 * bad_request and nothing is sent. The request carries no account field and nothing is compared with one (SPEC v4 §1.1).
 */
export async function sendPwaWalletSync(command: string, seq: number, phrase: string): Promise<PwaSyncReply> {
	// H27: after a sign-out the page's copy is not sent until the marker is cleared (shellSignedOutMarker.ts). Nothing is sent.
	if (isShellSignedOut()) return { code: 'locked' }
	const canon = canonicalPhrase(phrase)
	if (!Number.isInteger(seq) || seq <= 0 || !PHRASE_RE.test(canon)) return { code: 'bad_request' }
	if (!isQualifiedPhrase(canon)) {
		publishNativePwaLog('warn', '[pwaWalletSync] phrase is not a qualifying mnemonic: not sent')
		return { code: 'bad_request' }
	}
	// S2: an older seq than one already sent in this session is refused locally (stale_seq, nothing sent)
	if (!admitSeq(seq)) return { code: 'stale_seq' }
	const generation = currentSyncGeneration()
	const cmd = { type: command, reqId: reqIdFor(seq), phrase: canon }
	let answer
	try {
		answer = await throughPwaSyncGate(() => sendShellWalletSyncCommand(cmd))
	} catch {
		return { code: 'no_answer' }
	}
	// S2: a reply of an older generation (a sign-out or sign-in since the send) is discarded
	if (generation !== currentSyncGeneration()) return { code: 'stale_seq' }
	if (answer.kind === 'origin_refused') return { code: 'untrusted_source' }
	if (answer.kind !== 'payload') return { code: 'no_answer' }
	return mapSyncReply(answer.payload)
}

/**
 * The v3 mnemonic envelope as f3 stores it in the record's `mnemonicPhrase` field (walletVault: sealMnemonicV3WithKey, decision).
 * A structural check only: nothing is decrypted, nothing is logged.
 */
export { isMnemonicCipherEnvelope } from './pageMnemonicField'

type SendCheck = { code: 'ok' } | { code: 'unlock_failed' | 'verify_failed' | 'bad_request' | 'no_answer' }

/**
 * Opens the cipher with the passcode before anything is sent (SPEC v4 §3, send side). ok only when the cipher opens and the phrase it opens to
 * is a qualifying mnemonic. The phrase is held in memory for this check only and is never logged.
 */
async function checkCipherForSend(cipher: unknown, passcode: string): Promise<SendCheck> {
	let opened
	try {
		opened = await openMnemonicV3(cipher, passcode)
	} catch {
		return { code: 'no_answer' }
	}
	if (opened.code === 'ok') return isQualifiedPhrase(canonicalPhrase(opened.phrase)) ? { code: 'ok' } : { code: 'verify_failed' }
	if (opened.code === 'unlock_failed' || opened.code === 'verify_failed') return { code: opened.code }
	return { code: 'bad_request' }
}

/**
 * pwaWalletSync with the cipher (SPEC v4 §1.1, §3 send side). The request is {type, reqId, cipher, passcode}, the cipher exactly as stored.
 * Nothing is sent unless the passcode is given, the cipher opens with it, and the phrase it opens to is qualifying: a missing or malformed
 * passcode is bad_request, a wrong passcode unlock_failed, a non-qualifying phrase verify_failed, each with nothing sent.
 * The shell sets trustedOrigin. Completion is the shell's ok (mapCipherSyncReply).
 */
export async function sendPwaWalletSyncCipher(command: string, seq: number, cipher: unknown, passcode?: string): Promise<PwaSyncReply> {
	if (isShellSignedOut()) return { code: 'locked' }
	if (!Number.isInteger(seq) || seq <= 0 || !isMnemonicCipherEnvelope(cipher)) return { code: 'bad_request' }
	if (typeof passcode !== 'string' || !PASSCODE_RE.test(passcode)) return { code: 'bad_request' }
	const check = await checkCipherForSend(cipher, passcode)
	if (check.code !== 'ok') return { code: check.code }
	// S2: an older seq than one already sent in this session is refused locally (stale_seq, nothing sent)
	if (!admitSeq(seq)) return { code: 'stale_seq' }
	const generation = currentSyncGeneration()
	const cmd: Record<string, unknown> = { type: command, reqId: reqIdFor(seq), cipher, passcode }
	let answer
	try {
		answer = await throughPwaSyncGate(() => sendShellWalletSyncCommand(cmd as never))
	} catch {
		return { code: 'no_answer' }
	}
	// S2: a reply of an older generation (a sign-out or sign-in since the send) is discarded
	if (generation !== currentSyncGeneration()) return { code: 'stale_seq' }
	if (answer.kind === 'origin_refused') return { code: 'untrusted_source' }
	if (answer.kind !== 'payload') return { code: 'no_answer' }
	return mapCipherSyncReply(answer.payload, true)
}

/**
 * The cipher reply: ok completes the sync; the closed codes unlock_failed and verify_failed are answers in ok:false; everything else maps as
 * mapSyncReply does. result.code is not read (SPEC v4 §1.2).
 */
export function mapCipherSyncReply(payload: Record<string, unknown>, _withPasscode: boolean): PwaSyncReply {
	if (payload.ok === true) return { code: 'ok' }
	if (payload.ok !== false) return { code: 'no_answer' }
	const error = typeof payload.error === 'string' ? payload.error : ''
	if (error === 'unlock_failed' || error === 'verify_failed') return { code: error }
	return mapSyncReply(payload)
}

/** The reply mapping, exported for the fixtures. ok completes; result.code is not read (SPEC v4 §1.2). */
export function mapSyncReply(payload: Record<string, unknown>): PwaSyncReply {
	if (payload.ok === true) return { code: 'ok' }
	if (payload.ok !== false) return { code: 'no_answer' }
	const error = typeof payload.error === 'string' ? payload.error : ''
	if (!ERROR_CODES.has(error)) return { code: 'no_answer' }
	if (error === 'write_failed') {
		const reason = typeof payload.reason === 'string' && WRITE_FAILED_REASONS.has(payload.reason) ? payload.reason : 'internal_state'
		return { code: 'write_failed', reason: reason as 'internal_state' | 'storage_write' | 'rollback_pending' | 'old_copy_unverified' }
	}
	return { code: error as ShellSyncAnswer }
}

/** nativeMnemonicPreread: valid | absent | unknown. Anything that is not one of them is unknown (never a value). */
export async function sendNativeMnemonicPreread(seq: number): Promise<PrereadState> {
	if (!Number.isInteger(seq) || seq <= 0) return 'unknown'
	let answer
	try {
		answer = await sendShellWalletSyncCommand({ type: 'nativeMnemonicPreread', reqId: prereadReqIdFor(seq), seq })
	} catch {
		return 'unknown'
	}
	if (answer.kind !== 'payload' || answer.payload.ok !== true) return 'unknown'
	// result.code only ( closed set; 2026-11-22 item 3): ok + mnemonic is the plaintext current (valid);
	// confirmed_missing is the only absence. A ciphertext answer is not a plaintext valid here: it is unknown in this helper.
	const result = answer.payload.result
	if (!isPlain(result)) return 'unknown'
	if (result.code === 'confirmed_missing') return 'absent'
	if (result.code === 'ok' && typeof result.mnemonic === 'string') return 'valid'
	return 'unknown'
}
