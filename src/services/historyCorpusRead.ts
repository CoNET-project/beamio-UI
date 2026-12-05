/**
 * The page's full read of the local decrypted corpus (a reviewed blocker).
 *
 * The bridge no longer reads the whole history after each load (that was the replay). A load delivers only the entries it
 * downloaded and decrypted, so the chats are rebuilt from the full corpus once, in these cases:
 * - the account and its signing key are present, and the worker client is ready (mount with a key, restore, re-import, or a new client);
 * - the key arrives later (a mount without a key does not lose the read: it is deferred until the key is there);
 * - the account changes (a re-import or a restore on the same device, with or without a page reload).
 *
 * rules:
 * - the read runs only while the active worker client is bound to the current account (historyClientBinding.ts). A client bound to
 *   another account (an old client that was not stopped) reads nothing; the read waits for a client that is bound to the account (a new
 *   client gives a new epoch, which triggers the sync again). Nothing is counted as done in that case.
 * - the account is the one the page uses for its owner (accountEoaFor), passed in by the App. It is compared in lower case.
 * - a failed read is retried at most CORPUS_READ_MAX_ATTEMPTS times per account and client. A profile update, or a key that comes and
 *   goes, does not start the attempts again: only a new account or a new client does.
 * - the seen set of merged entries is cleared (onReset) only when the account goes empty or changes. A key that is briefly missing
 *   for the same account does not clear it, so entries the user deleted in this session are not merged back.
 * - a result is applied only while the account is still the current one (isCurrent), and only if it was read for that account.
 * - the read is done only when the history is whole AND merged: `apply` says whether every entry is in the page's conversations, and
 *   `loadOutcome` says whether the client's full history load was complete, in the shell and in the browser. Anything else is not done.
 *   A read that merged while the load has not answered ('unknown', browser) waits for the load's outcome: it counts no attempt and sets
 *   no timer; a complete load reads again, and a failed load ('incomplete', e.g. the SDK's IO timeout) shows 'error' at once. Only real
 *   failures count toward the browser's three attempts. When the load failed, or
 *   the retries are used up without both, the status is 'error' (not an empty history); retry(), a load that completes, or the page
 *   getting its account record starts the read again. An empty read is "no history" only after a complete load. In the shell a read that
 *   failed (historyRead ok:false, or an answer that cannot be read) shows 'error' at once (J70); the retries go on behind it, and a read
 *   that answers clears it.
 *
 * The log line carries the reason and the number of entries only, never an address. SYNTHETIC values only.
 */
import { qaLine } from '@/utils/qaLog'
import type { HistoryEntry } from '@conet.project/chat-sdk'
import { canReadForAccount } from './historyClientBinding'
import type { ColdStartBackoff } from './coldStartBackoff'
import type { HistoryLoadOutcome } from './historyLoadOutcome'

/**
 * What the chat list may show: still loading; settled (the whole history is merged, or it is confirmed empty); or error (the history
 * could not be read or merged in full: it can be retried, and it is not an empty history).
 */
export type CorpusReadStatus = 'loading' | 'settled' | 'error'

/** Delay before a retry after a failed read. Engineering default, not a project decision. */
export const CORPUS_READ_RETRY_MS = 2_000
/** Attempts per account and client, including the first. Engineering default, not a project decision. */
export const CORPUS_READ_MAX_ATTEMPTS = 3

export type CorpusReadReason = 'mount' | 'key_ready' | 'account_changed' | 'worker_ready'

/** The fixed code of a rejected read (its message), or the text of anything else. */
const errorMessageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

export interface CorpusReadState {
	/** The account (accountEoaFor of the signing key). Empty when there is no account yet. */
	account: string
	/** True when the page holds the signing key for the account. */
	keyReady: boolean
	/** Counts the worker clients that have become ready. 0 means no client yet. */
	epoch: number
	/** True once the page holds the account's record, into which entries are merged. */
	pageReady?: boolean
}

export interface CorpusReadDeps {
	/**
	 * Reads the full corpus. A failure rejects with its fixed code (TABLE-history-return-format-j71-20261205-r2): history_owner_changed
	 * drops the read with no notice (the next client syncs again); any other rejection is a failed read. Called only when the client is
	 * bound to the account.
	 */
	read: () => Promise<HistoryEntry[]>
	/** Applies the entries for `account` to the page (the App's merge). Resolving false means that not every entry is in the page yet. */
	apply: (entries: HistoryEntry[], account: string) => void | Promise<boolean>
	/** Whether the client's full history load was whole. Default: 'complete' (no such signal). */
	loadOutcome?: () => HistoryLoadOutcome
	/** The account the active worker client is bound to (lower case), or null when there is no client. */
	boundAccount: () => string | null
	/** True while `account` is still the page's current account. A result for another account is not applied. Default: always true. */
	isCurrent?: (account: string) => boolean
	/** Clears the page's seen set of merged entries. Called when the account goes empty or changes. */
	onReset?: () => void
	/** Schedules a retry. Defaults to setTimeout. */
	schedule?: (fn: () => void, ms: number) => void
	/** A numbers-only log line. */
	log?: (line: string) => void
	/**
	 * Shell mode: a failed read (null) and an EMPTY read are not final while the cold-start window lasts. They are retried on this backoff
	 * (1, 2, 4, 8, 16 s, then every 16 s, until the cold-start window ends; an attempt count is not a stop condition). Used up: the read settles when the history is
	 * confirmed empty, and is an error otherwise. Without it (the browser): three attempts for real failures only; an empty read is done only after a
	 * complete load (a read answered while the load has not answered waits for the load's outcome: no attempt, no timer).
	 */
	backoff?: ColdStartBackoff
	/** Reports the status the chat list shows. Default: nothing. */
	onStatus?: (status: CorpusReadStatus) => void
	/** Delay before a retry after a failed read. Default CORPUS_READ_RETRY_MS. */
	retryMs?: number
	/** Attempts per account and client, including the first. Default CORPUS_READ_MAX_ATTEMPTS. */
	maxAttempts?: number
}

export interface CorpusReadScheduler {
	/** Called whenever the account, the key presence, the worker epoch or the profile changes. Idempotent for the same state. */
	sync(state: CorpusReadState): void
	/** The user asks again: the attempts and the window start over. */
	retry(): void
	/** The client's full history load answered. */
	loadOutcomeChanged(): void
	/** For tests and inspection. */
	state(): { doneFor: string | null; inFlight: string | null; attempts: number }
}

export function createCorpusReadScheduler(deps: CorpusReadDeps): CorpusReadScheduler {
	const schedule = deps.schedule ?? ((fn: () => void, ms: number) => void setTimeout(fn, ms))
	const retryMs = deps.retryMs ?? CORPUS_READ_RETRY_MS
	const maxAttempts = deps.maxAttempts ?? CORPUS_READ_MAX_ATTEMPTS
	const log = deps.log ?? (() => undefined)
	const isCurrent = deps.isCurrent ?? (() => true)
	const loadOutcome = deps.loadOutcome ?? ((): HistoryLoadOutcome => 'complete')

	let last: CorpusReadState | null = null
	/** QA builds only: the last not-started state that was logged, so the same state is logged once. */
	let lastNotStartedLog = ''
	let doneFor: string | null = null
	let inFlight: string | null = null
	/** The key (account and client) the attempts count for. The attempts are not reset by a key that comes and goes. */
	let attemptKey: string | null = null
	let attempts = 0
	/** The key whose retries are used up without a whole, merged history: a profile update does not start them again. */
	let gaveUp: string | null = null
	/**
	 * The key whose read merged but whose full load had not answered (browser): it waits for loadOutcomeChanged. No attempt is counted and no
	 * timer is set, and a profile update does not read again. Cleared by a restart, a new key, a run, and an empty account or client.
	 */
	let awaitingLoad: string | null = null
	/** Once 'error' is shown, a retry does not flip the list back to "loading". */
	let errorShown = false
	/** Bumped when the state no longer matches the read in flight, so a late result is dropped. */
	let gen = 0

	const reasonOf = (prev: CorpusReadState | null, next: CorpusReadState): CorpusReadReason => {
		if (!prev) return 'mount'
		if (!prev.keyReady) return 'key_ready'
		if (prev.account.toLowerCase() !== next.account) return 'account_changed'
		return 'worker_ready'
	}

	const status = (s: CorpusReadStatus): void => {
		errorShown = s === 'error'
		deps.onStatus?.(s)
	}
	/** Shell mode: how many answered reads in a row held no entries. Three of them (about 7 s on the backoff) settle the list as empty; the reads go on. */
	let emptyReads = 0
	const EMPTY_SETTLES_AFTER = 3

	/** Shell mode: the next wait on the cold-start backoff, or settle (empty) when the window is used up. */
	const retryOnBackoff = (myGen: number, why: 'failed' | 'empty' | 'incomplete'): void => {
		const step = deps.backoff!.next('historyCorpus')
		if (step.kind === 'exhausted') {
			log(`[history] corpus read settled reason=${why} attempts=${step.attempt} elapsed=${step.elapsedMs} ms: the window is used up`)
			if (process.env.REACT_APP_QA_BRIDGE_COUNTER === 'true') qaLine('[persist]', `history settled reason=${why} attempts=${step.attempt}`)
			// only a history that was read in full and holds nothing is "no history"; anything else is an error that can be retried
			if (why === 'empty' && loadOutcome() === 'complete') {
				doneFor = attemptKey
				status('settled')
			} else {
				gaveUp = attemptKey
				status('error')
			}
			return
		}
		log(`[history] corpus read ${why}: attempt ${step.attempt}, next in ${step.delayMs} ms, ${step.elapsedMs} ms since the first`)
		schedule(() => {
			if (myGen === gen && last) sync(last)
		}, step.delayMs)
	}

	const run = (account: string, key: string, reason: CorpusReadReason): void => {
		awaitingLoad = null
		const myGen = gen
		inFlight = key
		if (emptyReads < EMPTY_SETTLES_AFTER && !errorShown) status('loading')
		const failed = (): void => {
			if (myGen !== gen) return
			inFlight = null
			if (deps.backoff) {
				// J70: a read that failed (historyRead ok:false, or an answer that cannot be read) is shown at once as the list's error. It is
				// never an empty history, and it breaks the run of answered empty reads. The retries go on behind it.
				emptyReads = 0
				status('error')
				retryOnBackoff(myGen, 'failed')
				return
			}
			attempts += 1
			log(`[history] corpus read failed reason=${reason} attempt=${attempts}`)
			if (attempts < maxAttempts) {
				schedule(() => {
					if (myGen === gen && last) sync(last)
				}, retryMs)
			} else {
				status('error')
			}
		}
		// a read asked for before the load was whole may hold only part of it (shell and browser alike): a load that completes only when
		// the read answers is 'unknown' for this read, so the read is not done and is read again.
		const outcomeAtStart = loadOutcome()
		const outcomeNow = (): HistoryLoadOutcome => {
			const now = loadOutcome()
			return now === 'complete' && outcomeAtStart !== 'complete' ? 'unknown' : now
		}
		let pending: Promise<HistoryEntry[]>
		try {
			pending = deps.read()
		} catch {
			failed()
			return
		}
		pending.then((entries) => {
			if (myGen !== gen) return
			if (!entries.length && deps.backoff) {
				inFlight = null
				// an empty read from a client that has just become ready is not "no history": it is read again on the backoff
				log(`[history] corpus read reason=${reason} entries=0`)
				const outcome = outcomeNow()
				if (outcome === 'complete') {
					emptyReads += 1
					if (process.env.REACT_APP_QA_BRIDGE_COUNTER === 'true') qaLine('[persist]', `history read entries=0 empty_reads=${emptyReads}`)
					// A complete load and three empty reads: a list with no conversations is shown (a new account must not spin for the whole
					// window); the reads continue on the backoff and any rows that arrive are applied.
					if (emptyReads >= EMPTY_SETTLES_AFTER) status('settled')
				} else {
					emptyReads = 0
					if (outcome === 'incomplete') status('error')
				}
				retryOnBackoff(myGen, 'empty')
				return
			}
			emptyReads = 0
			if (process.env.REACT_APP_QA_BRIDGE_COUNTER === 'true') qaLine('[persist]', `history read entries=${entries.length}`)
			log(`[history] corpus read reason=${reason} entries=${entries.length}`)
			if (entries.length && !isCurrent(account)) {
				inFlight = null
				log(`[history] corpus read dropped reason=${reason}: the account changed`)
				return
			}
			/** The entries are in the page, or not. */
			const finish = (merged: boolean): void => {
				if (myGen !== gen) return
				inFlight = null
				const outcome = outcomeNow()
				if (merged && outcome === 'complete') {
					doneFor = key
					attempts = 0
					deps.backoff?.reset('historyCorpus')
					status('settled')
					return
				}
				log(`[history] corpus read not done merged=${merged} load=${outcome}`)
				if (!deps.backoff) {
					// browser: a read that merged while the load has not answered waits for the load's outcome (no attempt, no timer). The load
					// may have answered between the read's start and its answer (outcomeNow): then the read is made once more, at once.
					if (merged && outcome === 'unknown') {
						awaitingLoad = key
						if (loadOutcome() === 'complete') {
							awaitingLoad = null
							if (last) sync(last)
						}
						return
					}
					failed()
					return
				}
				if (outcome === 'incomplete') status('error')
				retryOnBackoff(myGen, 'incomplete')
			}
			if (!entries.length) {
				finish(true)
				return
			}
			let applied: void | Promise<boolean>
			try {
				applied = deps.apply(entries, account)
			} catch {
				finish(false)
				return
			}
			if (applied && typeof applied.then === 'function') applied.then((ok) => finish(ok !== false), () => finish(false))
			else finish(true)
		}, (error: unknown) => {
			if (myGen !== gen) return
			// J72: the client was replaced (history_owner_changed): this read is dropped with no notice; the next client's sync reads again
			if (errorMessageOf(error) === 'history_owner_changed') {
				inFlight = null
				log(`[history] corpus read dropped reason=${reason}: the worker client was replaced`)
				return
			}
			failed()
		})
	}

	const sync = (state: CorpusReadState): void => {
		const prev = last
		last = state
		const account = state.account.toLowerCase()
		if (!account) {
			if (prev?.account) deps.onReset?.()
			gen += 1
			doneFor = null
			inFlight = null
			attemptKey = null
			attempts = 0
			emptyReads = 0
			gaveUp = null
			awaitingLoad = null
			errorShown = false
			return
		}
		if (prev && prev.account.toLowerCase() !== account) {
			deps.onReset?.()
			errorShown = false
		}
		if (!state.keyReady || state.epoch <= 0) {
			// No key, or no client yet. A read in flight is dropped. A read already done for this account and client is kept: a key
			// that comes back for the same account and client does not repeat the full read. The attempts of this key are kept too.
			gen += 1
			inFlight = null
			status('loading')
			gaveUp = null
			awaitingLoad = null
			// QA builds only (REACT_APP_QA_BRIDGE_COUNTER, a build-time constant): why the full read did not start. Booleans and an integer only;
			// no address, key or content. It changes nothing else, and it is logged once per distinct state.
			if (process.env.REACT_APP_QA_BRIDGE_COUNTER === 'true') {
				const why = !state.keyReady && state.epoch <= 0 ? 'no_page_key_and_client_not_ready' : !state.keyReady ? 'no_page_key' : 'client_not_ready'
				const line = `[history] corpus read not started keyReady=${state.keyReady} epoch=${state.epoch} reason=${why}`
				if (line !== lastNotStartedLog) {
					lastNotStartedLog = line
					log(line)
					if (process.env.REACT_APP_QA_BRIDGE_COUNTER === 'true') qaLine('[persist]', `history not_started key=${state.keyReady ? 1 : 0} epoch=${state.epoch}`)
				}
			}
			return
		}
		const key = `${account}#${state.epoch}`
		// the page got its account record: what could not be merged before can be merged now
		if (prev && prev.pageReady === false && state.pageReady && key !== doneFor) {
			gaveUp = null
			attempts = 0
			deps.backoff?.reset('historyCorpus')
			if (inFlight === key) {
				gen += 1
				inFlight = null
			}
		}
		if (key === doneFor || key === inFlight || key === gaveUp || key === awaitingLoad) return
		if (inFlight !== null && inFlight !== key) {
			// A read for another key is in flight: its result is dropped.
			gen += 1
			inFlight = null
		}
		if (key !== attemptKey) {
			awaitingLoad = null
			attemptKey = key
			attempts = 0
			deps.backoff?.reset('historyCorpus')
		}
		// the attempts of this key are used up: a profile update does not start them again. (Shell mode has no count limit: its window decides.)
		if (!deps.backoff && attempts >= maxAttempts) return
		if (!canReadForAccount(deps.boundAccount(), account)) {
			// The active client is not bound to this account (an old client, or none yet). Nothing is read and nothing is counted as done;
			// the next worker epoch (a new client) syncs again.
			log(`[history] corpus read waits reason=${reasonOf(prev, state)}: the active client is not bound to the current account`)
			return
		}
		run(account, key, reasonOf(prev, state))
	}

	/** Starts the read again from the first attempt. */
	const restart = (): void => {
		gen += 1
		inFlight = null
		doneFor = null
		gaveUp = null
		awaitingLoad = null
		attempts = 0
		emptyReads = 0
		deps.backoff?.reset('historyCorpus')
		if (last) sync(last)
	}

	return {
		sync,
		retry() {
			errorShown = false
			status('loading')
			restart()
		},
		loadOutcomeChanged() {
			if (!last) return
			const outcome = loadOutcome()
			if (outcome === 'complete') {
				// PM 2026-12-05 (J66 item 4): a read in flight notes the outcome itself before it answers (nativeConetChatTransport.read → noteOutcome).
				// Restarting on that echo started a new read at once, which noted the outcome again: an unbounded loop of historyRead requests. The read
				// in flight decides (finish: not done when the load was not whole when it started, and then the bounded backoff retries it).
				if (doneFor === null && inFlight === null) restart()
				return
			}
			if (outcome !== 'incomplete') return
			status('error')
			// a read that was done on an earlier load is not the whole history any more: the next complete load reads again
			if (doneFor !== null) {
				gaveUp = doneFor
				doneFor = null
			}
		},
		state: () => ({ doneFor, inFlight, attempts }),
	}
}
