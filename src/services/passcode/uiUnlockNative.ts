/**
 * The native side of a UI unlock (after passcode retirement).
 *
 * After the page's own unlock succeeded:
 *   - browser (not a shell): continue (no native wallet).
 *   - shell with a page v3 cipher for this account: one `pwaWalletSync{cipher, passcode}` only
 *     (including incoming-call / callId context). Never passcodeStatus / passcodeUnlock.
 *   - shell without a cipher: continue; plaintext sync stays on existing non-passcode paths.
 *
 * `hold` is unused after passcode retirement for this path (page unlock already succeeded).
 */
import { buildNativeIdentityCheck } from './nativeIdentityCheck'
import { shellPasscodeReqIdFor } from '../reqIdSpaces'
import type { NativeVoiceV4Bridge } from '../nativeVoiceV4Bridge'

export type NativeAfterUnlock = 'continue' | 'mismatch' | 'hold'

export type UiUnlockNativeDeps = {
	/** The shell's declared capabilities (hello ack). Kept for call sites; unused after passcode retirement. */
	probe: () => Promise<{ answered: boolean; capabilities: readonly string[] }>
	/** Sends one command and returns the reply payload (the shell's ack), or null when there is no reply. */
	send: (cmd: Record<string, unknown>) => Promise<unknown>
	voice?: NativeVoiceV4Bridge
	/** M6: the page's v3 envelope of this account, exactly as stored (null when the page record holds none). Optional (tests). */
	readCipher?: () => Promise<Record<string, unknown> | null>
	/**
	 * M6: the one pwaWalletSync{eoa, cipher, passcode, seq} of this unlock. The passcode is used for this one request only (never retried,
	 * logged or stored). The outcome (synced or a pending sync with its code) is recorded by the sync's own status; it never throws. Optional (tests).
	 */
	syncCipher?: (cipher: Record<string, unknown>, eoa: string, passcode: string) => Promise<unknown>
}

/** The reqId for a remaining native helper (nativeIdentityCheck via confirmV4AnswerUnlock). */
let reqCounter = 0
const nextReqId = (): number => {
	reqCounter += 1
	return shellPasscodeReqIdFor(reqCounter)
}

/**
 * Unlocked only for the ack envelope `{type:'ack', ok:true, result:{nativeLocked:false}}`.
 * Kept for tests / historical vectors; afterUiUnlock no longer reads passcodeStatus.
 */
export function nativeUnlockedFromStatusReply(payload: unknown): boolean {
	if (!payload || typeof payload !== 'object') return false
	const p = payload as { type?: unknown; ok?: unknown; result?: unknown }
	if (p.type !== 'ack' || p.ok !== true) return false
	if (!p.result || typeof p.result !== 'object') return false
	return (p.result as { nativeLocked?: unknown }).nativeLocked === false
}

/**
 * A shell reply normalised to {ok, match, error}. Anything not shaped as an ack is ok:false (fail closed).
 */
export function normalizeNativeReply(payload: unknown): { ok?: unknown; match?: unknown; error?: unknown } {
	if (!payload || typeof payload !== 'object') return { ok: false, error: 'no_reply' }
	const p = payload as { type?: unknown; ok?: unknown; error?: unknown; result?: unknown; match?: unknown }
	if (p.type !== 'ack') return { ok: false, error: 'not_ack' }
	const body = p.result && typeof p.result === 'object' ? (p.result as { match?: unknown; error?: unknown; ok?: unknown }) : {}
	return {
		ok: p.ok === true ? (body.ok === undefined ? true : body.ok) : false,
		match: body.match !== undefined ? body.match : p.match,
		error: body.error !== undefined ? body.error : p.error,
	}
}

/** The app can already be open when the host delivers a verified incoming answer intent. */
export async function confirmV4AnswerUnlock(eoa: string, voice: NativeVoiceV4Bridge, send: UiUnlockNativeDeps['send']): Promise<boolean> {
	if (voice.answerUnlockConfirmed(eoa)) return true
	const context = voice.answerUnlockContext(eoa)
	if (!context) return false
	const built = buildNativeIdentityCheck(eoa, nextReqId())
	return built.ok && await voice.requestAnswerUnlock(context, built.command, send) === 'unlocked'
}

export async function afterUiUnlock(
	args: { shell: boolean; eoa: string | null; passcode: string; identity?: 'match' | 'mismatch' },
	deps: UiUnlockNativeDeps,
): Promise<NativeAfterUnlock> {
	// The page record's keyID, its envelope and the decrypted address disagree (walletVault unlock): the existing mismatch outcome
	// (PasscodeLockScreen calls onNativeMismatch). Nothing is synced, in the browser or in the shell.
	if (args.identity === 'mismatch') return 'mismatch'
	if (!args.shell) return 'continue'
	const syncCipher = async (eoa: string): Promise<boolean> => {
		if (!deps.readCipher || !deps.syncCipher) return false
		const cipher = await deps.readCipher().catch(() => null)
		if (!cipher || typeof cipher.eoa !== 'string' || cipher.eoa.toLowerCase() !== eoa.toLowerCase()) return false
		await deps.syncCipher(cipher, eoa, args.passcode).catch(() => undefined)
		return true
	}
	// Page-local unlock, then only pwaWalletSync when a v3 cipher exists (call context included).
	if (args.eoa && await syncCipher(args.eoa)) return 'continue'
	// No cipher: existing plaintext paths elsewhere; never send passcodeStatus / passcodeUnlock.
	return 'continue'
}
