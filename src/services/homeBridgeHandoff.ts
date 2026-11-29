/**
 * Cold-start /home mnemonic handoff (eng-home-bridge-deferred-sdk).
 *
 * After PWA Create / Restore finishes You’re all set and the user continues to /home,
 * the shell receives one pwaWalletSync. Without a six-digit app passcode the shell stores
 * the phrase in protected plaintext storage; with a six-digit passcode it stores v3 ciphertext.
 * Browser: no bridge. Native Chat SDK init happens only after the shell accepts this handoff.
 */
import { isCashTreesNativeWebView } from '@/utils/cashTreesNativeNfc'
import { useSyncExternalStore } from 'react'
import { nextShellTxSeq } from './shellTxSeq'
import {
	sendPwaWalletSync,
	sendPwaWalletSyncCipher,
	pwaWalletSyncTransportAvailable,
} from './pwaWalletSyncTransport'
import { SHELL_MNEMONIC_SYNC_COMMAND } from './shellMnemonicSync'
import { sealMnemonicV3, type MnemonicCipherEnvelopeV3 } from './passcode/mnemonicCipherV3'
import { publishNativePwaLog } from '@/utils/cashTreesNativePwaLog'
import { setHomeHandoffEgressState } from './homeHandoffEgressGuard'
import { ethers } from 'ethers'
import { sendNativeWalletRecovery } from './nativeWalletRecovery'

export type PendingHomeMnemonicHandoff = {
	eoa: string
	phrase: string
	tag: string
	/** No secret is stored in the UI state; this only distinguishes normal create from the user's explicit import flow. */
	origin?: 'create' | 'import'
	/**
	 * Optional six-digit app passcode (not the BeamioTag access password).
	 * When set, shell stores sealed ciphertext; otherwise protected plaintext.
	 */
	passcode?: string
	/** Retry must reuse the same seq (Grok idempotency). */
	seq?: number
}

export type HomeHandoffOperation = { id: number; generation: number }

let pending: PendingHomeMnemonicHandoff | null = null
/** Per JS process: first actual /home handoff completed (or skipped as revisit / browser). */
let homeHandoffDone = false
/** a second call while the first is still awaiting the shell reply joins it (exactly one send per attempt). */
let inFlight: { generation: number; promise: Promise<HomeHandoffResult> } | null = null
/** per JS process call counter, only for log correlation (no secret, no account data). */
let handoffCallNo = 0
let generationCounter = 0
let handoffGeneration = 0
let handoffOperationNo = 0
let activeHandoffOperation: HomeHandoffOperation | null = null
let appEntryGateClaim: { eoa: string; generation: number } | null = null
let acceptedHandoff: { eoa: string; tag: string; seq: number; generation: number; origin: 'create' | 'import' } | null = null

export type HomeHandoffView =
	| { kind: 'idle'; generation: number }
	| { kind: 'pending' | 'syncing'; generation: number; eoa: string; seq?: number; origin?: 'create' | 'import' }
	| { kind: 'failed'; generation: number; eoa: string; seq?: number; code: string; origin?: 'create' | 'import' }
	| { kind: 'awaiting_init'; generation: number; eoa: string; seq?: number; origin?: 'create' | 'import' }
	| { kind: 'ready'; generation: number; eoa: string; seq?: number; origin?: 'create' | 'import' }

let handoffView: HomeHandoffView = { kind: 'idle', generation: 0 }
const handoffListeners = new Set<() => void>()

function publishHandoffView(next: HomeHandoffView): void {
	handoffView = next
	setHomeHandoffEgressState(next.kind, 'eoa' in next ? next.eoa : undefined, next.generation)
	handoffListeners.forEach((listener) => listener())
}

export function getHomeHandoffView(): HomeHandoffView {
	return handoffView
}

export function subscribeHomeHandoffView(listener: () => void): () => void {
	handoffListeners.add(listener)
	return () => handoffListeners.delete(listener)
}

export function useHomeHandoffView(): HomeHandoffView {
	return useSyncExternalStore(subscribeHomeHandoffView, getHomeHandoffView, getHomeHandoffView)
}

/** Path A owns the staged EOA until its handoff has been accepted; AppEntryGate must not send the same onboarding result separately. */
export function consumeAppEntryGateHandoffClaim(eoa: string): boolean {
	const normalized = String(eoa || '').trim().toLowerCase()
	if (!normalized || appEntryGateClaim?.eoa !== normalized) return false
	appEntryGateClaim = null
	return true
}

/** Explicit Path A owns synchronization while pending/failed/awaiting native chat init; Path B must not send a competing account/seq. */
export function isHomeHandoffOwnedByPathA(): boolean {
	return handoffView.kind === 'pending' || handoffView.kind === 'syncing' || handoffView.kind === 'failed' || handoffView.kind === 'awaiting_init'
}

export function getHomeHandoffGeneration(): number {
	return handoffGeneration
}

/** A later, fully started wallet may replace a completed Path A owner; stale account starts cannot clear it. */
export function clearReadyHandoffForActiveAccount(eoa: string): void {
	const normalized = String(eoa || '').trim().toLowerCase()
	if (handoffView.kind === 'ready' && normalized && normalized !== handoffView.eoa.toLowerCase()) {
		handoffGeneration = ++generationCounter
		publishHandoffView({ kind: 'idle', generation: handoffGeneration })
	}
}

/** Used by chat identity gating so old native history is not rendered while a new home handoff is pending. */
export function isHomeHandoffBlockingChat(): boolean {
	return handoffView.kind === 'pending' || handoffView.kind === 'syncing' || handoffView.kind === 'failed' || handoffView.kind === 'awaiting_init'
}

/** A matching native chat init confirms the accepted handoff is usable. */
export type HomeHandoffInitContext = { eoa: string; generation: number; seq: number; origin: 'create' | 'import' }

/** Capture the current accepted Path A transaction immediately before starting native chat init. */
export function captureHomeHandoffInitContext(eoa: string): HomeHandoffInitContext | null {
	const normalized = String(eoa || '').trim().toLowerCase()
	if (!acceptedHandoff || acceptedHandoff.eoa.toLowerCase() !== normalized) return null
	const initCanResume = handoffView.kind === 'awaiting_init' || (handoffView.kind === 'failed' && handoffView.code.startsWith('init:'))
	if (!initCanResume || handoffView.generation !== acceptedHandoff.generation) return null
	return { eoa: acceptedHandoff.eoa, generation: acceptedHandoff.generation, seq: acceptedHandoff.seq, origin: acceptedHandoff.origin }
}

function markHomeHandoffChatReady(context: HomeHandoffInitContext): void {
	const current = captureHomeHandoffInitContext(context.eoa)
	if (!current || current.generation !== context.generation || current.seq !== context.seq) return
	publishHandoffView({ kind: 'ready', generation: current.generation, eoa: current.eoa, seq: current.seq, origin: current.origin })
	acceptedHandoff = null
}

/** A late init result cannot release or fail a newer account's gate. */
export function reportHomeHandoffInitResult(context: HomeHandoffInitContext, result: 'ready' | 'failed', reason = ''): boolean {
	const current = captureHomeHandoffInitContext(context.eoa)
	if (!current || current.generation !== context.generation || current.seq !== context.seq) return false
	if (result === 'ready') {
		markHomeHandoffChatReady(context)
		return true
	}
	publishHandoffView({ kind: 'failed', generation: context.generation, eoa: context.eoa, seq: context.seq, code: `init:${reason}`, origin: context.origin })
	return true
}

export function homeHandoffFailureCameFromImport(context: HomeHandoffInitContext | null, eoa: string): boolean {
	const normalized = String(eoa || '').trim().toLowerCase()
	return !!context && context.origin === 'import' && acceptedHandoff?.eoa.toLowerCase() === normalized && acceptedHandoff.generation === context.generation && acceptedHandoff.seq === context.seq
}

/** Retry the accepted wallet's native chat start without resending or changing the already accepted EOA/seq. */
export function retryHomeHandoffChatInit(): boolean {
	if (!acceptedHandoff || handoffView.kind !== 'failed' || !handoffView.code.startsWith('init:')) return false
	const current = acceptedHandoff
	publishHandoffView({ kind: 'awaiting_init', generation: current.generation, eoa: current.eoa, seq: current.seq, origin: current.origin })
	void import('./nativeWallet').then(({ rememberNativeEoa, notifyNativeWalletReady }) => {
		const stillCurrent = acceptedHandoff
		if (!stillCurrent || stillCurrent.generation !== current.generation || stillCurrent.seq !== current.seq || stillCurrent.eoa.toLowerCase() !== current.eoa.toLowerCase()) return
		rememberNativeEoa(current.eoa)
		notifyNativeWalletReady(current.tag, current.eoa)
	}).catch(() => {
		const stillCurrent = acceptedHandoff
		if (stillCurrent?.generation === current.generation && stillCurrent.seq === current.seq) {
			publishHandoffView({ kind: 'failed', generation: current.generation, eoa: current.eoa, seq: current.seq, code: 'init:retry_signal_failed', origin: current.origin })
		}
	})
	return true
}

const EOA_RE = /^0x[0-9a-fA-F]{40}$/
const SIX_DIGIT = /^\d{6}$/

export function resetHomeBridgeHandoffForTests(): void {
	pending = null
	homeHandoffDone = false
	inFlight = null
	handoffCallNo = 0
	generationCounter = 0
	handoffGeneration = 0
	handoffOperationNo = 0
	activeHandoffOperation = null
	appEntryGateClaim = null
	acceptedHandoff = null
	publishHandoffView({ kind: 'idle', generation: 0 })
}

/** Capture an explicit create/restore operation before its asynchronous work starts. */
export function beginHomeHandoffOperation(): HomeHandoffOperation {
	const operation = { id: ++handoffOperationNo, generation: handoffGeneration }
	activeHandoffOperation = operation
	return operation
}

/** The UI uses this only to distinguish a failed current operation from one replaced by a newer user action. */
export function isHomeHandoffOperationCurrent(operation: HomeHandoffOperation): boolean {
	return !!activeHandoffOperation && operation.id === activeHandoffOperation.id && operation.generation === activeHandoffOperation.generation && operation.generation === handoffGeneration
}

export function setPendingHomeMnemonicHandoff(
	next: PendingHomeMnemonicHandoff,
	operation?: HomeHandoffOperation,
): void {
	const eoa = String(next.eoa || '').trim()
	const phrase = String(next.phrase || '').trim()
	const tag = String(next.tag || '').trim().replace(/^@+/, '')
	if (!EOA_RE.test(eoa) || phrase.split(/\s+/).length < 12) return
	const rawPc = typeof next.passcode === 'string' ? next.passcode.trim() : ''
	const passcode = SIX_DIGIT.test(rawPc) ? rawPc : undefined
	const origin = next.origin ?? 'create'
	if (operation) {
		if (!isHomeHandoffOperationCurrent(operation)) return
	} else if (homeHandoffDone) {
		// An unowned late completion cannot reopen a start cycle after Path A finalized no_pending.
		return
	}
	const samePending = pending?.eoa.toLowerCase() === eoa.toLowerCase() && pending.phrase === phrase && pending.tag === tag && pending.passcode === passcode && pending.origin === origin
	if (samePending && pending) return
	handoffGeneration = ++generationCounter
	pending = { eoa, phrase, tag, passcode, seq: next.seq, origin }
	activeHandoffOperation = null
	homeHandoffDone = false
	acceptedHandoff = null
	appEntryGateClaim = { eoa: eoa.toLowerCase(), generation: handoffGeneration }
	publishHandoffView({ kind: 'pending', generation: handoffGeneration, eoa, seq: next.seq, origin })
}

/** Stage only from the explicit create/restore operation's valid mnemonic; the wallet address is derived from that phrase. */
export function setPendingHomeMnemonicHandoffFromPhrase(
	next: Omit<PendingHomeMnemonicHandoff, 'eoa'>,
	operation: HomeHandoffOperation,
): boolean {
	const phrase = String(next.phrase || '').trim().split(/\s+/).join(' ')
	if (phrase.split(' ').length !== 12) return false
	let eoa: string
	try {
		eoa = ethers.Wallet.fromPhrase(phrase).address
	} catch {
		return false
	}
	const before = handoffGeneration
	setPendingHomeMnemonicHandoff({ ...next, phrase, eoa }, operation)
	const staged = handoffGeneration !== before && pending?.eoa.toLowerCase() === eoa.toLowerCase() && pending.phrase === phrase
	return staged
}

export function peekPendingHomeMnemonicHandoff(): PendingHomeMnemonicHandoff | null {
	return pending
}

export function clearPendingHomeMnemonicHandoff(): void {
	pending = null
}

export function isHomeHandoffDone(): boolean {
	return homeHandoffDone
}

export type HomeHandoffResult = 'browser' | 'skipped' | 'ok' | 'retry' | 'unavailable'

function isEnvelope(v: unknown): v is MnemonicCipherEnvelopeV3 {
	return !!v && typeof v === 'object' && (v as { v?: unknown }).v === 3
}

type HandoffOutcome = { result: HomeHandoffResult; stage: string; code: string; seq: number; mode: string }

/** one log line per entry and per result. Only call number, stage, result and reply code are written (never the phrase, keys or addresses). */
const logHandoff = (message: string): void => publishNativePwaLog('info', `[homeHandoff] ${message}`)

async function attemptHomeHandoff(generation: number): Promise<HandoffOutcome> {
	if (homeHandoffDone) return { result: 'skipped', stage: 'already_done', code: 'none', seq: 0, mode: 'none' }
	const p = pending
	if (!isCashTreesNativeWebView()) {
		homeHandoffDone = true
		clearPendingHomeMnemonicHandoff()
		publishHandoffView({ kind: 'ready', generation, eoa: p?.eoa ?? '', seq: p?.seq, origin: p?.origin })
		return { result: 'browser', stage: 'browser', code: 'none', seq: 0, mode: 'none' }
	}
	if (!p) {
		// No pending handoff in this JS process: this path (A) has nothing to send and says so (stage no_pending), and it is final for this start (homeHandoffDone).
		// It is NOT a rule that the PWA never tells the shell the phrase. The duty "every cold start, the first time /home is entered, the PWA tells the shell the phrase (or the passcode cipher)" is carried by
		// the other two paths, not by this one: B = a valid page mnemonic at the start judgement (AppEntryGate, `[syncSender] src=coldStartPageValid`, sendPhraseOnce) and C = the passcode account after its page unlock
		// (PasscodeLockScreen afterUiUnlock). Path A sends only when this very process has just finished Create / Restore and stored a pending (LoadingPage "You're all set" -> setPendingHomeMnemonicHandoff).
		// Per start cycle exactly one of them delivers; here `homeHandoffDone` and `inFlight` make a repeated or concurrent /home entry within the same start send nothing more.
		homeHandoffDone = true
		// Finalize this start generation. Only an explicit operation begun after this boundary may open another one.
		handoffGeneration = ++generationCounter
		activeHandoffOperation = null
		appEntryGateClaim = null
		return { result: 'skipped', stage: 'no_pending', code: 'none', seq: 0, mode: 'none' }
	}
	const mode = p.passcode ? 'sealed' : 'plain'
	const seq = p.seq && p.seq > 0 ? p.seq : nextShellTxSeq()
	pending = { ...p, seq }
	if (handoffGeneration === generation) publishHandoffView({ kind: 'syncing', generation, eoa: p.eoa, seq, origin: p.origin })
	const useTypedNativeRecovery = p.origin === 'import' && isCashTreesNativeWebView()
	if (!useTypedNativeRecovery && !pwaWalletSyncTransportAvailable()) {
		if (handoffGeneration === generation) publishHandoffView({ kind: 'failed', generation, eoa: p.eoa, seq, code: 'unavailable', origin: p.origin })
		return { result: 'unavailable', stage: 'transport', code: 'unavailable', seq, mode }
	}
	try {
		let reply
		if (p.passcode) {
			const sealed = await sealMnemonicV3(p.phrase, p.eoa, p.passcode)
			if (!isEnvelope(sealed)) {
				if (handoffGeneration === generation) publishHandoffView({ kind: 'failed', generation, eoa: p.eoa, seq, code: 'seal_failed', origin: p.origin })
				return { result: 'unavailable', stage: 'seal', code: 'seal_failed', seq, mode }
			}
			if (handoffGeneration !== generation || pending?.eoa.toLowerCase() !== p.eoa.toLowerCase() || pending?.seq !== seq) {
				return { result: 'skipped', stage: 'stale_before_send', code: 'none', seq, mode }
			}
			if (useTypedNativeRecovery) {
				const outcome = await sendNativeWalletRecovery({
					seq,
					eoa: p.eoa,
					phrase: p.phrase,
					cipher: sealed,
					passcode: p.passcode,
					isCurrent: () => handoffGeneration === generation && pending?.eoa.toLowerCase() === p.eoa.toLowerCase() && pending?.seq === seq,
				})
				reply = { code: outcome === 'accepted' ? 'ok' : outcome === 'bad_request' ? 'bad_request' : outcome === 'unavailable' ? 'no_answer' : 'no_answer' }
			} else {
				reply = await sendPwaWalletSyncCipher(SHELL_MNEMONIC_SYNC_COMMAND, seq, sealed, p.passcode)
			}
		} else {
			if (handoffGeneration !== generation || pending?.eoa.toLowerCase() !== p.eoa.toLowerCase() || pending?.seq !== seq) {
				return { result: 'skipped', stage: 'stale_before_send', code: 'none', seq, mode }
			}
			if (useTypedNativeRecovery) {
				const outcome = await sendNativeWalletRecovery({
					seq,
					eoa: p.eoa,
					phrase: p.phrase,
					isCurrent: () => handoffGeneration === generation && pending?.eoa.toLowerCase() === p.eoa.toLowerCase() && pending?.seq === seq,
				})
				reply = { code: outcome === 'accepted' ? 'ok' : outcome === 'bad_request' ? 'bad_request' : 'no_answer' }
			} else {
				reply = await sendPwaWalletSync(SHELL_MNEMONIC_SYNC_COMMAND, seq, p.phrase, p.eoa)
			}
		}
		const code = String(reply?.code ?? 'none')
		if (handoffGeneration !== generation || pending?.eoa.toLowerCase() !== p.eoa.toLowerCase() || pending?.seq !== seq) {
			// The transaction may have reached the shell, but a newer account owns the page now. Its reply cannot clear or ready that account.
			return { result: 'skipped', stage: 'stale_reply', code, seq, mode }
		}
		// mapSyncReply already folds updated|idempotent|unchanged → code 'ok'
		if (code === 'ok') {
			homeHandoffDone = true
			clearPendingHomeMnemonicHandoff()
			acceptedHandoff = { eoa: p.eoa, tag: p.tag, seq, generation, origin: p.origin ?? 'create' }
			publishHandoffView({ kind: 'awaiting_init', generation, eoa: p.eoa, seq, origin: p.origin })
			// the shell now holds the account; the same session starts the native chat (no cold start needed).
			try {
				// the native address, so that a wallet not initialised yet gets its init on the first attempt (as the other sync paths do)
				const { rememberNativeEoa, notifyNativeWalletReady } = await import('./nativeWallet')
				if (handoffGeneration === generation && acceptedHandoff?.generation === generation && acceptedHandoff.seq === seq && acceptedHandoff.eoa.toLowerCase() === p.eoa.toLowerCase()) {
					rememberNativeEoa(p.eoa)
					notifyNativeWalletReady(p.tag, p.eoa)
				}
			} catch {
				// the handoff itself already succeeded
			}
			return { result: 'ok', stage: 'reply', code, seq, mode }
		}
		publishHandoffView({ kind: 'failed', generation, eoa: p.eoa, seq, code, origin: p.origin })
		if (code === 'bad_request' || code === 'untrusted_source') return { result: 'unavailable', stage: 'reply', code, seq, mode }
		return { result: 'retry', stage: 'reply', code, seq, mode }
	} catch {
		if (handoffGeneration === generation && pending?.eoa.toLowerCase() === p.eoa.toLowerCase() && pending?.seq === seq) {
			publishHandoffView({ kind: 'failed', generation, eoa: p.eoa, seq, code: 'exception', origin: p.origin })
		}
		return { result: 'retry', stage: 'throw', code: 'exception', seq, mode }
	}
}

/**
 * Call once when the product route has settled on /home after You’re all set (or revisit).
 * Does not init Chat SDK — shell does that after accepting the sync; after an ok the existing NATIVE_WALLET_READY_EVENT is dispatched.
 */
export function runColdStartHomeHandoffOnce(): Promise<HomeHandoffResult> {
	const generation = handoffGeneration
	if (inFlight) {
		if (inFlight.generation === generation) return inFlight.promise
		// A newer pending account waits for the old request to settle, then sends its own higher-sequence handoff.
		return inFlight.promise.then(() => {
			if (handoffGeneration === 0 || !pending) return 'skipped'
			return runColdStartHomeHandoffOnce()
		})
	}
	const n = ++handoffCallNo
	logHandoff(`enter n=${n}`)
	const run = attemptHomeHandoff(generation).then(
		(o) => {
			logHandoff(`result n=${n} result=${o.result} stage=${o.stage} code=${o.code} mode=${o.mode} seq=${o.seq}`)
			return o.result
		},
		() => {
			logHandoff(`result n=${n} result=retry stage=internal code=exception mode=none seq=0`)
			return 'retry' as HomeHandoffResult
		},
	)
	inFlight = { generation, promise: run }
	void run.finally(() => {
		if (inFlight?.promise === run) inFlight = null
	})
	return run
}

/** The home notice's explicit retry. It always reuses the currently pending EOA and seq and joins an in-flight request. */
export function retryHomeBridgeHandoff(): Promise<HomeHandoffResult> {
	if (!pending) return Promise.resolve('skipped')
	return runColdStartHomeHandoffOnce()
}
