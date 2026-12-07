/**
 * Page-to-shell mnemonic sync (the rule, 1502: after the home is entered, a trusted native shell receives the current valid
 * mnemonic over the local bridge for durable sync). The home never waits for the reply. A failed send is retried; a reply that arrives
 * after a newer transaction started is discarded (transaction sequence numbers). The mnemonic is never logged.
 *
 * The bridge command is `pwaWalletSync` (spec r2.5.x item 46(4)); its number comes from the shared, persistent sequence (shellTxSeq).
 * No bridge is set in a browser, so a browser build never calls one.
 * D142 B2 (D-03): neither sync takes an account. A phrase is sent when it qualifies; a cipher is sent as stored.
 */

import { nextShellTxSeq } from './shellTxSeq'
import { mnemonicEoa } from './shellLegacyIdbInit'
import { setShellSyncState } from './shellSyncStatus'
import { isRetryableSyncCode, pwaWalletSyncTransportAvailable, sendPwaWalletSync, sendPwaWalletSyncCipher, type PwaSyncReply } from './pwaWalletSyncTransport'
import { readWalletEoaAddress } from './walletEoaAddress'
import { NO_KEY_ERROR } from './nativeKeyState'
import { publishNativePwaLog } from '@/utils/cashTreesNativePwaLog'

/** The bridge command of the post-home sync (spec r2.5.1, item 46(4)). Replies: ok, stale_seq, write_failed, untrusted_source. */
export const SHELL_MNEMONIC_SYNC_COMMAND = 'pwaWalletSync'

/**
 * r94: the closed reply set of pwaWalletSync (spec r2.5.x item 46(4)), plus `no_answer` for a send that threw or timed out.
 * Only `ok` confirms the write (the native side read its own write back).
 */
/** `locked` (HC-LOCK, v10 §3.2 pwaWalletSync): the native lock. Not retried automatically; not counted as synced. */
export type ShellSyncAnswer = 'ok' | 'stale_seq' | 'write_failed' | 'untrusted_source' | 'key_over_bridge_refused' | 'bad_request' | 'no_answer' | 'locked' | 'unlock_failed' | 'verify_failed'

export type SyncOutcome =
	| { kind: 'synced'; tx: number }
	| { kind: 'superseded'; tx: number }
	| { kind: 'unavailable'; tx: number }
	/** The sync did not finish. `retryable`: a transient code (write_failed, no_answer) that a later retry may fix. */
	| { kind: 'failed'; tx: number; code: ShellSyncCode; retryable: boolean; reason?: string }

export type ShellSyncCode = Exclude<ShellSyncAnswer, 'ok'>

export type ShellMnemonicSyncDeps = {
	/** Sends one transaction over the bridge and returns the reply code. A throw counts as `no_answer`. D142 B2 (D-03): no account is sent. */
	send: (command: string, txId: number, mnemonic: string) => Promise<ShellSyncAnswer | { code: ShellSyncAnswer; reason?: string }>
	/** Re-reads the native state (nativeMnemonicPreread) after a failed write, before another try (spec §十一, §57(2)). Optional. */
	reread?: (seq: number) => Promise<'valid' | 'absent' | 'unknown'>
	/** Retry delays after each failed send. The number of retries is the length of this list. */
	retryDelaysMs: readonly number[]
	wait: (ms: number) => Promise<void>
	/** Log lines never carry the mnemonic or the EOA. */
	log: (message: string) => void
	/** False when no trusted bridge exists (a browser build): no call is made. */
	bridgeAvailable: () => boolean
	/** The transaction number of a sync: shared and persistent in the app (shellTxSeq); a local counter when not given (tests). */
	nextSeq?: () => number
	/** The cipher request (spec 30.1 / §29 section 6): one transaction; the default is sendPwaWalletSyncCipher. Optional (tests). */
	sendCipher?: (txId: number, cipher: Record<string, unknown>, passcode?: string) => Promise<PwaSyncReply>
}

export type ShellMnemonicSync = {
	/** D142 B2 (D-03): the phrase alone; it is sent only when it qualifies (a BIP-39 phrase that derives an address). */
	sync: (mnemonic: string) => Promise<SyncOutcome>
	/** The cipher sync (spec 30.1 and 2.3): synced only on the shell's read-back confirmation (stored, readback match). The cipher is sent exactly as stored. */
	syncCipher: (cipher: Record<string, unknown>, passcode?: string) => Promise<SyncOutcome>
}

/**
 * r92 step 6 (P2, draft 24.2): the page sends its mnemonic to the shell only when the page's own evidence is valid and the phrase qualifies (BIP-39,
 * it derives an address). Unknown, a confirmed empty store, or a phrase that does not derive gives nothing.
 * D142 B2 (D-03, D-04): the result carries the phrase and whether the account has a passcode, as the read reported it. It carries no account
 * field: an account is derived from the phrase where one is needed. An evidence without a known passcode state counts as a passcode account.
 */
export function pageSyncPayload(evidence: { kind: string; phrase?: string; passcodeOn?: boolean }): { phrase: string; passcodeOn: boolean } | null {
	if (evidence.kind !== 'valid') return null
	const phrase = typeof evidence.phrase === 'string' ? evidence.phrase.trim() : ''
	if (!phrase || !mnemonicEoa(phrase)) return null
	return { phrase, passcodeOn: evidence.passcodeOn !== false }
}

export function createShellMnemonicSync(deps: ShellMnemonicSyncDeps): ShellMnemonicSync {
	let latest = 0
	// r94 (PHRASE_ONLY, E5.1): a failed write is not retried by itself; the next attempt (a user retry) re-reads first
	let writeFailedPending = false
	let localCount = 0
	const nextSeq = deps.nextSeq ?? (() => ++localCount)
	return {
		async sync(mnemonic: string): Promise<SyncOutcome> {
			// one number for the whole sync: a retry is sent with the same number (the shell accepts it again)
			const tx = nextSeq()
			latest = tx
			// r92 step 6 (P2): a phrase that does not qualify is never sent (no empty or invalid write reaches the store). D142 B2 (D-03).
			if (!mnemonic.trim() || !mnemonicEoa(mnemonic.trim())) return { kind: 'unavailable', tx }
			if (!deps.bridgeAvailable()) return { kind: 'unavailable', tx }
			// a user retry after a failed write: the native state is read again first; unknown holds, nothing is sent
			if (writeFailedPending && deps.reread) {
				const state = await deps.reread(tx)
				if (state === 'unknown') {
					deps.log(`[shellMnemonicSync] transaction ${tx}: the native state is unknown after the failed write; held, nothing sent`)
					setShellSyncState({ kind: 'failed', code: 'write_failed', retryable: true, reason: 'internal_state' })
					return { kind: 'failed', tx, code: 'write_failed', retryable: true, reason: 'internal_state' }
				}
			}
			setShellSyncState({ kind: 'syncing' })
			let code: ShellSyncCode = 'no_answer'
			let retryable = true
			let reason: string | undefined
			for (let attempt = 0; attempt <= deps.retryDelaysMs.length; attempt++) {
				if (attempt > 0) {
					await deps.wait(deps.retryDelaysMs[attempt - 1])
					if (tx !== latest) return { kind: 'superseded', tx }
				}
				let answer: ShellSyncAnswer
				reason = undefined
				try {
					const reply = await deps.send(SHELL_MNEMONIC_SYNC_COMMAND, tx, mnemonic)
					answer = typeof reply === 'string' ? reply : reply.code
					reason = typeof reply === 'string' ? undefined : reply.reason
				} catch {
					answer = 'no_answer'
				}
				// a reply that arrives after a newer transaction started is discarded: it cannot overwrite the newer sync
				if (tx !== latest) return { kind: 'superseded', tx }
				if (answer === 'ok') {
					writeFailedPending = false
					setShellSyncState({ kind: 'synced' })
					return { kind: 'synced', tx }
				}
				code = answer
				// the one retry rule (SPEC v4 §3, send side): only no_answer and write_failed are retried; every other code is final.
				// The request carries no seq any more, so stale_seq is not a retry answer (a newer transaction still supersedes this one above).
				retryable = isRetryableSyncCode(answer)
				if (!retryable) break
				// a failed write is not retried by itself (E5.1: the native side answers write_failed/internal_state for a phrase-only state): the
				// failure is shown with a manual retry, which re-reads first
				if (answer === 'write_failed') {
					writeFailedPending = true
					break
				}
				deps.log(`[shellMnemonicSync] transaction ${tx} attempt ${attempt + 1} not confirmed (${code}); retry`)
			}
			// the failure is shown on the home; the local data and the home are not changed by it
			deps.log(`[shellMnemonicSync] transaction ${tx} not confirmed (${code}); the home is unchanged`)
			setShellSyncState({ kind: 'failed', code, retryable, reason })
			return { kind: 'failed', tx, code, retryable, reason }
		},
		async syncCipher(cipher: Record<string, unknown>, passcode?: string): Promise<SyncOutcome> {
			const tx = nextSeq()
			latest = tx
			// D142 B2 (D-03): an envelope is sent as stored; it carries no account to check (a V4 envelope has none)
			if (!cipher || typeof cipher !== 'object') return { kind: 'unavailable', tx }
			if (!deps.bridgeAvailable()) return { kind: 'unavailable', tx }
			const send = deps.sendCipher ?? ((t: number, c: Record<string, unknown>, p?: string) => sendPwaWalletSyncCipher(SHELL_MNEMONIC_SYNC_COMMAND, t, c, p))
			// a request that carries the passcode is sent once: the passcode is used for this one request only and is never retried or logged
			const delays = passcode === undefined ? deps.retryDelaysMs : []
			setShellSyncState({ kind: 'syncing' })
			let code: ShellSyncCode = 'no_answer'
			let retryable = true
			for (let attempt = 0; attempt <= delays.length; attempt++) {
				if (attempt > 0) {
					await deps.wait(delays[attempt - 1])
					if (tx !== latest) return { kind: 'superseded', tx }
				}
				let reply: PwaSyncReply
				try {
					reply = await send(tx, cipher, passcode)
				} catch {
					reply = { code: 'no_answer' }
				}
				if (tx !== latest) return { kind: 'superseded', tx }
				// completed only on the shell's read-back confirmation (spec 30.1: stored and readback match), mapped by mapCipherSyncReply
				if (reply.code === 'ok') {
					writeFailedPending = false
					setShellSyncState({ kind: 'synced' })
					return { kind: 'synced', tx }
				}
				code = reply.code as ShellSyncCode
				// no_answer is retried on the schedule; write_failed is not retried by itself (30.4); the passcode-branch codes are not retried
				retryable = isRetryableSyncCode(code)
				if (code !== 'no_answer') break
				deps.log(`[shellMnemonicSync] cipher transaction ${tx} attempt ${attempt + 1} not confirmed (${code}); retry`)
			}
			deps.log(`[shellMnemonicSync] cipher transaction ${tx} not confirmed (${code}); the page record is unchanged`)
			setShellSyncState({ kind: 'failed', code, retryable })
			return { kind: 'failed', tx, code, retryable }
		},
	}
}

let bridgeSender: ShellMnemonicSyncDeps['send'] | null = null

/** Installed by the trusted shell bridge only. Never set in a browser. */
export function setShellMnemonicSyncBridge(send: ShellMnemonicSyncDeps['send'] | null): void {
	bridgeSender = send
}

const RETRY_DELAYS_MS = [2_000, 10_000, 30_000] as const

/**
 * The native state after a failed write (review a, 2026-11-17). It is read with walletEoaAddress, which carries no secret. It never uses
 * nativeMnemonicPreread: the page may hold a valid phrase here, and that command is only for a page that has no valid mnemonic (E6, with the
 * trusted top-frame gate). An address answer is 'valid' (the native side has an account); no_key is 'absent'; anything else is 'unknown'
 * (held, nothing sent).
 */
export async function rereadNativeAccountState(): Promise<'valid' | 'absent' | 'unknown'> {
	const answer = await readWalletEoaAddress().catch(() => null)
	if (!answer) return 'unknown'
	if (answer.kind === 'address') return 'valid'
	if (answer.kind === 'refused' && answer.code === NO_KEY_ERROR) return 'absent'
	return 'unknown'
}

/** The app-wide sync. It is started after the home is entered and never awaited by the route. */
export const shellMnemonicSync: ShellMnemonicSync = createShellMnemonicSync({
	// r94: the production request goes over the shell transport (window or iOS chat); a test or a shell may install another sender.
	send: (command, txId, mnemonic) => {
		// one counting line per legacy delivery (source tag and seq only; no phrase, no address)
		publishNativePwaLog('info', `[syncSender] src=shellMnemonicSync.send seq=${txId}`)
		return bridgeSender ? bridgeSender(command, txId, mnemonic) : sendPwaWalletSync(command, txId, mnemonic)
	},
	reread: () => rereadNativeAccountState(),
	retryDelaysMs: RETRY_DELAYS_MS,
	wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
	log: (message) => {
		// no mnemonic or EOA is ever passed here
		console.warn(message)
	},
	bridgeAvailable: () => bridgeSender !== null || pwaWalletSyncTransportAvailable(),
	nextSeq: nextShellTxSeq,
})
