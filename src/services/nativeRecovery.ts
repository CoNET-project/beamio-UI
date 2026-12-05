/**
 * Recovery in a native shell. The recovery code, the PIN or password, the mnemonic and the derived keys
 * stay in the native layer. The page only opens the native recovery page (`nativeRecoveryOpen`: type and reqId, no data) and
 * receives short result codes (`nativeRecoveryResult`). Only `ok` carries the public address; only `backoff` carries a cooldown.
 *
 * Listening: a non-ok result keeps the page open, so the listener stays. `ok` ends the listening. A page that
 * stays open for 10 minutes without any result is treated as `cancelled` once it is visible again (the system may have reclaimed it).
 */
import { ethers } from 'ethers'
import { eventPayloadOf, NATIVE_EVENT_NAMES, withoutGlobalNoKeyLock } from './nativeKeyState'
import { beginPrereadRound } from './prereadRound'
import { nextReqId, probeNativeCapabilities, requestNativeAck } from './nativeChatRouteRegister'
import { PASSCODE_CAPABILITY } from './passcode/passcodeCommands'
import { sendShellWalletSyncCommand, shellRecordTransportKind } from './shellRecordTransport'
import { hasBeamioShell, requestBeamioShell, type BeamioShellAck } from '@/utils/beamioShellChannel'
import { getCashTreesNativeNfcHost } from '@/utils/cashTreesNativeNfc'
import { parsePasscodeStatus, type NativeWalletState as NativeWalletStateReport } from './accountJudgement'
import { parseWalletStatusResult } from './accountPresence'
import { isMnemonicPhrase } from './walletCredential'
import { isBip39StructureRejection } from '@/utils/consumerWalletGate'
import { nextShellTxSeq } from './shellTxSeq'
import { diagnosticCode } from './diagnosticCodes'
import { publishNativePwaLog } from '@/utils/cashTreesNativePwaLog'

export const NATIVE_RECOVERY_OPEN_COMMAND = 'nativeRecoveryOpen'
export const NATIVE_RECOVERY_RESULT_EVENT = 'nativeRecoveryResult'
const OPEN_TIMEOUT_MS = 10_000
/** ②: the pre-read request stays open for the 30 s reply window; a late reply matched by reqId is taken while undecided. */
const PREREAD_REPLY_WINDOW_MS = 45_000
/**no result in this time, and visible again, means a local `cancelled`. */
export const NATIVE_RECOVERY_LOCAL_CANCEL_MS = 10 * 60 * 1000

export const NATIVE_RECOVERY_RESULT_CODES = [
	'ok',
	'cancelled',
	'invalid_format',
	'bad_pin',
	'backoff',
	'not_found',
	'network_error',
	'already_exists',
	'record_invalid',
	'write_failed',
	'readback_failed',
	'legacy_record',
	// (Android import/restore): unregister_refused, clear_failed, busy, main_thread. Any other code is `unknown`(generic retry copy).
	'unregister_refused',
	'clear_failed',
	'busy',
	'main_thread',
	'not_ready',
	'invalid_key',
	'invalid_mnemonic',
	'address_mismatch',
	'unknown',
] as const

export type NativeRecoveryResultCode = (typeof NATIVE_RECOVERY_RESULT_CODES)[number]

/**
 * the copy key the PWA shows for a native result code. `null`: the native page shows its own copy (existing codes).
 * `unknown` and the import-incomplete codes share the generic "import did not complete, try again" copy.
 */
export const nativeRecoveryCopyKey = (code: string): string | null => {
	// 0.53.49: the recovery page is the PWA page, so every result code has PWA copy (ok and cancelled show none).
	if (code === 'bad_pin') return 'recovery.native.bad_pin'
	if (code === 'backoff') return 'recovery.native.backoff'
	if (code === 'not_found') return 'recovery.native.not_found'
	if (code === 'network_error') return 'network_error'
	if (code === 'already_exists') return 'recovery.native.already_exists'
	if (code === 'record_invalid') return 'recovery.native.record_invalid'
	if (code === 'write_failed' || code === 'readback_failed') return 'recovery.native.write_failed'
	if (code === 'invalid_format') return 'invalid_recovery_code_format'
	if (code === 'legacy_record') return 'recovery.native.legacy_record'
	// the wallet is not ready yet (the native store or the wallet state is not ready). Placeholder copy until the formal copy flow.
	if (code === 'not_ready') return 'recovery.native.not_ready'
	if (code === 'unregister_refused') return 'import.unregister_refused'
	if (code === 'busy') return 'recovery.native.busy'
	if (code === 'clear_failed' || code === 'main_thread' || code === 'unknown') return 'recovery.native.import_incomplete'
	return null
}

export type NativeRecoveryResult = {
	code: NativeRecoveryResultCode
	/** Public address (lower case), only with `ok`. */
	eoa?: string
	/** Seconds to wait, only with `backoff`. */
	cooldownSec?: number
}

/**
 * Locale key for a failed open. `not_supported` and `not_available` have their own lines; any other
 * reason (bad_request, key_over_bridge_refused, a timeout) uses the generic restore failure. A failed open is never a success.
 */
export function recoveryOpenErrorKey(reason: string): string {
	if (reason === 'capability_missing') return 'recovery.native.capability_missing'
	if (reason === 'busy') return 'recovery.native.busy'
	if (reason === 'untrusted_origin' || reason === 'origin_refused') return 'recovery.native.untrusted_origin'
	if (reason === 'not_supported') return 'recovery.native.not_supported'
	if (reason === 'not_available') return 'recovery.native.not_available'
	return 'something_went_wrong_while_restoring_your_wallet'
}

type Subscriber = (result: NativeRecoveryResult) => void

const subscribers: Subscriber[] = []
let listening = false

/** The open page's watch: set when the shell acknowledges the open with ok, cleared when the page is done. */
type Watch = {
	timer: ReturnType<typeof setTimeout> | undefined
	resultSeen: boolean
	expired: boolean
	onVisible: () => void
}
let watch: Watch | null = null

const isVisible = (): boolean => typeof document === 'undefined' || document.visibilityState === 'visible'

function endWatch(): void {
	if (!watch) return
	if (watch.timer !== undefined) clearTimeout(watch.timer)
	if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', watch.onVisible)
	watch = null
}

function beginWatch(): void {
	endWatch()
	const w: Watch = {
		timer: undefined,
		resultSeen: false,
		expired: false,
		onVisible: () => {
			// Visible again after the window has passed with no result: the page is gone, so the outcome is cancelled.
			if (watch !== w || !w.expired || w.resultSeen || !isVisible()) return
			emit({ code: 'cancelled' })
		},
	}
	w.timer = setTimeout(() => {
		w.timer = undefined
		if (watch !== w || w.resultSeen) return
		w.expired = true
		w.onVisible()
	}, NATIVE_RECOVERY_LOCAL_CANCEL_MS)
	if (typeof document !== 'undefined') document.addEventListener('visibilitychange', w.onVisible)
	watch = w
}

/** Delivers one result. `ok` removes each listener (the page is done); `ok` and `cancelled` end the watch. */
function emit(result: NativeRecoveryResult): void {
	for (const sub of subscribers.slice()) {
		sub(result)
		if (result.code === 'ok') {
			const at = subscribers.indexOf(sub)
			if (at >= 0) subscribers.splice(at, 1)
		}
	}
	if (result.code === 'ok' || result.code === 'cancelled') endWatch()
}

/**
 * the shell may deliver `nativeRecoveryResult` BEFORE the ack of the open request reaches the page (a fast SDK callback). Either order is accepted: a result whose reqId is the request still
 * waiting for its ack is HELD (not delivered, not dropped); the ack `ok` releases it through the same filter, any other end of the wait (refusal, timeout, no answer) discards it. A result is therefore delivered only for an open the
 * shell acknowledged with ok, as before. Held results are capped (the shell sends one per outcome).
 */
let pendingRecoveryReqId: number | null = null
const EARLY_RECOVERY_RESULTS_MAX = 4
let earlyRecoveryResults: Array<Record<string, unknown>> = []

function onWindowEvent(ev: Event): void {
	const p = eventPayloadOf(ev)
	if (!p || p.type !== NATIVE_RECOVERY_RESULT_EVENT) return
	if (typeof p.reqId === 'number' && pendingRecoveryReqId !== null && p.reqId === pendingRecoveryReqId && p.reqId !== openedRecoveryReqId) {
		if (earlyRecoveryResults.length < EARLY_RECOVERY_RESULTS_MAX) earlyRecoveryResults.push(p as Record<string, unknown>)
		return
	}
	handleRecoveryResult(p as Record<string, unknown>)
}

function handleRecoveryResult(p: Record<string, unknown>): void {
	const code = p.code
	if (typeof code !== 'string') return
	// B7: a result with a reqId that is not the open request's is discarded (fail closed).
	// A result with no reqId is delivered with a warning during the QA candidate period only; the freeze drops it too.
	if (typeof p.reqId === 'number') {
		if (openedRecoveryReqId === null || p.reqId !== openedRecoveryReqId) {
			publishNativePwaLog('warn', '[nativeRecovery] nativeRecoveryResult reqId does not match the open request: discarded (B7)')
			return
		}
	} else {
		publishNativePwaLog('warn', '[nativeRecovery] nativeRecoveryResult has no reqId: delivered in the QA candidate period only (B7)')
	}
	// an unrecognised code is passed on as `unknown`(generic retry copy), not dropped.
	const known = (NATIVE_RECOVERY_RESULT_CODES as readonly string[]).includes(code)
	if (watch) watch.resultSeen = true
	const result: NativeRecoveryResult = { code: (known ? code : 'unknown') as NativeRecoveryResultCode }
	if (result.code === 'ok' && typeof p.eoa === 'string') result.eoa = p.eoa
	if (result.code === 'backoff' && typeof p.cooldownSec === 'number') result.cooldownSec = p.cooldownSec
	emit(result)
}

function startListening(): void {
	if (listening || typeof window === 'undefined') return
	for (const name of NATIVE_EVENT_NAMES) window.addEventListener(name, onWindowEvent)
	listening = true
}

function stopListeningIfIdle(): void {
	if (!listening || subscribers.length > 0 || typeof window === 'undefined') return
	for (const name of NATIVE_EVENT_NAMES) window.removeEventListener(name, onWindowEvent)
	listening = false
}

/**
 * Asks the shell to open its recovery page. Resolves ok when the shell acknowledges (the page is open); the outcome comes as
 * `nativeRecoveryResult`. Nothing is a success until that event arrives.
 */
/**
 * The reqId of the open request the host answered `ok` to. Results with another
 * reqId are discarded; a result without a reqId is delivered only during the QA candidate period.
 */
let openedRecoveryReqId: number | null = null

export async function nativeRecoveryOpen(): Promise<{ ok: true } | { ok: false; reason: string }> {
	const probe = await probeNativeCapabilities()
	if (!probe.answered) return { ok: false, reason: 'native_unavailable' }
	const reqId = nextReqId()
	pendingRecoveryReqId = reqId
	earlyRecoveryResults = []
	// the window listener must be up while the ack is awaited: a result that comes first is held (see pendingRecoveryReqId)
	startListening()
	let answer: Awaited<ReturnType<typeof requestNativeAck>>
	try {
		answer = await requestNativeAck({ type: NATIVE_RECOVERY_OPEN_COMMAND }, OPEN_TIMEOUT_MS, reqId)
	} finally {
		if (pendingRecoveryReqId === reqId) pendingRecoveryReqId = null
	}
	const held = earlyRecoveryResults
	earlyRecoveryResults = []
	if (answer.kind !== 'payload') { stopListeningIfIdle(); return { ok: false, reason: answer.kind } }
	const p = answer.payload as { type?: unknown; ok?: unknown; error?: unknown }
	if (p.type === 'ack' && p.ok === true) {
		openedRecoveryReqId = reqId
		beginWatch()
		// results that arrived before the ack are delivered now, in arrival order, through the same filter
		for (const r of held) handleRecoveryResult(r)
		return { ok: true }
	}
	stopListeningIfIdle()
	return { ok: false, reason: typeof p.error === 'string' && p.error ? p.error : 'bad_ack' }
}

/**
 * 0.53.49 (plan A, P1): the recovery page is the PWA page in the shell too. The recovery code, or the account name and password, go to
 * the native recovery engine through two shell actions (`nativeRecoverySubmit`, `nativeRecoveryCancel`). The page does not decrypt, does not
 * hold a mnemonic and does not write the native key store; the outcome is still the `nativeRecoveryResult` event. Nothing here logs an input.
 * The actions are sent only from a trusted origin in the top frame, and only when the shell declared `recovery.page-input.v1`.
 */
export const PAGE_INPUT_RECOVERY_CAPABILITY = 'recovery.page-input.v1'
const SUBMIT_TIMEOUT_MS = 20_000

/** Exact origins (no prefix or substring match): the iOS shell package, the Android shell assets, the public PWA. */
const TRUSTED_SHELL_ORIGINS: readonly string[] = ['cashtrees-local://localhost', 'https://appassets.androidplatform.net']
const TRUSTED_WEB_ORIGIN = 'https://beamio.ca'

/** Test seam: the location and top-frame facts the predicate reads (null: the real window). */
let recoveryOriginOverride: { href: string; topFrame: boolean } | null = null
export function setRecoveryOriginForTest(v: { href: string; topFrame: boolean } | null): void {
	recoveryOriginOverride = v
}

function topFrame(): boolean {
	if (recoveryOriginOverride) return recoveryOriginOverride.topFrame
	try {
		return typeof window !== 'undefined' && window.top === window.self
	} catch {
		return false
	}
}

/** The page is the top frame (an embedding frame is refused everywhere, the browser too). */
export function isTopFrameForRecovery(): boolean {
	return topFrame()
}

/**
 * The recovery page may take a credential only in the top frame of a trusted origin. Exact origin equality; the public PWA must be under /app/.
 * A development build also accepts localhost. This is page-side depth only: the shell channel is the real gate.
 */
export function isTrustedRecoveryOrigin(): boolean {
	if (!topFrame()) return false
	let href = ''
	if (recoveryOriginOverride) href = recoveryOriginOverride.href
	else if (typeof window !== 'undefined' && window.location) href = window.location.href
	let url: URL
	try {
		url = new URL(href)
	} catch {
		return false
	}
	// Only these schemes can carry a trusted origin: blob:, data:, file:, javascript: and other schemes are refused whatever origin they inherit.
	// The origin is built from scheme and host (the host keeps a port; a user-info part such as beamio.ca@evil.com never counts).
	if (url.protocol !== 'https:' && url.protocol !== 'cashtrees-local:' && !(process.env.NODE_ENV === 'development' && url.protocol === 'http:')) return false
	const origin = `${url.protocol}//${url.host}`
	if (TRUSTED_SHELL_ORIGINS.includes(origin)) return true
	if (origin === TRUSTED_WEB_ORIGIN) return url.pathname === '/app' || url.pathname.startsWith('/app/')
	if (process.env.NODE_ENV === 'development') return origin === 'http://localhost:3000' || origin === 'http://127.0.0.1:3000'
	return false
}

/** iOS: the capability table the shell injects (`window.__CT_IOS_CAPS__`; the SDK hello table cannot carry it). Object, array or Set. */
function iosCapabilityDeclared(cap: string = PAGE_INPUT_RECOVERY_CAPABILITY): boolean {
	if (typeof window === 'undefined') return false
	const caps = (window as unknown as { __CT_IOS_CAPS__?: unknown }).__CT_IOS_CAPS__
	if (caps instanceof Set) return caps.has(cap)
	if (Array.isArray(caps)) return caps.includes(cap)
	if (caps !== null && typeof caps === 'object') return (caps as Record<string, unknown>)[cap] === true
	return false
}

export const isIosShell = (): boolean => getCashTreesNativeNfcHost() === 'ios'

/**
 * The shell declared that the page may enter the recovery credential (`recovery.page-input.v1`). iOS: the injected capability table.
 * Android: the shell action `shellCapabilities` on window.BeamioShell (an old shell answers unknown_command, which is capability_missing; so is
 * a missing channel). The platform difference stays in this file.
 */
export async function hasPageInputRecovery(): Promise<boolean> {
	return shellCapabilityDeclared(PAGE_INPUT_RECOVERY_CAPABILITY)
}

/** One capability of the shell: iOS reads the injected table, Android asks shellCapabilities on window.BeamioShell. Never throws. */
export async function shellCapabilityDeclared(cap: string): Promise<boolean> {
	if (isIosShell()) return iosCapabilityDeclared(cap)
	if (!hasBeamioShell()) return false
	const ack = await requestBeamioShell('shellCapabilities', {}, SUBMIT_TIMEOUT_MS)
	if (!ack.ok) return false
	const caps = (ack.result as { capabilities?: unknown } | undefined)?.capabilities
	return Array.isArray(caps) && caps.includes(cap)
}

export type NativeRecoverySubmitInput = { path: 'code'; code: string } | { path: 'account'; name: string; password: string }
export type NativeRecoverySubmitOutcome = { ok: true } | { ok: false; reason: string }

const SUBMIT_REFUSALS = new Set(['origin_refused', 'not_available', 'bad_args', 'not_supported', 'busy'])

/** Only one submit is in flight at a time (the shell answers busy to a second one; the page does not send it). */
let submitInFlight = false

export type ShellActionOutcome = { ok: true; result?: unknown } | { ok: false; reason: string }

/** iOS: `window.CashTreesIOS.<action>(args)`; the answer is a `cashtreesios` event {action, ok, result?, error?}. The args are never logged. */
export function iosShellAction(action: string, args: Record<string, unknown> | null, timeoutMs: number = SUBMIT_TIMEOUT_MS): Promise<ShellActionOutcome> {
	return new Promise((resolve) => {
		const host = (window as unknown as { CashTreesIOS?: Record<string, unknown> }).CashTreesIOS
		const fn = host?.[action]
		if (typeof fn !== 'function') {
			resolve({ ok: false, reason: 'capability_missing' })
			return
		}
		let timer: ReturnType<typeof setTimeout> | undefined
		const onEvent = (ev: Event) => {
			const d = (ev as CustomEvent<{ action?: unknown; ok?: unknown; result?: unknown; error?: unknown } | null>).detail
			if (!d || typeof d !== 'object' || d.action !== action) return
			done(d.ok === true ? { ok: true, ...(d.result !== undefined ? { result: d.result } : {}) } : { ok: false, reason: typeof d.error === 'string' && d.error ? d.error : 'bad_ack' })
		}
		const done = (out: ShellActionOutcome) => {
			if (timer !== undefined) clearTimeout(timer)
			window.removeEventListener('cashtreesios', onEvent)
			resolve(out)
		}
		window.addEventListener('cashtreesios', onEvent)
		timer = setTimeout(() => done({ ok: false, reason: 'timeout' }), timeoutMs)
		try {
			if (args === null) (fn as () => void).call(host)
			else (fn as (a: Record<string, unknown>) => void).call(host, args)
		} catch {
			done({ ok: false, reason: 'native_unavailable' })
		}
	})
}

function iosAction(action: 'nativeRecoverySubmit' | 'nativeRecoveryCancel', args: Record<string, unknown> | null): Promise<NativeRecoverySubmitOutcome> {
	return iosShellAction(action, args).then((out) => (out.ok ? { ok: true } : { ok: false, reason: SUBMIT_REFUSALS.has(out.reason) || out.reason === 'timeout' || out.reason === 'capability_missing' || out.reason === 'native_unavailable' ? out.reason : 'bad_ack' }))
}

/**
 * Hands one credential to the native engine. ok means the shell accepted the request; the recovery result comes as the event.
 * The input is never logged and never kept: the command object is built here and dropped.
 */
export async function nativeRecoverySubmit(input: NativeRecoverySubmitInput): Promise<NativeRecoverySubmitOutcome> {
	if (!isTrustedRecoveryOrigin()) return { ok: false, reason: 'untrusted_origin' }
	if (!(await hasPageInputRecovery())) return { ok: false, reason: 'capability_missing' }
	if (submitInFlight) return { ok: false, reason: 'busy' }
	submitInFlight = true
	try {
		if (isIosShell()) {
			return await iosAction('nativeRecoverySubmit', input.path === 'code' ? { path: 'code', code: input.code } : { path: 'account', name: input.name, password: input.password })
		}
		return judgeAck(await requestBeamioShell('nativeRecoverySubmit', input.path === 'code' ? { path: 'code', code: input.code } : { path: 'account', name: input.name, password: input.password }, SUBMIT_TIMEOUT_MS))
	} finally {
		submitInFlight = false
	}
}

/** Tells the engine the page is leaving (or backing out): the session ends as cancelled. Never throws, never carries data. */
export async function nativeRecoveryCancel(): Promise<NativeRecoverySubmitOutcome> {
	if (!isTrustedRecoveryOrigin()) return { ok: false, reason: 'untrusted_origin' }
	try {
		if (isIosShell()) return await iosAction('nativeRecoveryCancel', null)
		return judgeAck(await requestBeamioShell('nativeRecoveryCancel', {}, SUBMIT_TIMEOUT_MS))
	} catch {
		return { ok: false, reason: 'native_unavailable' }
	}
}

function judgeAck(ack: BeamioShellAck): NativeRecoverySubmitOutcome {
	if (ack.ok) return { ok: true }
	if (ack.error === 'timeout') return { ok: false, reason: 'timeout' }
	if (ack.error === 'not_supported' || ack.error === 'bridge_missing') return { ok: false, reason: 'capability_missing' }
	return { ok: false, reason: SUBMIT_REFUSALS.has(ack.error) ? ack.error : 'bad_ack' }
}

/**
 * Native account creation. `nativeAccountCreateOpen` is the proposed name (interface maintainers' name; not yet confirmed in
 * the spec). The shell generates the key and registers; the page never generates a key. Until the native side answers ok,
 * the page shows the unavailable notice.
 */
export const NATIVE_ACCOUNT_CREATE_OPEN_COMMAND = 'nativeAccountCreateOpen'

/** The reqId of the open request that the host answered `ok` to; a result event with another reqId is discarded (a). */
let openedCreateReqId: number | null = null

/**
 * the open carries the account (BeamioTag or EOA address, a public identifier). Actual shapes (SDK read-only check, 2026-11-18):
 * - an already bound account: ack ok:true page:"none", then the nested result event with code already_bound (Android NativeOpenRules.kt:168–172,
 *   188–193; iOS BeamioConetChatModule.swift:3016–3020, 3164–3166). The result event opens the native recovery; no new EOA;
 * - lookup unavailable: ack ok:true page:"none", then the nested result event with code lookup_unavailable (retry later; nothing is created).
 * The open ack with ok:false reason already_bound is NOT sent by the new SDKs (f6b477b4, 5ffda0f); it is kept as a compatibility
 * branch for an unverified old shell (旧壳未核). Do not rely on it for the new shells.
 */
/**
 * The `page` field of an ok open ack (and.3): `opened` means the first screen is open; `none` means no page was opened
 * (the result event then decides: already_bound opens the recovery, lookup_unavailable asks to try later). Any other value, or no field, is absent.
 */
export type NativeAccountCreatePage = 'opened' | 'none'

/** The `walletStatus` of a not_available ack: G0 may be tried again later; G1 and G2 are unavailable and do not retry. */
export type NativeWalletStatus = 'G0' | 'G1' | 'G2'

export type NativeAccountCreateOpenResult =
	| { ok: true; page?: NativeAccountCreatePage }
	| { ok: false; reason: string; walletStatus?: NativeWalletStatus }

/** Reads an open ack. Pure, so the rules are tested without the bridge. A failed ack never carries `page`. */
export function parseAccountCreateOpenAck(
	p: { type?: unknown; ok?: unknown; error?: unknown; reason?: unknown; page?: unknown; walletStatus?: unknown } | null | undefined,
): NativeAccountCreateOpenResult {
	if (!p || typeof p !== 'object') return { ok: false, reason: 'bad_ack' }
	if (p.type === 'ack' && p.ok === true) {
		const page: NativeAccountCreatePage | undefined = p.page === 'opened' || p.page === 'none' ? p.page : undefined
		return { ok: true, page }
	}
	const walletStatus: NativeWalletStatus | undefined =
		p.walletStatus === 'G0' || p.walletStatus === 'G1' || p.walletStatus === 'G2' ? p.walletStatus : undefined
	// the cause is read from `error` (spec v3.12 §1: ack ok:false error:not_ready, Android error:not_available); `reason` is accepted as well.
	const cause = typeof p.error === 'string' && p.error ? p.error : typeof p.reason === 'string' && p.reason ? p.reason : 'bad_ack'
	return { ok: false, reason: cause, walletStatus }
}

/**
 * Pre-send check of `account`: a BeamioTag of 1 to 64 visible ASCII characters (0x21–0x7E) that does not
 * start with 0x, or an EOA address of 0x plus 40 lowercase hex digits. The native side stays the authority; a value that fails
 * here is never sent.
 */
export function isValidNativeAccount(account: string): boolean {
	if (/^0x[0-9a-f]{40}$/.test(account)) return true
	return /^[\x21-\x7E]{1,64}$/.test(account) && !account.startsWith('0x')
}

export async function nativeAccountCreateOpen(account: string): Promise<NativeAccountCreateOpenResult> {
	if (!isValidNativeAccount(account)) return { ok: false, reason: 'bad_request' }
	const probe = await probeNativeCapabilities()
	if (!probe.answered) return { ok: false, reason: 'native_unavailable' }
	const reqId = nextReqId()
	// a create result that comes BEFORE the ack of this open is held, and released by the ack `ok` (any other end of the wait discards it): either order is accepted
	pendingCreateReqId = reqId
	earlyCreateResults = []
	let answer: Awaited<ReturnType<typeof requestNativeAck>>
	try {
		answer = await withoutGlobalNoKeyLock(() =>
			requestNativeAck({ type: NATIVE_ACCOUNT_CREATE_OPEN_COMMAND, account }, OPEN_TIMEOUT_MS, reqId),
		)
	} finally {
		if (pendingCreateReqId === reqId) pendingCreateReqId = null
	}
	const held = earlyCreateResults
	earlyCreateResults = []
	if (answer.kind !== 'payload') return { ok: false, reason: answer.kind }
	const result = parseAccountCreateOpenAck(answer.payload as { type?: unknown; ok?: unknown; error?: unknown; page?: unknown; walletStatus?: unknown })
	if (result.ok) {
		openedCreateReqId = reqId
		for (const p of held) for (const replay of createReplays) replay(p)
	}
	return result
}

/** The reqId of the create open that still waits for its ack, and the create results that came first (held, capped). */
let pendingCreateReqId: number | null = null
const EARLY_CREATE_RESULTS_MAX = 4
let earlyCreateResults: Array<Record<string, unknown>> = []
/** One replay function per subscription of `onNativeAccountCreateResult`: the held results go through each one's own accept filter. */
const createReplays = new Set<(p: Record<string, unknown>) => void>()

/** Test seam and reset: the reqId of the opened create request, or null. */
export function openedNativeCreateReqId(): number | null {
	return openedCreateReqId
}

/**
 * Accepts a `nativeAccountCreateResult` payload only when it is valid: the type matches; the reqId is the opened
 * one; only the fields type, reqId, code, eoa are present; the code is one of the five; eoa is present only for ok and is a
 * lower-case 0x address. Anything else is discarded (null). The log names the reason only, never a value.
 */
/**
 * v10 §九 (OB-2…OB-4), rule: the write_failed reason vocabulary. A reason outside it, or none, is undefined (the conservative case:
 * no completion, no retry button, an explanation, and a reread before any further action). The native shells do not send it yet.
 */
export const WRITE_FAILED_REASON_VOCABULARY = ['internal_state', 'storage_write', 'rollback_pending', 'old_copy_unverified'] as const
export type WriteFailedReason = (typeof WRITE_FAILED_REASON_VOCABULARY)[number]

export type NativeCreateAccepted =
	| { code: NativeAccountCreateResultCode; eoa?: string; reason?: WriteFailedReason }
	| { code: 'shape_violation'; reason: 'ok_code_mismatch' }

/** Fields allowed at the top level of a nested create result. */
const CREATE_RESULT_TOP_KEYS: ReadonlySet<string> = new Set(['type', 'reqId', 'ok', 'result'])
/** Fields allowed inside `result`. The three W fields are accepted on ok only and stripped at once. */
const CREATE_RESULT_KEYS: ReadonlySet<string> = new Set(['code', 'eoa', 'cleanupPending', 'reason'])
const CREATE_RESULT_W_KEYS: ReadonlySet<string> = new Set(['privateKeyArmor', 'mnemonicPhrase', 'recoveryWords'])

/**
 * Accepts a nested `nativeAccountCreateResult` payload. Shape: `{type, reqId, ok, result:{code, eoa?, cleanupPending?, W?}}`.
 * - the reqId must be the opened one; top-level keys are limited to type, reqId, ok, result;
 * - inside result: code, eoa, cleanupPending; the W fields only when ok, and they are dropped here (never kept or logged);
 * - `ok` must equal (code === 'ok'); a mismatch is a shape violation (the caller ends the wait and offers a retry);
 * - ok needs a lower-case 0x eoa; already_exists and not_ready may carry an eoa, which is dropped (never a success basis);
 *   other non-ok codes must not carry an eoa.
 * Anything else is discarded (null). The log names the reason only, never a value.
 */
export function acceptNativeCreateResult(p: unknown, opened: number | null): NativeCreateAccepted | null {
	if (!p || typeof p !== 'object') return null
	const o = p as Record<string, unknown>
	if (o.type !== NATIVE_ACCOUNT_CREATE_RESULT_EVENT) return null
	if (opened === null || o.reqId !== opened) return null
	for (const k of Object.keys(o)) if (!CREATE_RESULT_TOP_KEYS.has(k)) return null
	if (typeof o.ok !== 'boolean') return null
	const r = o.result
	if (!r || typeof r !== 'object' || Array.isArray(r)) return null
	const rr = r as Record<string, unknown>
	for (const k of Object.keys(rr)) {
		if (CREATE_RESULT_KEYS.has(k)) continue
		if (CREATE_RESULT_W_KEYS.has(k) && o.ok === true) continue
		return null
	}
	const code = rr.code
	if (typeof code !== 'string' || !(NATIVE_ACCOUNT_CREATE_RESULT_CODES as readonly string[]).includes(code)) return null
	if (o.ok !== (code === 'ok')) return { code: 'shape_violation', reason: 'ok_code_mismatch' }
	if (code === 'ok') {
		if (typeof rr.eoa !== 'string' || !/^0x[0-9a-f]{40}$/.test(rr.eoa)) return null
		return { code: 'ok', eoa: rr.eoa }
	}
	// the reason is read only on write_failed; any other code that carries it is a shape violation (null), checked before the early returns
	if (rr.reason !== undefined && code !== 'write_failed') return null
	if (code === 'already_exists' || code === 'not_ready') return { code: code as NativeAccountCreateResultCode }
	if (rr.eoa !== undefined) return null
	if (code === 'write_failed') {
		const reason = (WRITE_FAILED_REASON_VOCABULARY as readonly unknown[]).includes(rr.reason) ? (rr.reason as WriteFailedReason) : undefined
		return reason ? { code: 'write_failed', reason } : { code: 'write_failed' }
	}
	return { code: code as NativeAccountCreateResultCode }
}

/** Native wallet state (walletStatus): the ack carries `result.status`; with a key, `accountKey` is `eoa:workspace` (public). */
export const NATIVE_WALLET_STATUS_COMMAND = 'walletStatus'
export type NativeWalletState =
	| { status: 'no_key' | 'unknown' }
	| { status: 'not_ready'; notReadyReason?: 'g1_uninitialized' | 'key_only' | 'unreadable' | 'passcode_not_provided'; unreadableExplicit?: true; reasonCategory?: string }
	| { status: 'locked' | 'unlocked'; eoa: string }
	| { status: 'phrase_only'; eoa: string }

/**
 * Why a walletStatus answer is unknown, as a category (2026-11-21): field names and codes only. Null for a usable answer.
 */
export function walletStatusUnknownReason(payload: { type?: unknown; ok?: unknown; result?: unknown } | null, answered: boolean): string | null {
	if (!answered) return 'not_answered'
	if (!payload || payload.type !== 'ack' || payload.ok !== true) return 'envelope_not_ok'
	if (!payload.result) return 'result_missing'
	const result = payload.result
	if (typeof result !== 'object' || Array.isArray(result)) return 'result_not_object'
	const st = (result as { status?: unknown }).status
	if (typeof st !== 'string') return 'status_missing'
	if (!WALLET_STATUS_NAMES.has(st)) return `status_unrecognised:${diagnosticCode(st)}`
	return null
}
const WALLET_STATUS_NAMES: ReadonlySet<string> = new Set(['no_key', 'not_ready', 'locked', 'unlocked', 'unknown', 'timeout', 'unavailable'])

export async function queryNativeWalletStatus(): Promise<NativeWalletState> {
	const probe = await probeNativeCapabilities()
	if (!probe.answered) {
		publishNativePwaLog('warn', `[walletStatus] unknown: reason=${walletStatusUnknownReason(null, false)}`)
		return { status: 'unknown' }
	}
	const answer = await requestNativeAck({ type: NATIVE_WALLET_STATUS_COMMAND }, OPEN_TIMEOUT_MS)
	if (answer.kind !== 'payload') {
		publishNativePwaLog('warn', `[walletStatus] unknown: reason=no_payload answer=${answer.kind}`)
		return { status: 'unknown' }
	}
	const p = answer.payload as { type?: unknown; ok?: unknown; result?: unknown }
	const why = walletStatusUnknownReason(p, true)
	if (why !== null) {
		const envelope = Object.keys(p as Record<string, unknown>).filter((k) => /^[A-Za-z_]{1,30}$/.test(k)).sort().join(',')
		publishNativePwaLog('warn', `[walletStatus] unknown: reason=${why} envelope=${envelope}`)
		return { status: 'unknown' }
	}
	return parseWalletStatusResult(p.result, (a) => ethers.isAddress(a))
}

/**
 * The native wallet state for the account judgement: `walletState` of the `passcodeStatus` answer, the only
 * basis of the judgement. A native build that does not report it yet answers `not_reported` (the gate keeps the existing route); a
 * refused or unreadable answer is `unknown` (undetermined). The answer carries the state only, never material.
 */
/**
 * The start-up pre-read (spec r2.5.1, items 42(2) and 46(4)): the PWA asks the native side what it read in advance, once the PWA has
 * confirmed that it holds no valid mnemonic. Replies: valid (a valid mnemonic whose derived address is eoa), absent (the native side read
 * and confirmed there is none), unknown (an error, a timeout, a pre-read not finished, or anything else). Only absent is "confirmed empty".
 */
export const NATIVE_MNEMONIC_PREREAD_COMMAND = 'nativeMnemonicPreread'
/**
 * `unknown` is never absent. `reason: 'unsupported'` is only the bridge's `unknown_command` (a shell with no pre-read): the caller falls
 * back to the walletStatus route instead of waiting. Every other unknown is a retryable startup wait.
 */
/** `locked` (HC-LOCK L-PRE): the native lock answered; not absent, not unknown-by-timeout. The caller takes the unlock branch. */
/**
 * Unit (b): `reason` on an unknown. `unsupported` (unknown_command), `not_ready` (the store answers not_ready, in either shape: iOS
 * result.code, Android envelope ok:false error), `envelope_error` (any other refusal of the envelope, with its closed code in `code`).
 */
export type MnemonicPreread =
	| { kind: 'valid'; eoa: string; phrase: string }
	/** the spec（preread 原样返回 current）：the current record is passcode-protected; the envelope is returned as stored, never decrypted here. */
	| { kind: 'cipher'; cipher: unknown }
	| { kind: 'absent' }
	| { kind: 'locked' }
	/** S25 D1: `ok` with a plaintext that ethers rejects with a BIP-39 structure error. Not a valid phrase, and not absent: only the start route may confirm onboarding on it. */
	| { kind: 'invalid' }
	| { kind: 'unknown'; reason?: 'unsupported' | 'not_ready' | 'envelope_error' | 'read_error' | 'read_timeout' | 'verify_failed'; code?: string }

/**
 * The pre-read request (spec r2.5.19 item 60(1)): it carries `seq`, the page's shared persistent transaction number (the same sequence as
 * pwaWalletSync and pwaEmptySignal). The pre-read compares the number and never records it (item 60(4)).
 */
export function buildNativeMnemonicPrereadCommand(seq: number): { type: string; seq: number } {
	return { type: NATIVE_MNEMONIC_PREREAD_COMMAND, seq }
}

/**
 * Maps one pre-read answer to valid / absent / unknown. The answer's result carries `state` (spec item 59(2)(a)): `{state:"valid", eoa, phrase}`,
 * `{state:"absent"}`, `{state:"unknown"}`. Anything not in the closed set is unknown; a valid answer must derive its EOA. Every refusal
 * (`ok:false`: untrusted_source, stale_seq, bad_request, or any other error) is unknown, never absent: the page keeps the start-up wait.
 */
export function prereadFromAnswer(answer: { kind: string; payload?: unknown }): MnemonicPreread {
	if (answer.kind !== 'payload') return { kind: 'unknown' }
	const p = (answer.payload ?? null) as { type?: unknown; ok?: unknown; result?: unknown; error?: unknown } | null
	// an unknown_command is the one refusal that means "this shell has no pre-read" (the caller falls back); every other refusal stays bare unknown
	if (p && p.type === 'ack' && p.ok !== true && p.error === 'locked') return { kind: 'locked' }
	// Unit (b): Android answers not_ready in the envelope (ok:false, error:'not_ready'); the closed envelope codes are kept as a code only.
	if (p && p.type === 'ack' && p.ok !== true && p.error === 'not_ready') return { kind: 'unknown', reason: 'not_ready' }
	if (!p || p.type !== 'ack' || p.ok !== true) {
		if (p?.error === 'unknown_command') return { kind: 'unknown', reason: 'unsupported' }
		const code = typeof p?.error === 'string' && /^[a-z_]{1,40}$/.test(p.error) ? p.error : undefined
		return code ? { kind: 'unknown', reason: 'envelope_error', code } : { kind: 'unknown' }
	}
	const r = (p.result ?? null) as { state?: unknown; eoa?: unknown; phrase?: unknown; code?: unknown; mnemonic?: unknown; cipher?: unknown } | null
	// Unit g (the decision, 316.1–316.3): the current record as saved. A plaintext mnemonic is validated and derived; a ciphertext is the
	// 'has' answer (not decrypted here, no passcode asked); confirmed_missing is the only absent; read_error is unknown (kept, never absent).
	if (r && typeof r === 'object' && r.code === 'confirmed_missing') return { kind: 'absent' }
	if (r && typeof r === 'object' && r.code === 'read_error') return { kind: 'unknown', reason: 'read_error' }
	// iOS answers not_ready as ok:true with result.code (unit (b)); the same class as the envelope form.
	if (r && typeof r === 'object' && r.code === 'not_ready') return { kind: 'unknown', reason: 'not_ready' }
	// spec item 1: the answer carries `code` (ok with mnemonic or cipher, confirmed_missing, read_error). Only the closed codes
	// are read; anything else is unknown. The legacy `state` shape below is still read for shells that have not moved yet.
	if (r && typeof r === 'object' && typeof r.code === 'string') return prereadFromCode(p.result as Record<string, unknown>)
	// 2026-11-22 (the decision item 3): only the closed result.code answers are read. The legacy `state` shape was
	// never shipped (published iOS 104/105 and Android 1.0.163/165 have no pre-read: their answer is unknown_command, handled above as unsupported).
	return { kind: 'unknown' }
}

/**
 * S25 D1: a plaintext that ethers rejects with its own BIP-39 structure error (length, word, checksum) is `invalid`. Only that: an empty text,
 * a runtime fault (undecidable) and a phrase ethers accepts (15, 18 or 21 words, upper case, double spaces) are not invalid. The value is never logged.
 */
function structurallyInvalidPhrase(text: string): boolean {
	const phrase = text.trim()
	if (phrase === '') return false
	try {
		ethers.Wallet.fromPhrase(phrase)
		return false
	} catch (ex) {
		return isBip39StructureRejection(ex)
	}
}

/**
 * spec §316.1–316.3: the closed `code` answers of nativeMnemonicPreread.
 * - ok + mnemonic: the plaintext current mnemonic, returned as stored; the EOA is derived here and must be a valid phrase.
 * - ok + cipher: the current v3 envelope as stored; the PWA decides it is encrypted and asks for the passcode. Presence counts as "has".
 * - confirmed_missing: the only confirmed absence. read_error: a read failure (data kept, never confirmed missing). Others: unknown.
 */
function prereadFromCode(r: Record<string, unknown>): MnemonicPreread {
	if (r.code === 'confirmed_missing') return { kind: 'absent' }
	if (r.code === 'read_error') return { kind: 'unknown', reason: 'read_error' }
	if (r.code !== 'ok') return { kind: 'unknown' }
	if (typeof r.mnemonic === 'string') {
		if (!isMnemonicPhrase(r.mnemonic)) return structurallyInvalidPhrase(r.mnemonic) ? { kind: 'invalid' } : { kind: 'unknown' }
		let derived: string
		try {
			derived = ethers.Wallet.fromPhrase(r.mnemonic.trim()).address.toLowerCase()
		} catch {
			return { kind: 'unknown' }
		}
		const phrase = r.mnemonic.trim()
		// Plaintext from the trusted recovery bridge (no app passcode): the phrase is the input and the page derives the address from it.
		// The reply's `eoa` is an optional field and never a gate: missing, or different from the derived address, the derived address is
		// used. A different one is ignored with one diagnostic that carries no address and no secret, and it is written to no record.
		// (This rule is for this one trusted recovery reply. The request/account binding, the cross-account write guard, the trusted-source
		// decision and the chat identity and fingerprint checks are elsewhere and unchanged.)
		if (typeof r.eoa === 'string' && r.eoa.trim() !== '' && r.eoa.trim().toLowerCase() !== derived) {
			publishNativePwaLog('warn', '[preread] eoa field ignored (mismatch)')
		}
		return { kind: 'valid', eoa: derived, phrase }
	}
	if (r.cipher !== null && typeof r.cipher === 'object' && !Array.isArray(r.cipher)) return { kind: 'cipher', cipher: r.cipher }
	return { kind: 'unknown' }
}

/**
 * The pre-read transport (2026-11-17, Android shell's shape; E6 trusted bridge only):
 * - window.BeamioShellRecord (WebMessage, trusted main frame) when injected: the request {type, reqId, seq}, the ack as the shell sends it;
 * - Android without the injection: not_supported (unknown, kept, retryable). No fallback to the JS interface (CashTreesAndroid.chatModuleCommand);
 * - iOS and other shells: unchanged, the native ack path (requestNativeAck).
 */
async function prereadSend(cmd: { type: string; seq: number }, timeoutMs: number, onSent?: () => void): Promise<{ kind: string; payload?: unknown }> {
	if (shellRecordTransportKind() === 'window') {
		return sendShellWalletSyncCommand({ type: cmd.type, reqId: nextReqId(), seq: cmd.seq }, timeoutMs, onSent)
	}
	// no transport here: nothing is delivered, so nothing is reported as sent
	if (getCashTreesNativeNfcHost() === 'android') return { kind: 'not_supported' }
	return requestNativeAck(cmd, timeoutMs, undefined, onSent)
}

/**
 * Asks the native side for the pre-read. Each call draws a new number from the shared sequence, so a retry (the start-up wait's retry)
 * is never older than the request before it. `send` is injectable for tests; the app uses prereadSend (above).
 */
export async function queryNativeMnemonicPreread(
	nextSeq: () => number = nextShellTxSeq,
	send: (cmd: { type: string; seq: number }, timeoutMs: number, onSent?: () => void) => Promise<{ kind: string; payload?: unknown }> = prereadSend,
): Promise<MnemonicPreread> {
	const conclude = beginPrereadRound()
	try {
		return await queryNativeMnemonicPrereadRound(nextSeq, send)
	} finally {
		conclude()
	}
}

async function queryNativeMnemonicPrereadRound(
	nextSeq: () => number,
	send: (cmd: { type: string; seq: number }, timeoutMs: number, onSent?: () => void) => Promise<{ kind: string; payload?: unknown }>,
): Promise<MnemonicPreread> {
	const cmd = buildNativeMnemonicPrereadCommand(nextSeq())
	// 2026-11-30: 'sent' is logged only when the transport has delivered the request (not when it is queued or refused on the way), once per request
	let sentLogged = false
	const markSent = () => {
		if (sentLogged) return
		sentLogged = true
		publishNativePwaLog('info', `[preread] sent cmd=${cmd.type} seq=${cmd.seq}`)
	}
	const answer = await send(cmd, PREREAD_REPLY_WINDOW_MS, markSent)
	// 2026-11-21: a pre-read the shell cannot answer (not_supported) is a definite old shell: the legacy judgement, not a retry.
	const out = answer.kind === 'not_supported' ? { kind: 'unknown' as const, reason: 'unsupported' as const } : prereadFromAnswer(answer)
	// the result state only: never the phrase, never an address
	publishNativePwaLog('info', `[preread] result cmd=${cmd.type} seq=${cmd.seq} state=${out.kind}${out.kind === 'unknown' && out.reason ? ` reason=${out.reason}` : ''}`)
	return out
}

export const NATIVE_PASSCODE_STATUS_COMMAND = 'passcodeStatus'
/**
 * One `passcodeStatus` answer read once: `walletState` (as before) and the `hasKey` marker. `hasKey` is `unknown` when the answer is
 * missing, refused or not a boolean; `not_reported` when the build does not send the field (an older shell).
 */
export interface NativePasscodeReport {
	walletState: NativeWalletStateReport | 'not_reported'
	hasKey: boolean | 'not_reported' | 'unknown'
}

/**
 * Why a passcodeStatus answer is unknown, as a category (2026-11-21: an unrecognised shape is a clear diagnostic, never a silent
 * read_failed). Field names and codes only; no value is logged. Returns null for a usable answer.
 */
export function passcodeUnknownReason(payload: { type?: unknown; ok?: unknown; result?: unknown } | null, answered: boolean): string | null {
	if (!answered) return 'not_answered'
	if (!payload || payload.type !== 'ack' || payload.ok !== true) return 'envelope_not_ok'
	const result = payload.result
	if (!result || typeof result !== 'object' || Array.isArray(result)) return 'result_not_object'
	const keys = Object.keys(result as Record<string, unknown>)
	const extra = keys.filter((k) => !PASSCODE_STATUS_FIELD_NAMES.has(k))
	if (extra.length) return `extra_field:${extra.map((k) => (/^[A-Za-z_]{1,30}$/.test(k) ? k : 'other')).sort().join(',')}`
	const state = (result as { walletState?: unknown }).walletState
	if (state !== undefined && (typeof state !== 'string' || !PASSCODE_WALLET_STATE_NAMES.has(state))) {
		return `wallet_state_unrecognised:${diagnosticCode(state)}`
	}
	const hasKey = (result as { hasKey?: unknown }).hasKey
	if (hasKey !== undefined && typeof hasKey !== 'boolean') return 'has_key_not_boolean'
	// nativeLocked (the shell reports whether its session is locked): a boolean when present; anything else is an unrecognised answer, unknown.
	const nativeLocked = (result as { nativeLocked?: unknown }).nativeLocked
	if (nativeLocked !== undefined && typeof nativeLocked !== 'boolean') return 'native_locked_not_boolean'
	return null
}
const PASSCODE_STATUS_FIELD_NAMES: ReadonlySet<string> = new Set(['set', 'locked', 'hasKey', 'walletState', 'nativeLocked'])
const PASSCODE_WALLET_STATE_NAMES: ReadonlySet<string> = new Set(['present', 'absent', 'not_ready', 'locked', 'unavailable', 'corrupt'])

export async function queryNativePasscodeStatus(): Promise<NativePasscodeReport> {
	const unknown: NativePasscodeReport = { walletState: 'unknown', hasKey: 'unknown' }
	const probe = await probeNativeCapabilities()
	if (!probe.answered) {
		publishNativePwaLog('warn', `[passcodeStatus] unknown: reason=${passcodeUnknownReason(null, false)}`)
		return unknown
	}
	// Fail closed (passcodeCommands.ts): a shell whose hello does not declare wallet.passcode.v1 receives no passcode command. Its status is not
	// reported (never unknown: nothing was asked, so nothing failed to read). A declared capability with an error or a timeout stays unknown below.
	if (!probe.capabilities.includes(PASSCODE_CAPABILITY)) {
		publishNativePwaLog('info', '[passcodeStatus] not_reported: capability wallet.passcode.v1 not declared, no command sent')
		return { walletState: 'not_reported', hasKey: 'not_reported' }
	}
	const answer = await requestNativeAck({ type: NATIVE_PASSCODE_STATUS_COMMAND }, OPEN_TIMEOUT_MS)
	if (answer.kind !== 'payload') {
		publishNativePwaLog('warn', `[passcodeStatus] unknown: reason=no_payload answer=${answer.kind}`)
		return unknown
	}
	const p = answer.payload as { type?: unknown; ok?: unknown; result?: unknown }
	const why = passcodeUnknownReason(p, true)
	if (why !== null) {
		const envelope = Object.keys(p as Record<string, unknown>).filter((k) => /^[A-Za-z_]{1,30}$/.test(k)).sort().join(',')
		publishNativePwaLog('warn', `[passcodeStatus] unknown: reason=${why} envelope=${envelope}`)
		return unknown
	}
	const walletState = parsePasscodeStatus(p.result)
	const r = p.result as { hasKey?: unknown } | null
	const hasKey: NativePasscodeReport['hasKey'] =
		walletState === 'unknown' ? 'unknown' : !r || typeof r !== 'object' || r.hasKey === undefined ? 'not_reported' : typeof r.hasKey === 'boolean' ? r.hasKey : 'unknown'
	return { walletState, hasKey }
}

export async function queryNativeWalletState(): Promise<NativeWalletStateReport | 'not_reported'> {
	return (await queryNativePasscodeStatus()).walletState
}

/** Result codes of the native account-creation page. */
export const NATIVE_ACCOUNT_CREATE_RESULT_EVENT = 'nativeAccountCreateResult'
export const NATIVE_ACCOUNT_CREATE_RESULT_CODES = [
	'ok',
	'cancelled',
	'already_exists',
	'not_ready',
	'write_failed',
	'readback_failed',
	//3: no eoa with these two codes.
	'already_bound',
	'lookup_unavailable',
] as const
export type NativeAccountCreateResultCode = (typeof NATIVE_ACCOUNT_CREATE_RESULT_CODES)[number]

/** Subscribes to `nativeAccountCreateResult`. Unknown codes are ignored. Returns the unsubscribe function. */
export function onNativeAccountCreateResult(listener: (result: NativeCreateAccepted) => void): () => void {
	if (typeof window === 'undefined') return () => undefined
	const replay = (p: Record<string, unknown>) => {
		const accepted = acceptNativeCreateResult(p, openedCreateReqId)
		if (!accepted) return
		listener(accepted)
	}
	createReplays.add(replay)
	const handler = (ev: Event) => {
		const p = eventPayloadOf(ev)
		if (!p || p.type !== NATIVE_ACCOUNT_CREATE_RESULT_EVENT) return
		// before the ack of the open: held (the first subscription holds it once; the ack releases it to every subscription)
		if (pendingCreateReqId !== null && p.reqId === pendingCreateReqId && p.reqId !== openedCreateReqId) {
			if (earlyCreateResults.length < EARLY_CREATE_RESULTS_MAX && !earlyCreateResults.includes(p as Record<string, unknown>)) earlyCreateResults.push(p as Record<string, unknown>)
			return
		}
		replay(p as Record<string, unknown>)
	}
	for (const name of NATIVE_EVENT_NAMES) window.addEventListener(name, handler)
	return () => {
		createReplays.delete(replay)
		for (const name of NATIVE_EVENT_NAMES) window.removeEventListener(name, handler)
	}
}

/**
 * Subscribes to `nativeRecoveryResult`. Unknown codes are ignored. A non-ok result keeps the subscription; `ok` ends it. Returns
 * the unsubscribe function.
 */
export function onNativeRecoveryResult(listener: (result: NativeRecoveryResult) => void): () => void {
	if (typeof window === 'undefined') return () => undefined
	subscribers.push(listener)
	startListening()
	return () => {
		const at = subscribers.indexOf(listener)
		if (at >= 0) subscribers.splice(at, 1)
		stopListeningIfIdle()
	}
}
