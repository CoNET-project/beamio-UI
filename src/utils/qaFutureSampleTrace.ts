/**
 * Volatile QA-only trace for future ordinary-browser JS SDK samples.
 * It has no storage, network, Worker, native bridge, timer, or console dependency.
 */
export const QA_FUTURE_SAMPLE_TRACE = process.env.REACT_APP_QA_FUTURE_SAMPLE_TRACE === 'true'

export type QaSampleStage =
	| 'chat_init_attempt'
	| 'startup_snapshot'
	| 'profile_key'
	| 'own_fast_read'
	| 'own_record'
	| 'own_private_blob'
	| 'restore_classification'
	| 'first_open_policy'
	| 'first_open_worker'
	| 'chat_retry'
	| 'chat_init_terminal'
	| 'route_selection'
	| 'listener_selector'
	| 'listener_factory'
	| 'listener_worker'
	| 'listener_ready'
	| 'listener_listening'
	| 'sdk_factory'
	| 'worker_create'
	| 'worker_ready'
	| 'send_callsite'
	| 'send_result'
	| 'entry_post'
	| 'entry_parser'
	| 'receiver_sdk_event'
	| 'ipfs_fixed'

export type QaSampleStatus =
	| 'initial'
	| 'auto_retry'
	| 'unknown_trigger'
	| 'memory_loaded'
	| 'provisioned_loaded'
	| 'storage_loaded'
	| 'storage_unavailable_or_empty'
	| 'profile_missing'
	| 'profile_key_valid'
	| 'profile_key_invalid'
	| 'pgp_complete'
	| 'pgp_incomplete'
	| 'identity_binding_unknown'
	| 'keys_with_private'
	| 'public_only'
	| 'no_result'
	| 'record'
	| 'empty'
	| 'read_error'
	| 'blob_ok'
	| 'blob_missing'
	| 'blob_locked'
	| 'blob_error'
	| 'blob_undecryptable'
	| 'restore_ok'
	| 'new_account'
	| 'restore_failure'
	| 'restore_read_error'
	| 'eligible'
	| 'blocked'
	| 'not_entered'
	| 'first_open_ready'
	| 'first_open_pending'
	| 'first_open_unknown'
	| 'first_open_restore_failed'
	| 'first_open_registering'
	| 'first_open_error'
	| 'first_open_no_answer'
	| 'already_active'
	| 'scheduled'
	| 'timer_already_pending'
	| 'timer_pending_existing'
	| 'executed'
	| 'retry_scheduled'
	| 'retry_pending_existing'
	| 'restore_blocked'
	| 'listener_started'
	| 'listener_not_started'
	| 'skipped'
	| 'unknown_terminal'
	| 'native'
	| 'unresolved'
	| 'factory_failed'
	| 'factory_returned'
	| 'factory_entered'
	| 'worker_created'
	| 'worker_ready'
	| 'worker_not_ready'
	| 'not_entered'
	| 'browser_js'
	| 'created'
	| 'ready_same_generation'
	| 'stale_generation'
	| 'unknown'
	| 'listening'
	| 'stopped'
	| 'started'
	| 'bound_stored'
	| 'bound_duplicate'
	| 'legacy_empty'
	| 'rejected'
	| 'http_failure'
	| 'no_response'
	| 'wallet_changed'
	| 'unattributed_line'

export type QaSampleEvent = Readonly<{
	alias: string | 'unknown'
	stage: QaSampleStage
	status: QaSampleStatus
	/** Local ordinals only. They are never SDK/network request IDs or queue tokens. */
	generation?: number
	attempt?: number
	request?: number
	/** Local Chat-init sequence only; unrelated to a message send attempt. */
	initAttempt?: number
	retryOf?: number
	causeStage?: QaSampleStage
}>

export type QaSampleGeneration = Readonly<{ ordinal: number; epoch: number }>
export type QaSampleAttempt = number & { readonly __qaSampleAttempt: unique symbol }
export type QaChatInitAttempt = number & { readonly __qaChatInitAttempt: unique symbol }
export type QaChatInitRetryLink = Readonly<{ attempt: QaChatInitAttempt; epoch: number; scopeToken: object }>
export type QaSampleRequest = {
	readonly attempt: QaSampleAttempt
	readonly request: number
	readonly generation: QaSampleGeneration
	readonly epoch: number
	readonly readyAtStart: boolean
	readonly aliasTask: Promise<string | null>
	finished: boolean
}

export type QaSamplePairVerdict = 'MATCH' | 'MISMATCH' | 'UNKNOWN'
export type QaSampleKeyImport = 'READY' | 'UNKNOWN'

type MutableEvent = {
	alias: string | 'unknown'
	stage: QaSampleStage
	status: QaSampleStatus
	generation?: number
	attempt?: number
	request?: number
	initAttempt?: number
	retryOf?: number
	causeStage?: QaSampleStage
	epoch: number
}
type AttemptContext = {
	readonly generation: QaSampleGeneration
	readonly epoch: number
	readonly aliasTask: Promise<string | null>
	requestCount: number
	acceptedStatus?: 'bound_stored' | 'bound_duplicate' | 'legacy_empty'
	finished: boolean
}
type QaSampleApi = {
	snapshot(): readonly QaSampleEvent[]
	clear(): void
}
type ChatInitContext = {
	readonly epoch: number
	attemptEvent?: MutableEvent
	retryCandidate?: QaChatInitRetryLink
	retryOf?: number
	scopeToken?: object
	retryScheduled?: boolean
	lastObservedStage?: QaSampleStage
	terminalEvent?: MutableEvent
	finished: boolean
}

let records: MutableEvent[] | undefined
let attempts: Map<number, AttemptContext> | undefined
let chatInitAttempts: Map<number, ChatInitContext> | undefined
let caseKey: CryptoKey | undefined
let caseEpoch = 0
let listenerOrdinal = 0
let currentGeneration: QaSampleGeneration | undefined
let currentListenerReady = false
let attemptOrdinal = 0
let requestOrdinal = 0
let chatInitOrdinal = 0
let workerCounts: WeakMap<QaSampleGeneration, number> | undefined
let listenerWorkers: WeakMap<QaSampleGeneration, object> | undefined
let listenerClients: WeakMap<QaSampleGeneration, object> | undefined
let profileScopeTokens: WeakMap<object, object> | undefined
let pendingChatInitRetry: number | undefined

const MAX_EVENTS = 256
const MAX_CHAT_INIT_CONTEXTS = MAX_EVENTS
const UNKNOWN_ALIAS = 'unknown' as const
const DOMAIN = 'beamio-pwa-future-sample-v1\u0000'
const PAIR_DOMAIN = 'beamio-pwa-case-key-pair-v1\u0000'
const PAIR_TTL_MS = 120_000
const PAIR_TAG_BYTES = 16
const MAX_USED_PAIR_NONCES = 128

type ActivePairChallenge = {
	readonly nonceHex: string
	readonly epoch: number
	readonly expiresAt: number
}
type PendingPairNonce = Readonly<{ expiresAt: number; epoch: number; revision: number; reservation: object }>
let activePairChallenge: ActivePairChallenge | undefined
const usedPairNonces = new Map<string, number>()
const pendingPairNonces = new Map<string, PendingPairNonce>()
let pairChallengeRevision = 0

function prunePairNonces(now: number): void {
	for (const [nonce, expiresAt] of usedPairNonces) if (expiresAt <= now) usedPairNonces.delete(nonce)
	for (const [nonce, pending] of pendingPairNonces) if (pending.expiresAt <= now) pendingPairNonces.delete(nonce)
}

const bytesToHex = (bytes: Uint8Array): string => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')

function isSafeCandidateId(candidateId: string): boolean {
	return /^[a-zA-Z0-9._:-]{1,80}$/.test(candidateId)
}

function safePairOrigin(origin: string): boolean {
	try {
		const url = new URL(origin)
		return url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.port !== '' && url.origin === origin && !url.username && !url.password
	} catch {
		return false
	}
}

function pairPayload(candidateId: string, origin: string, issuedAtSeconds: number, nonceHex: string): Uint8Array {
	return new TextEncoder().encode(`${PAIR_DOMAIN}${candidateId}\n${origin}\n${issuedAtSeconds}\n${nonceHex}`)
}

function state(): { records: MutableEvent[]; attempts: Map<number, AttemptContext>; chatInitAttempts: Map<number, ChatInitContext> } | null {
	if (!QA_FUTURE_SAMPLE_TRACE) return null
	try {
		records ??= []
		attempts ??= new Map()
		chatInitAttempts ??= new Map()
		workerCounts ??= new WeakMap()
		listenerWorkers ??= new WeakMap()
		listenerClients ??= new WeakMap()
		profileScopeTokens ??= new WeakMap()
		return { records, attempts, chatInitAttempts }
	} catch {
		return null
	}
}

function isCurrentCase(generation: QaSampleGeneration): boolean {
	return generation.epoch === caseEpoch
}

function hmacAlias(id: string | undefined, epoch: number): Promise<string | null> {
	if (!QA_FUTURE_SAMPLE_TRACE || !id || !caseKey || epoch !== caseEpoch) return Promise.resolve(null)
	const key = caseKey
	let bytes: Uint8Array | undefined
	try {
		bytes = new TextEncoder().encode(DOMAIN + id)
		return crypto.subtle.sign('HMAC', key, bytes).then((signature) => {
			if (epoch !== caseEpoch) return null
			return Array.from(new Uint8Array(signature), (b) => b.toString(16).padStart(2, '0')).join('')
		}).catch(() => null).finally(() => { bytes?.fill(0) })
	} catch {
		bytes?.fill(0)
		return Promise.resolve(null)
	}
}

function append(
	stage: QaSampleStage,
	status: QaSampleStatus,
	input?: { epoch?: number; id?: string; aliasTask?: Promise<string | null>; generation?: number; attempt?: number; request?: number; initAttempt?: number; retryOf?: number; causeStage?: QaSampleStage },
): MutableEvent | undefined {
	const s = state()
	const epoch = input?.epoch ?? caseEpoch
	if (!s || epoch !== caseEpoch) return undefined
	try {
		const event: MutableEvent = {
			alias: UNKNOWN_ALIAS,
			stage,
			status,
			epoch,
			...(Number.isSafeInteger(input?.generation) ? { generation: input!.generation } : {}),
			...(Number.isSafeInteger(input?.attempt) ? { attempt: input!.attempt } : {}),
			...(Number.isSafeInteger(input?.request) ? { request: input!.request } : {}),
			...(Number.isSafeInteger(input?.initAttempt) ? { initAttempt: input!.initAttempt } : {}),
			...(Number.isSafeInteger(input?.retryOf) ? { retryOf: input!.retryOf } : {}),
			...(input?.causeStage ? { causeStage: input.causeStage } : {}),
		}
		s.records.push(event)
		if (s.records.length > MAX_EVENTS) {
			s.records.splice(0, s.records.length - MAX_EVENTS)
			const pendingAttempt = pendingChatInitRetry as QaChatInitAttempt | undefined
			if (pendingAttempt !== undefined && !hasLiveRetryEvidence(pendingAttempt)) {
				const stale = chatInitAttempts?.get(pendingAttempt)
				if (stale) {
					stale.retryScheduled = false
					if (stale.terminalEvent && (stale.terminalEvent.status === 'retry_scheduled' || stale.terminalEvent.status === 'retry_pending_existing')) stale.terminalEvent.status = 'unknown_terminal'
				}
				pendingChatInitRetry = undefined
				pruneChatInitAttempts()
			}
		}
		if (input?.aliasTask) {
			void input.aliasTask.then((alias) => {
				if (epoch === caseEpoch && alias && s.records.includes(event)) event.alias = alias
			}).catch(() => undefined)
		}
		return event
	} catch {
		return undefined
	}
}

function getProfileScopeToken(scope: object): object {
	profileScopeTokens ??= new WeakMap()
	let token = profileScopeTokens.get(scope)
	if (!token) {
		token = Object.freeze({})
		profileScopeTokens.set(scope, token)
	}
	return token
}

function hasLiveRetryEvidence(attempt: QaChatInitAttempt): boolean {
	const current = records ?? []
	const hasParentAttempt = current.some((event) => event.epoch === caseEpoch && event.initAttempt === attempt && event.stage === 'chat_init_attempt')
	const hasSchedule = current.some((event) => event.epoch === caseEpoch && event.initAttempt === attempt && event.stage === 'chat_retry' && (event.status === 'scheduled' || event.status === 'timer_already_pending'))
	return hasParentAttempt && hasSchedule
}

function retryLinkIsLive(link: QaChatInitRetryLink): boolean {
	const parent = chatInitAttempts?.get(link.attempt)
	return link.epoch === caseEpoch && parent?.epoch === caseEpoch && parent.retryScheduled === true && parent.scopeToken === link.scopeToken && hasLiveRetryEvidence(link.attempt)
}

function pruneChatInitAttempts(): void {
	if (!chatInitAttempts) return
	for (const [id, context] of chatInitAttempts) {
		if (context.finished && id !== pendingChatInitRetry) chatInitAttempts.delete(id)
	}
	while (chatInitAttempts.size > MAX_CHAT_INIT_CONTEXTS) {
		const oldest = chatInitAttempts.keys().next().value as number | undefined
		if (oldest === undefined || oldest === pendingChatInitRetry) break
		chatInitAttempts.delete(oldest)
	}
}

export function qaSampleChatInitRetryLink(attempt: QaChatInitAttempt | undefined): QaChatInitRetryLink | undefined {
	if (!QA_FUTURE_SAMPLE_TRACE || attempt === undefined) return undefined
	try {
		const context = chatInitAttempts?.get(attempt)
		if (!context?.scopeToken || !context.retryScheduled || context.epoch !== caseEpoch || !hasLiveRetryEvidence(attempt)) return undefined
		const link = Object.freeze({ attempt, epoch: context.epoch, scopeToken: context.scopeToken })
		pendingChatInitRetry = attempt
		return link
	} catch { return undefined }
}

export function qaSampleChatInitRetryLinkIsLive(link: QaChatInitRetryLink | undefined): boolean {
	if (!QA_FUTURE_SAMPLE_TRACE || !link) return false
	try { return pendingChatInitRetry === link.attempt && retryLinkIsLive(link) } catch { return false }
}

export function qaSampleClearPendingChatInitRetry(link?: QaChatInitRetryLink): void {
	if (!QA_FUTURE_SAMPLE_TRACE) return
	try {
		if (!link || pendingChatInitRetry === link.attempt) {
			const attempt = link?.attempt ?? pendingChatInitRetry
			if (attempt !== undefined) {
				const context = chatInitAttempts?.get(attempt)
				if (context) {
					context.retryScheduled = false
					for (const event of records ?? []) {
						if (event.epoch === caseEpoch && event.initAttempt === attempt && event.stage === 'chat_retry' && (event.status === 'scheduled' || event.status === 'timer_already_pending')) event.status = 'unknown'
					}
					if (context.terminalEvent && (context.terminalEvent.status === 'retry_scheduled' || context.terminalEvent.status === 'retry_pending_existing')) context.terminalEvent.status = 'unknown_terminal'
				}
			}
			pendingChatInitRetry = undefined
		}
		pruneChatInitAttempts()
	} catch { /* diagnostics only */ }
}

export function qaSampleBeginChatInit(trigger: 'initial' | 'auto_retry' | 'unknown_trigger', retryLink?: QaChatInitRetryLink): QaChatInitAttempt | undefined {
	if (!QA_FUTURE_SAMPLE_TRACE || !caseKey) return undefined
	try {
		const s = state()
		if (!s) return undefined
		pruneChatInitAttempts()
		if (s.chatInitAttempts.size >= MAX_CHAT_INIT_CONTEXTS) return undefined
		const id = ++chatInitOrdinal as QaChatInitAttempt
		const validRetryCandidate = retryLink && pendingChatInitRetry === retryLink.attempt && retryLinkIsLive(retryLink) ? retryLink : undefined
		const context: ChatInitContext = { epoch: caseEpoch, ...(validRetryCandidate ? { retryCandidate: validRetryCandidate } : {}), finished: false }
		s.chatInitAttempts.set(id, context)
		context.attemptEvent = append('chat_init_attempt', trigger, { epoch: caseEpoch, initAttempt: id })
		append('startup_snapshot', 'unknown_trigger', { epoch: caseEpoch, initAttempt: id })
		if (trigger === 'auto_retry' && !validRetryCandidate) append('chat_retry', 'unknown', { epoch: caseEpoch, initAttempt: id })
		return id
	} catch { return undefined }
}

/** Binds a start to the profile object already selected by product code; only an in-memory token is retained. */
export function qaSampleBindChatInitScope(attempt: QaChatInitAttempt | undefined, scope: object | undefined): void {
	if (!QA_FUTURE_SAMPLE_TRACE || attempt === undefined || !scope) return
	try {
		const context = chatInitAttempts?.get(attempt)
		if (!context || context.epoch !== caseEpoch || context.finished) return
		context.scopeToken = getProfileScopeToken(scope)
		const candidate = context.retryCandidate
		if (!candidate) return
		if (retryLinkIsLive(candidate) && candidate.scopeToken === context.scopeToken) {
			context.retryOf = candidate.attempt
			if (context.attemptEvent) context.attemptEvent.retryOf = candidate.attempt
			append('chat_retry', 'executed', { epoch: context.epoch, initAttempt: attempt, retryOf: candidate.attempt })
		} else {
			append('chat_retry', 'unknown', { epoch: context.epoch, initAttempt: attempt })
		}
		context.retryCandidate = undefined
		if (pendingChatInitRetry === candidate.attempt) pendingChatInitRetry = undefined
		pruneChatInitAttempts()
	} catch { /* diagnostics never affect startup */ }
}

export function qaSampleChatInitStage(attempt: QaChatInitAttempt | undefined, stage: QaSampleStage, status: QaSampleStatus, causeStage?: QaSampleStage): void {
	if (!QA_FUTURE_SAMPLE_TRACE || attempt === undefined) return
	try {
		const s = state()
		const context = s?.chatInitAttempts.get(attempt)
		if (!context || context.epoch !== caseEpoch || context.finished) return
		if (stage !== 'chat_retry') context.lastObservedStage = stage
		if (stage === 'chat_retry' && (status === 'scheduled' || status === 'timer_already_pending')) context.retryScheduled = true
		append(stage, status, { epoch: context.epoch, initAttempt: attempt, ...(context.retryOf !== undefined ? { retryOf: context.retryOf } : {}), ...(causeStage ? { causeStage } : {}) })
	} catch { /* diagnostics never affect startup */ }
}

export function qaSampleFinishChatInit(attempt: QaChatInitAttempt | undefined, status: QaSampleStatus, causeStage?: QaSampleStage): void {
	if (!QA_FUTURE_SAMPLE_TRACE || attempt === undefined) return
	try {
		const s = state()
		const context = s?.chatInitAttempts.get(attempt)
		if (!context || context.epoch !== caseEpoch || context.finished) return
		context.finished = true
		// A ready/listening event is historical evidence only. The caller cannot atomically
		// re-check the current Worker owner/generation at terminal submission, so never
		// promote that sticky observation into a listener_started terminal.
		const finalStatus = status === 'listener_started' ? 'unknown_terminal' : status
		context.terminalEvent = append('chat_init_terminal', finalStatus, { epoch: context.epoch, initAttempt: attempt, ...(context.retryOf !== undefined ? { retryOf: context.retryOf } : {}), ...((causeStage ?? context.lastObservedStage) ? { causeStage: causeStage ?? context.lastObservedStage } : {}) })
		if (context.retryCandidate && pendingChatInitRetry === context.retryCandidate.attempt) pendingChatInitRetry = undefined
		pruneChatInitAttempts()
	} catch { /* diagnostics never affect startup */ }
}

/** Only called after the selector has chosen the ordinary browser JS SDK branch. */
export function qaSampleSelectBrowserListener(): QaSampleGeneration | undefined {
	if (!QA_FUTURE_SAMPLE_TRACE || !caseKey) return undefined
	try {
		const generation = Object.freeze({ ordinal: ++listenerOrdinal, epoch: caseEpoch })
		currentGeneration = generation
		currentListenerReady = false
		workerCounts?.set(generation, 0)
		append('listener_selector', 'browser_js', { epoch: generation.epoch, generation: generation.ordinal })
		return generation
	} catch {
		return undefined
	}
}

export function qaSampleSdkFactory(generation: QaSampleGeneration | undefined, succeeded: boolean, client?: object): void {
	if (!QA_FUTURE_SAMPLE_TRACE || !generation || !isCurrentCase(generation)) return
	try {
		if (succeeded && client) listenerClients?.set(generation, client)
		append('sdk_factory', generation === currentGeneration && succeeded && !!client ? 'created' : 'unknown', { epoch: generation.epoch, generation: generation.ordinal })
	} catch { /* diagnostics never affect startup */ }
}

/** Called only immediately after `new Worker` returns from this listener's SDK workerFactory. */
export function qaSampleWorkerCreated(generation: QaSampleGeneration | undefined, worker: object | undefined): void {
	if (!QA_FUTURE_SAMPLE_TRACE || !generation || !isCurrentCase(generation)) return
	try {
		const count = (workerCounts?.get(generation) ?? 0) + 1
		workerCounts?.set(generation, count)
		if (worker && count === 1) listenerWorkers?.set(generation, worker)
		if (generation === currentGeneration && count > 1) currentListenerReady = false
		append('worker_create', generation === currentGeneration && count === 1 && !!worker ? 'created' : 'unknown', { epoch: generation.epoch, generation: generation.ordinal })
	} catch { /* diagnostics never affect startup */ }
}

/** SDK `init()` resolves only after this client's sole worker answers its init handshake. */
export function qaSampleWorkerReady(generation: QaSampleGeneration | undefined, worker: object | undefined, client: object | undefined, accepted: boolean): boolean {
	if (!QA_FUTURE_SAMPLE_TRACE || !generation || !isCurrentCase(generation)) return false
	try {
		const isCurrent = generation === currentGeneration
		const exactInstances = !!worker && !!client && listenerWorkers?.get(generation) === worker && listenerClients?.get(generation) === client
		const uniqueCurrentWorker = isCurrent && exactInstances && accepted && workerCounts?.get(generation) === 1
		if (isCurrent) currentListenerReady = uniqueCurrentWorker
		append('worker_ready', uniqueCurrentWorker ? 'ready_same_generation' : isCurrent ? 'unknown' : 'stale_generation', { epoch: generation.epoch, generation: generation.ordinal })
		return uniqueCurrentWorker
	} catch { /* diagnostics never affect startup */ }
	return false
}

export function qaSampleListenerListening(generation: QaSampleGeneration | undefined, worker: object | undefined, client: object | undefined, accepted: boolean): boolean {
	if (!QA_FUTURE_SAMPLE_TRACE || !generation || !isCurrentCase(generation)) return false
	try {
		const exactInstances = !!worker && !!client && listenerWorkers?.get(generation) === worker && listenerClients?.get(generation) === client
		const listeningAccepted = generation === currentGeneration && currentListenerReady && exactInstances && accepted
		append('listener_listening', listeningAccepted ? 'listening' : 'unknown', { epoch: generation.epoch, generation: generation.ordinal })
		return listeningAccepted
	} catch { /* diagnostics never affect startup */ }
	return false
}

export function qaSampleStopListener(generation?: QaSampleGeneration): void {
	if (!QA_FUTURE_SAMPLE_TRACE) return
	try {
		const target = generation ?? currentGeneration
		if (!target || !isCurrentCase(target)) return
		append('listener_selector', 'stopped', { epoch: target.epoch, generation: target.ordinal })
		if (target === currentGeneration) {
			currentGeneration = undefined
			currentListenerReady = false
		}
	} catch { /* diagnostics never affect lifecycle */ }
}

/** Opened only in sendMessage's ordinary-browser branch, after its native early return. */
export function qaSampleBeginAttempt(sendId: string | undefined): QaSampleAttempt | undefined {
	if (!QA_FUTURE_SAMPLE_TRACE || !sendId || !caseKey || !currentGeneration || !currentListenerReady) return undefined
	try {
		const s = state()
		if (!s) return undefined
		const attempt = ++attemptOrdinal as QaSampleAttempt
		const epoch = caseEpoch
		const aliasTask = hmacAlias(sendId, epoch)
		s.attempts.set(attempt, { generation: currentGeneration, epoch, aliasTask, requestCount: 0, finished: false })
		append('send_callsite', 'started', { epoch, aliasTask, generation: currentGeneration.ordinal, attempt })
		append('ipfs_fixed', 'unknown', { epoch, aliasTask, generation: currentGeneration.ordinal, attempt })
		return attempt
	} catch {
		return undefined
	}
}

/** Captures one actual browser entry POST using the attempt's immutable key/generation. */
export function qaSampleEntryPostStart(attempt: QaSampleAttempt | undefined): QaSampleRequest | undefined {
	if (!QA_FUTURE_SAMPLE_TRACE || attempt === undefined) return undefined
	try {
		const s = state()
		const context = s?.attempts.get(attempt)
		if (!s || !context || context.finished || context.epoch !== caseEpoch) return undefined
		context.requestCount += 1
		const readyAtStart = context.generation === currentGeneration && currentListenerReady
		const request: QaSampleRequest = {
			attempt,
			request: ++requestOrdinal,
			generation: context.generation,
			epoch: context.epoch,
			readyAtStart,
			aliasTask: context.aliasTask,
			finished: false,
		}
		append('entry_post', readyAtStart ? 'started' : 'unknown', { epoch: context.epoch, aliasTask: context.aliasTask, generation: context.generation.ordinal, attempt, request: request.request })
		return request
	} catch {
		return undefined
	}
}

export function qaSampleEntryPostFinish(
	request: QaSampleRequest | undefined,
	verdict: 'bound_stored' | 'bound_duplicate' | 'legacy_empty' | 'rejected' | 'http_failure' | 'no_response' | 'wallet_changed' | 'unknown',
): void {
	if (!QA_FUTURE_SAMPLE_TRACE || !request) return
	try {
		if (request.finished) return
		request.finished = true
		const s = state()
		const context = s?.attempts.get(request.attempt)
		if (!s || !context || request.epoch !== caseEpoch || context.epoch !== request.epoch) return
		const sameGeneration = request.readyAtStart && request.generation === currentGeneration && currentListenerReady
		const status = sameGeneration ? verdict : 'unknown'
		append('entry_parser', status, { epoch: request.epoch, aliasTask: request.aliasTask, generation: request.generation.ordinal, attempt: request.attempt, request: request.request })
		if (sameGeneration && (status === 'bound_stored' || status === 'bound_duplicate' || status === 'legacy_empty')) context.acceptedStatus = status
	} catch { /* diagnostics never affect a send result */ }
}

/** Finalizes every opened JS-only attempt; only a same-generation accepted parser stays positive. */
export function qaSampleFinishAttempt(attempt: QaSampleAttempt | undefined): void {
	if (!QA_FUTURE_SAMPLE_TRACE || attempt === undefined) return
	try {
		const s = state()
		const context = s?.attempts.get(attempt)
		if (!s || !context || context.finished) return
		context.finished = true
		const sameGeneration = context.epoch === caseEpoch && context.generation === currentGeneration && currentListenerReady
		const status = sameGeneration && context.requestCount > 0 && context.acceptedStatus ? context.acceptedStatus : 'unknown'
		append('send_result', status, { epoch: context.epoch, aliasTask: context.aliasTask, generation: context.generation.ordinal, attempt })
		s.attempts.delete(attempt)
	} catch { /* diagnostics never affect a send result */ }
}

/** Transport-level listener observation only; intentionally carries no message/row identity. */
export function qaSampleReceiverSdkEvent(generation: QaSampleGeneration | undefined, received: boolean): void {
	if (!QA_FUTURE_SAMPLE_TRACE || !generation || !isCurrentCase(generation)) return
	try {
		const attributableListener = generation === currentGeneration && currentListenerReady
		append('receiver_sdk_event', attributableListener && received ? 'unattributed_line' : 'unknown', { epoch: generation.epoch, generation: generation.ordinal })
	} catch { /* diagnostics never affect receive */ }
}

/** Internal setup entry only; never attach key input to the public window diagnostics object. */
export async function qaSampleImportCaseKeyBytes(inputBytes: Uint8Array): Promise<QaSampleKeyImport> {
	if (!QA_FUTURE_SAMPLE_TRACE) {
		try { inputBytes.fill(0) } catch { /* best effort for caller-owned bytes */ }
		return 'UNKNOWN'
	}
	const epoch = invalidateCase()
	let importBytes: Uint8Array | undefined
	try {
		if (!(inputBytes instanceof Uint8Array) || inputBytes.byteLength !== 32) return 'UNKNOWN'
		importBytes = inputBytes.slice()
		const imported = await crypto.subtle.importKey('raw', importBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
		if (epoch !== caseEpoch) return 'UNKNOWN'
		caseKey = imported
		return 'READY'
	} catch {
		return 'UNKNOWN'
	} finally {
		try { inputBytes.fill(0) } catch { /* caller-owned bytes are best-effort cleared */ }
		importBytes?.fill(0)
	}
}

/** Generates one short-lived, non-secret challenge for manual transfer between the two reviewed QA profiles. */
export async function qaSampleCreatePairChallenge(candidateId: string, origin: string, now = Date.now(), clock: () => number = Date.now): Promise<string | null> {
	if (!QA_FUTURE_SAMPLE_TRACE || !caseKey || !isSafeCandidateId(candidateId) || !safePairOrigin(origin) || !Number.isFinite(now)) return null
	if (activePairChallenge && activePairChallenge.epoch === caseEpoch && now < activePairChallenge.expiresAt) return null
	activePairChallenge = undefined
	const epoch = caseEpoch
	const key = caseKey
	const revision = ++pairChallengeRevision
	const issuedAtSeconds = Math.floor(now / 1000)
	const expiresAt = (issuedAtSeconds * 1000) + PAIR_TTL_MS
	let nonce: Uint8Array | undefined
	let payload: Uint8Array | undefined
	let signatureBytes: Uint8Array | undefined
	try {
		nonce = crypto.getRandomValues(new Uint8Array(16))
		const nonceHex = bytesToHex(nonce)
		payload = pairPayload(candidateId, origin, issuedAtSeconds, nonceHex)
		const signature = await crypto.subtle.sign('HMAC', key, payload)
		if (epoch !== caseEpoch || key !== caseKey || revision !== pairChallengeRevision || !Number.isFinite(clock()) || clock() >= expiresAt) return null
		signatureBytes = new Uint8Array(signature)
		const challenge = `v1.${issuedAtSeconds.toString(36)}.${nonceHex}.${bytesToHex(signatureBytes.slice(0, PAIR_TAG_BYTES))}`
		activePairChallenge = { nonceHex, epoch, expiresAt }
		return challenge
	} catch {
		return null
	} finally {
		nonce?.fill(0)
		payload?.fill(0)
		signatureBytes?.fill(0)
	}
}

/** Verifies and consumes a single transferred challenge; only a fixed enum is returned. */
export async function qaSampleVerifyPairChallenge(candidateId: string, origin: string, challenge: string, now = Date.now(), clock: () => number = Date.now): Promise<QaSamplePairVerdict> {
	if (!QA_FUTURE_SAMPLE_TRACE || !caseKey || !isSafeCandidateId(candidateId) || !safePairOrigin(origin) || typeof challenge !== 'string' || !Number.isFinite(now)) return 'UNKNOWN'
	const match = /^v1\.([0-9a-z]{1,8})\.([0-9a-f]{32})\.([0-9a-f]{32})$/.exec(challenge)
	if (!match) return 'UNKNOWN'
	const issuedAtSeconds = Number.parseInt(match[1], 36)
	const nonceHex = match[2]
	const expectedTag = match[3]
	if (!Number.isSafeInteger(issuedAtSeconds)) return 'UNKNOWN'
	const issuedAtMs = issuedAtSeconds * 1000
	const expiresAt = issuedAtMs + PAIR_TTL_MS
	if (issuedAtMs > now || now >= expiresAt) return 'UNKNOWN'
	prunePairNonces(now)
	if (usedPairNonces.has(nonceHex) || pendingPairNonces.has(nonceHex)) return 'UNKNOWN'
	if (usedPairNonces.size + pendingPairNonces.size >= MAX_USED_PAIR_NONCES) return 'UNKNOWN'
	const epoch = caseEpoch
	const key = caseKey
	const revision = pairChallengeRevision
	const reservation = Object.freeze({})
	pendingPairNonces.set(nonceHex, { expiresAt, epoch, revision, reservation })
	let payload: Uint8Array | undefined
	let signatureBytes: Uint8Array | undefined
	let expectedBytes: Uint8Array | undefined
	try {
		payload = pairPayload(candidateId, origin, issuedAtSeconds, nonceHex)
		const signature = await crypto.subtle.sign('HMAC', key, payload)
		const completedAt = clock()
		if (epoch !== caseEpoch || key !== caseKey || revision !== pairChallengeRevision || !Number.isFinite(completedAt) || completedAt < issuedAtMs || completedAt >= expiresAt) return 'UNKNOWN'
		signatureBytes = new Uint8Array(signature).slice(0, PAIR_TAG_BYTES)
		expectedBytes = new Uint8Array(PAIR_TAG_BYTES)
		for (let i = 0; i < PAIR_TAG_BYTES; i += 1) expectedBytes[i] = Number.parseInt(expectedTag.slice(i * 2, i * 2 + 2), 16)
		let difference = 0
		for (let i = 0; i < PAIR_TAG_BYTES; i += 1) difference |= signatureBytes[i] ^ expectedBytes[i]
		return difference === 0 ? 'MATCH' : 'MISMATCH'
	} catch {
		return 'UNKNOWN'
	} finally {
		payload?.fill(0)
		signatureBytes?.fill(0)
		expectedBytes?.fill(0)
		const pending = pendingPairNonces.get(nonceHex)
		if (pending?.reservation === reservation) {
			pendingPairNonces.delete(nonceHex)
			const completedAt = clock()
			if (Number.isFinite(completedAt) && completedAt < expiresAt) usedPairNonces.set(nonceHex, expiresAt)
		}
	}
}

/** Removes a locally displayed/issued challenge without ending the case key. */
export function qaSampleClearPairChallenge(): void {
	pairChallengeRevision += 1
	activePairChallenge = undefined
}

/** A gate may clear only its own still-live challenge when its short expiry elapses. */
export function qaSampleExpirePairChallenge(epoch: number, now = Date.now()): boolean {
	if (!activePairChallenge || activePairChallenge.epoch !== epoch || activePairChallenge.epoch !== caseEpoch) return false
	if (now < activePairChallenge.expiresAt) return false
	activePairChallenge = undefined
	pairChallengeRevision += 1
	return true
}

/** Used only by the QA setup gate to re-check a case after an asynchronous chunk load. */
export function qaSampleCaseEpoch(): number | undefined {
	return QA_FUTURE_SAMPLE_TRACE && caseKey ? caseEpoch : undefined
}

function snapshot(): readonly QaSampleEvent[] {
	if (!QA_FUTURE_SAMPLE_TRACE) return []
	try {
		const current = records ?? []
		const attemptsWithInit = new Set<number>()
		const attemptsWithSchedule = new Set<number>()
		for (const event of current) {
			if (event.epoch !== caseEpoch || event.initAttempt === undefined) continue
			if (event.stage === 'chat_init_attempt') attemptsWithInit.add(event.initAttempt)
			if (event.stage === 'chat_retry' && (event.status === 'scheduled' || event.status === 'timer_already_pending')) attemptsWithSchedule.add(event.initAttempt)
		}
		const provenRetryParents = new Set<number>()
		for (const attempt of attemptsWithInit) if (attemptsWithSchedule.has(attempt)) provenRetryParents.add(attempt)
		return current.map((event) => {
			const retryParentProven = event.retryOf === undefined || provenRetryParents.has(event.retryOf)
			const status = !retryParentProven && event.stage === 'chat_retry' && event.status === 'executed' ? 'unknown' : event.status
			return Object.freeze({
			alias: event.alias,
			stage: event.stage,
			status,
			...(event.generation !== undefined ? { generation: event.generation } : {}),
			...(event.attempt !== undefined ? { attempt: event.attempt } : {}),
			...(event.request !== undefined ? { request: event.request } : {}),
			...(event.initAttempt !== undefined ? { initAttempt: event.initAttempt } : {}),
			...(event.retryOf !== undefined && retryParentProven ? { retryOf: event.retryOf } : {}),
			...(event.causeStage ? { causeStage: event.causeStage } : {}),
			})
		})
	} catch {
		return []
	}
}

function invalidateCase(): number {
	caseEpoch += 1
	pairChallengeRevision += 1
	caseKey = undefined
	activePairChallenge = undefined
	records = QA_FUTURE_SAMPLE_TRACE ? [] : undefined
	attempts?.clear()
	chatInitAttempts?.clear()
	attempts = QA_FUTURE_SAMPLE_TRACE ? new Map() : undefined
	chatInitAttempts = QA_FUTURE_SAMPLE_TRACE ? new Map() : undefined
	workerCounts = QA_FUTURE_SAMPLE_TRACE ? new WeakMap() : undefined
	listenerWorkers = QA_FUTURE_SAMPLE_TRACE ? new WeakMap() : undefined
	listenerClients = QA_FUTURE_SAMPLE_TRACE ? new WeakMap() : undefined
	profileScopeTokens = QA_FUTURE_SAMPLE_TRACE ? new WeakMap() : undefined
	pendingChatInitRetry = undefined
	currentGeneration = undefined
	currentListenerReady = false
	return caseEpoch
}

export function qaSampleClear(): void {
	if (!QA_FUTURE_SAMPLE_TRACE) return
	try { invalidateCase() } catch { /* diagnostics only */ }
}

const api: QaSampleApi = Object.freeze({ snapshot, clear: qaSampleClear })
if (QA_FUTURE_SAMPLE_TRACE && typeof window !== 'undefined') {
	try {
		Object.defineProperty(window, '__beamioQaFutureSampleTrace', { configurable: true, enumerable: false, value: api })
	} catch { /* diagnostics unavailable; product flow remains unchanged */ }
}

declare global {
	interface Window { __beamioQaFutureSampleTrace?: QaSampleApi }
}
