/**
 * a test-only hook so QA can make the receipts of two sends arrive OUT OF ORDER (case c: the second message of a conversation is acknowledged before the first).
 *
 * COMPILE-TIME SWITCH: everything here sits behind `QA_ACK_ORDER_HOOK`, which is `process.env.REACT_APP_QA_ACK_ORDER_HOOK === 'true'`. webpack's DefinePlugin (craco.config.js) replaces that
 * expression with the literal "false" in every build that is not built with REACT_APP_QA_ACK_ORDER_HOOK=true, and the minifier then removes the branches: the production main JS contains neither the
 * hook's global name nor its other text. No URL parameter, local storage value, global variable or remote configuration can turn it on: there is no code in a production bundle that reads them.
 *
 * How to turn it on (a QA build only): `REACT_APP_QA_ACK_ORDER_HOOK=true` in the environment of the build (build:react). Then in the page:
 *   window.__beamioQaAckOrder.holdNext(n) the receipt handling of the next n sends is held (their queue settle waits)
 *   window.__beamioQaAckOrder.release(sendId?) release one held send (or all when no id is given): the order of the calls is the order the receipts "arrive"
 *   window.__beamioQaAckOrder.held the sendIds that are held now
 */
import { chatWriteLockState } from '@/services/chatWriteLock'
import { receiptTrace } from '@/services/deliveryReceiptBus'
import { receiptHoldStatsSnapshot } from '@/services/receiptHold'
import { rxSnapshot } from '@/services/receiveCounters'
import { qaFaultHits, qaFaultMode } from '@/services/qaTransportFault'
import { qaFirstCopySourceOf } from '@/utils/qaCopySource'
import { qaClearPlainCacheForOwner } from '@/utils/qaPlainCache'

export const QA_ACK_ORDER_HOOK = process.env.REACT_APP_QA_ACK_ORDER_HOOK === 'true'
/** Separate browser send diagnostics; unlike the legacy hook this installs no state exporter or timer. */
export const QA_BROWSER_SEND_TRACE = process.env.REACT_APP_QA_BROWSER_SEND_TRACE === 'true'
const qaBrowserTraceEnabled = (): boolean => QA_BROWSER_SEND_TRACE || process.env.REACT_APP_QA_ACK_ORDER_HOOK === 'true'

/**
 * Read-only state export for QA (same compile-time switch, so it is folded away in every other build): window.__beamioQaAckOrder.state resolves to
 *   { chats: [{ peer: <last 6 of the contact address>, messages: [{ sendId, status, from, createdAt }] }], queue: [{ sendId, state, attempts }], queueDocs: [sendId], lock: {counters} }
 * Only those fields. No message text, no ciphertext, no digest, no key: every probe's output is copied field by field through the whitelist below, so an extra field in a probe never leaves.
 */
type ChatsProbe = () => Array<{ address?: string; messages?: Array<Record<string, unknown>> }>
type QueueProbe = () => Array<{ sendId: string; state: string; attempts: number } & Record<string, unknown>>
type DocsProbe = () => Promise<string[]>
/** the last kicks of the open conversation's send queue: when, why (load / online / visible / timer / manual / heartbeat), what the page believed about the network, how many attempts it started */
type KicksProbe = () => Array<{ at: number; trigger: string; online: boolean; started: number }>
/** the open conversation as the page shows it (in library mode the account record holds no bodies, so this is the view that matters for the sender's copy) */
/** the persistence rule of the account as the page applies it (chatLocalPurge.ts libraryPersistExplain): the mode and what it was decided from; registered by the App, so it exists before any conversation is mounted */
type PersistProbe = () => { mode?: string; flag?: boolean; capable?: boolean | null; state?: string | null; evidence?: string }
type ConversationProbe = () => { address?: string; messages?: Array<Record<string, unknown>>; libraryAcked?: string[]; libraryMode?: boolean | null; purgedFlag?: boolean | null; libraryState?: string | null; persistMode?: string; capable?: boolean; mountAt?: number; seen?: Record<string, number>; libraryRead?: string } | null
const probes: { chats?: ChatsProbe; queue?: QueueProbe; docs?: DocsProbe; conversation?: ConversationProbe; kicks?: KicksProbe; persist?: PersistProbe } = {}

export function qaRegisterProbe(kind: 'chats', fn: ChatsProbe | null): void
export function qaRegisterProbe(kind: 'queue', fn: QueueProbe | null): void
export function qaRegisterProbe(kind: 'docs', fn: DocsProbe | null): void
export function qaRegisterProbe(kind: 'conversation', fn: ConversationProbe | null): void
export function qaRegisterProbe(kind: 'kicks', fn: KicksProbe | null): void
export function qaRegisterProbe(kind: 'persist', fn: PersistProbe | null): void
export function qaRegisterProbe(kind: 'chats' | 'queue' | 'docs' | 'conversation' | 'kicks' | 'persist', fn: ChatsProbe | QueueProbe | DocsProbe | ConversationProbe | KicksProbe | PersistProbe | null): void {
	if (process.env.REACT_APP_QA_ACK_ORDER_HOOK !== 'true') return
	if (fn === null) delete probes[kind]
	else (probes as Record<string, unknown>)[kind] = fn
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
/** an error CODE only (lower case letters, digits, underscore, at most 40): never a sentence, a text or a key */
const code = (v: unknown): string => (typeof v === 'string' && /^[a-z0-9_]{1,40}$/.test(v) ? v : '')

/** The sanitized state (exported for the tests; the page reaches it only through the hook). */
/** how many times the queue-document listing failed (hook variant only; a failure is not the same as an empty list) */
let qaDocsErrors = 0
/** the account-level persistence rule, sanitised: plain words and booleans only; `unregistered` before the App has registered the probe (it registers at mount, before any conversation) */
export function qaPersistExport() {
	const p = probes.persist?.()
	if (!p) return { mode: 'unregistered', flag: null as boolean | null, capable: null as boolean | null, state: null as string | null, evidence: null as string | null }
	return {
		mode: code(p.mode) || null,
		flag: typeof p.flag === 'boolean' ? p.flag : null,
		capable: typeof p.capable === 'boolean' ? p.capable : null,
		state: code(p.state) || null,
		evidence: code(p.evidence) || null,
	}
}
export async function qaExportState() {
	const chats = (probes.chats?.() ?? []).map((c) => ({
		peer: str(c.address).toLowerCase().slice(-6),
		messages: (Array.isArray(c.messages) ? c.messages : []).map((m) => ({ sendId: str(m.sendId), status: str(m.status), from: str(m.from), createdAt: num(m.createdAt) })),
	}))
	const conv = probes.conversation?.() ?? null
	const convProbe: 'registered' | 'unregistered' = conv ? 'registered' : 'unregistered'
	const conversation = conv
		? {
			peer: str(conv.address).toLowerCase().slice(-6),
			messages: (Array.isArray(conv.messages) ? conv.messages : []).map((m) => ({ sendId: str(m.sendId), status: str(m.status), from: str(m.from), createdAt: num(m.createdAt), sendError: code(m.sendError) })),
			libraryAcked: (Array.isArray(conv.libraryAcked) ? conv.libraryAcked : []).map(str),
			libraryMode: typeof conv.libraryMode === 'boolean' ? conv.libraryMode : null,
			// what the library-mode decision was made from: the localStorage flag (lost at a SIGKILL) and the library's own migration state (a plain word: none, running, complete, switched, purged)
			purgedFlag: typeof conv.purgedFlag === 'boolean' ? conv.purgedFlag : null,
			libraryState: code(conv.libraryState) || null,
			// the CURRENT persistence rule (libraryPersistModeFor: library / guarded / record) and whether the client has a library, read live when the state is exported (not the cache of the last decision)
			persistMode: code(conv.persistMode) || null,
			capable: typeof conv.capable === 'boolean' ? conv.capable : null,
			mountAt: num(conv.mountAt),
			seen: Object.fromEntries(Object.entries(conv.seen ?? {}).slice(0, 40).map(([k, v]) => [str(k).slice(-8), num(v)])),
			libraryRead: code(conv.libraryRead) || null,
			// where the first copy shown after the mount came from (plain words: record, queue, library, app_history, joined with _, or unknown); null while no copy has been classified yet
			firstCopySource: qaFirstCopySourceOf(str(conv.address)),
		}
		: null
	const rawQueue = probes.queue?.() ?? []
	const queue = rawQueue.map((q) => ({ sendId: str(q.sendId), state: str(q.state), attempts: num(q.attempts), confirmedSince: num(q.confirmedSince), lastAttemptAt: num(q.lastAttemptAt) }))
	// confirmed (proof seen) but the copy is not durable yet: how many, and how long the oldest has been so (the backup notice runs on it)
	const confirmedSinceList = queue.filter((q) => q.state === 'confirmed' && q.confirmedSince > 0).map((q) => q.confirmedSince)
	const confirmedUnbacked = { count: confirmedSinceList.length, oldestAgeMs: confirmedSinceList.length ? Math.max(0, Date.now() - Math.min(...confirmedSinceList)) : 0 }
	const kicks = (probes.kicks?.() ?? []).map((k) => ({ at: num(k.at), trigger: code(k.trigger), online: k.online === true, started: num(k.started) }))
	let docs: string[] = []
	try { docs = (await probes.docs?.()) ?? [] } catch { docs = []; qaDocsErrors += 1 } // a failing document listing is COUNTED (it is not the same as "no documents")
	const queueDocs = docs.map((d) => str(d).split(':').pop() as string)
	const lock = chatWriteLockState() as unknown as Record<string, number | boolean>
	const events = qaEventList().map((e) => ({ at: num(e.at), n: code(e.n), id: str(e.id).slice(-8), dt: num(e.dt), x: code(e.x) }))
	const receipts = receiptTrace().map((r) => ({ at: num(r.at), id: str(r.id).slice(-8), from: str(r.from).slice(-6), outcome: code(r.outcome) }))
	// counters only (receiptHold.ts): how many receipt lines were held and why, and how many receipts were written because a queue document stayed unreadable. No id, no tag, no address.
	const rh = receiptHoldStatsSnapshot()
	const receiptHold = { held: num(rh.held), noKey: num(rh.heldNoKey), unreadable: num(rh.heldUnreadable), disk: num(rh.heldDisk), permanent: num(rh.permanent), permanentActive: num(rh.permanentActive) }
	// the receiving side (receiveCounters.ts): per id and in total, numbers only, ids cut to 8 characters
	const rxs = rxSnapshot()
	const receiveCounters = { totals: Object.fromEntries(Object.entries(rxs.totals).map(([k, v]) => [code(k), num(v)])), ids: rxs.ids.slice(-12).map((r) => ({ id: str(r.id).slice(-8), arr: num(r.arr), dd: num(r.dd), ra: num(r.ra), re: num(r.re), ro: num(r.ro), rf: num(r.rf), rk: num(r.rk), rn: num(r.rn) })) }
	// the simulated transport fault (qaTransportFault.ts): the mode and how many sends it failed
	const transportFault = { mode: code(qaFaultMode()), hits: num(qaFaultHits()) }
	// the persistence rule of an UNREGISTERED conversation probe is not `null` (that means "registered but silent"): it is the word `unregistered`
	const conversationPersist = { probe: convProbe, mode: conv ? (code(conv.persistMode) || null) : 'unregistered' }
	const persist = qaPersistExport()
	return { chats, conversation, conversationPersist, persist, queue, queueDocs, docsErrors: num(qaDocsErrors), lock, kicks, confirmedUnbacked, receipts, events, receiptHold, receiveCounters, transportFault }
}

/**
 * a read that needs no debugger. WebView debugging (CDP) runs over a socket protocol that the product rules forbid, so the hook variant PRINTS its state: one `console.info` line every 5 s with a fixed tag,
 * a whitelisted compact JSON (queue states and times, the last kicks, confirmed-but-unbacked, the conversation's library evidence and send-error codes). Both shells already forward the page console to their
 * own log (Android: logcat tag `PWA-JS`; iOS Debug / BEAMIO_QA builds: unified log subsystem com.beamio.beamio, category PWA-JS), so no native code changes. Compile-time switch only: the production bundle
 * contains neither this function nor the tag. No text, ciphertext, digest or full address: ids are cut to their last 8 characters, the peer to its last 6, error fields are plain codes.
 */
/**
 * the event stream of the hook variant, each entry with its millisecond timestamp: app_start (the page's time origin), network_up / network_down (the page's own online / offline events), click,
 * queue_doc_landed and accepted (the send of one sendId; `dt` = ms since the click), native_chat_ready (the entry nodes arrived), attempt_start (a queue attempt), post_answer / post_failed (the POST was answered),
 * kick (a queue kick, detail = its trigger). Codes only; ids cut to 8 characters. Compile-time switch: nothing here exists in a production build.
 */
export interface QaEvent { at: number; n: string; id?: string; dt?: number; x?: string }
const qaEvents: QaEvent[] = []
const qaClickAt = new Map<string, number>()
let qaLastClickAt = 0
export function qaEvent(name: string, id?: string, detail?: string): void {
	if (process.env.REACT_APP_QA_ACK_ORDER_HOOK !== 'true') return
	const at = Date.now()
	const n = String(name).replace(/[^a-z_]/g, '').slice(0, 32)
	const e: QaEvent = { at, n }
	if (id) e.id = String(id).slice(-8)
	if (detail) e.x = String(detail).replace(/[^a-z0-9_]/g, '').slice(0, 24) // plain code words and numbers (the plaintext key count, the clear's numbers)
	if (n === 'click') qaLastClickAt = at
	else if ((n === 'queue_doc_landed' || n === 'accepted') && qaLastClickAt) e.dt = at - qaLastClickAt
	qaEvents.push(e)
	if (qaEvents.length > 120) qaEvents.shift()
	void qaClickAt
}
export const qaEventList = (): QaEvent[] => (process.env.REACT_APP_QA_ACK_ORDER_HOOK === 'true' ? [...qaEvents] : [])

/**
 * A separate, QA-only send trace. Real send/document/req ids stay in this page's maps and never enter the exported line.
 * The per-document token changes on each page load; aliases are only meaningful within that document generation.
 */
export type QaSendChannel = 'send_entry' | 'mailbox_ack'
export type QaReceiptKind = 'stored' | 'duplicate' | 'empty_2xx' | 'wrong_digest' | 'rejected' | 'business_reject' | 'http_failure' | 'unreadable' | 'no_response' | 'bridge_no_reply' | 'unknown' | 'not_applicable'
export interface QaSendTraceEvent {
	seq: number
	at: number
	doc: string
	channel: QaSendChannel
	stage: string
	send?: string
	attempt?: string
	request?: string
	click?: string
	post?: number
	generation?: number | 'unknown' | 'legacy'
	receipt_kind?: QaReceiptKind
	outcome?: string
	reason?: string
	mode?: 'browser_js' | 'out_of_scope' | 'unknown' | 'blocked'
}
const qaSendTraceEvents: QaSendTraceEvent[] = []
const qaBrowserSendTraceEvents: QaSendTraceEvent[] = []
const qaSendAliases = new Map<string, string>()
type QaBrowserCallsiteContext = Readonly<{ doc: string; generation: number; mode: QaBrowserMode }>
type QaAttemptContext = { sendId: string; send: string; attempt: string; doc: string; active: boolean; browserSendCallsite?: QaBrowserCallsiteContext }
type QaRequestContext = { sendId: string; send: string; attempt?: string; attemptToken?: string; request: string; doc: string; digest?: string; generation?: number; stage: string; ambiguous?: boolean }
const qaAttemptContexts = new Map<string, QaAttemptContext>()
const qaActiveAttemptTokens = new Map<string, string>()
const qaPostCounts = new Map<string, number>()
const qaRequestContexts = new Map<number, QaRequestContext>()
const qaFinishedBrowserRequests = new WeakSet<object>()
let qaSendAliasSeq = 0
let qaRequestAliasSeq = 0
let qaClickAliasSeq = 0
let qaAttemptAliasSeq = 0
let qaAttemptTokenSeq = 0
let qaSendTraceSeq = 0
const qaDocumentToken = qaBrowserTraceEnabled() ? 'd' + Math.random().toString(36).slice(2, 8) : ''
const qaCode = (value: unknown): string => typeof value === 'string' && /^[a-z0-9_]{1,32}$/.test(value) ? value : 'unknown'
type QaBrowserMode = 'browser_js' | 'out_of_scope' | 'unknown' | 'blocked'
let qaListenerSelectorMode: QaBrowserMode = 'unknown'
let qaListenerFactoryCreated = false
let qaListenerWorkerCreated = false
let qaListenerReady = false
let qaListenerGeneration = 0

const qaSendAlias = (sendId: string): string => {
	let alias = qaSendAliases.get(sendId)
	if (!alias) { alias = `s${++qaSendAliasSeq}`; qaSendAliases.set(sendId, alias) }
	return alias
}
const qaRequestAlias = (): string => 'r' + (++qaRequestAliasSeq)
const qaEmitSendTrace = (event: Omit<QaSendTraceEvent, 'seq'>): void => {
	try {
		qaSendTraceEvents.push({ ...event, seq: ++qaSendTraceSeq })
		if (qaSendTraceEvents.length > 160) qaSendTraceEvents.shift()
		const line = '[QA-SEND] ' + JSON.stringify(qaSendTraceEvents[qaSendTraceEvents.length - 1])
		const w = window as unknown as { CashTreesIOS?: { debugLog?: (l: string, t: string) => void }; CashTreesAndroid?: { debugLog?: (l: string, t: string) => void } }
		if (typeof w.CashTreesIOS?.debugLog === 'function') w.CashTreesIOS.debugLog('info', line)
		else if (typeof w.CashTreesAndroid?.debugLog === 'function') w.CashTreesAndroid.debugLog('info', line)
		console.info(line)
	} catch { /* diagnostics only */ }
}

/** Browser-only trace sink: unlike the legacy hook it never calls a native debug bridge. */
const qaEmitBrowserSendTrace = (event: Omit<QaSendTraceEvent, 'seq'>): void => {
	try {
		const item = { ...event, seq: ++qaSendTraceSeq }
		qaBrowserSendTraceEvents.push(item)
		if (qaBrowserSendTraceEvents.length > 160) qaBrowserSendTraceEvents.shift()
		if (process.env.REACT_APP_QA_ACK_ORDER_HOOK === 'true') {
			qaSendTraceEvents.push(item)
			if (qaSendTraceEvents.length > 160) qaSendTraceEvents.shift()
		}
		console.info('[QA-SEND] ' + JSON.stringify(item))
	} catch { /* diagnostics never change send behavior */ }
}

/** Record the existing selector and actual browser factory/Worker call sites independently. */
export function qaTraceBrowserMode(stage: string, mode: QaBrowserMode, reason?: string, generation?: number): number | undefined {
	if (!qaBrowserTraceEnabled()) return undefined
	const safeStage = qaCode(stage)
	if (safeStage === 'listener_selector') {
		qaListenerGeneration += 1
		qaListenerSelectorMode = mode
		qaListenerFactoryCreated = false
		qaListenerWorkerCreated = false
		qaListenerReady = false
	} else if (generation !== undefined && generation !== qaListenerGeneration) return qaListenerGeneration
	else if (safeStage === 'listener_sdk_factory' && mode === 'browser_js') qaListenerFactoryCreated = true
	else if (safeStage === 'listener_worker_created' && mode === 'browser_js') qaListenerWorkerCreated = true
	else if (safeStage === 'listener_status_listening' && mode === 'browser_js') qaListenerReady = true
	const actualMode: QaBrowserMode = safeStage === 'listener_selector' ? mode : mode === 'browser_js' && qaListenerSelectorMode === 'browser_js' && qaListenerFactoryCreated && qaListenerWorkerCreated && (safeStage !== 'listener_status_listening' || qaListenerReady)
		? 'browser_js'
		: mode === 'out_of_scope' ? 'out_of_scope' : mode === 'blocked' ? 'blocked' : 'unknown'
	try { qaEmitBrowserSendTrace({ at: Date.now(), doc: qaDocumentToken, channel: 'send_entry', stage: safeStage, mode: actualMode, ...(mode === 'browser_js' ? { outcome: 'browser_js' } : {}), ...(reason ? { reason: qaCode(reason) } : {}) }) } catch { /* diagnostics only */ }
	return qaListenerGeneration
}

/** Invalidates stale browser listener evidence at stop, abort, or init failure. Native listener state is never changed here. */
export function qaInvalidateBrowserListener(generation?: number): void {
	if (!qaBrowserTraceEnabled() || generation !== undefined && generation !== qaListenerGeneration) return
	qaListenerGeneration += 1
	qaListenerSelectorMode = 'unknown'
	qaListenerFactoryCreated = false
	qaListenerWorkerCreated = false
	qaListenerReady = false
	try { qaEmitBrowserSendTrace({ at: Date.now(), doc: qaDocumentToken, channel: 'send_entry', stage: 'listener_invalidated', mode: 'unknown', outcome: 'unknown', reason: 'listener_stopped' }) } catch { /* diagnostics only */ }
}
export const qaCurrentBrowserListenerGeneration = (): number => qaListenerGeneration

export interface QaBrowserRequestContext {
	doc: string
	attemptToken?: string
	send?: string
	attempt?: string
	request: string
	post?: number
	mode: QaBrowserMode
	generation: number
	callsiteGeneration?: number
	reason?: string
	activeAtStart: boolean
}

/** Allocates one opaque alias at the exact browser entry POST callsite; the returned immutable value belongs to that request closure. */
export function qaStartBrowserEntryRequest(sendId?: string, attemptToken?: string): QaBrowserRequestContext | undefined {
	if (!qaBrowserTraceEnabled()) return undefined
	const context = attemptToken ? qaAttemptContexts.get(attemptToken) : undefined
	const valid = !!context && context.doc === qaDocumentToken && context.sendId === sendId
	const callsite = valid ? context?.browserSendCallsite : undefined
	let post: number | undefined
	if (valid && attemptToken) {
		post = (qaPostCounts.get(attemptToken) ?? 0) + 1
		qaPostCounts.set(attemptToken, post)
	}
	const observedMode: QaBrowserMode = qaListenerSelectorMode === 'out_of_scope' ? 'blocked' : qaListenerSelectorMode === 'browser_js' && qaListenerFactoryCreated && qaListenerWorkerCreated && qaListenerReady ? 'browser_js' : 'unknown'
	const callsiteGeneration = callsite?.doc === qaDocumentToken ? callsite.generation : undefined
	const callsiteMatchesCurrent = callsiteGeneration !== undefined && callsiteGeneration === qaListenerGeneration
	const mode: QaBrowserMode = callsiteMatchesCurrent ? observedMode : 'unknown'
	const reason = !valid ? (attemptToken ? 'attempt_unbound' : 'attempt_missing') : !callsite ? 'send_callsite_missing' : !callsiteMatchesCurrent ? 'listener_generation_changed' : mode === 'blocked' ? 'selector_mismatch' : mode === 'unknown' ? 'listener_not_confirmed' : undefined
	const request: QaBrowserRequestContext = Object.freeze({
		doc: qaDocumentToken,
		...(valid && attemptToken ? { attemptToken } : {}),
		...(valid ? { send: context?.send, attempt: context?.attempt } : {}),
		request: qaRequestAlias(),
		...(post ? { post } : {}),
		mode,
		generation: qaListenerGeneration,
		...(callsiteGeneration !== undefined ? { callsiteGeneration } : {}),
		...(reason ? { reason } : {}),
		activeAtStart: !!context?.active,
	})
	qaEmitBrowserSendTrace({ at: Date.now(), doc: request.doc, channel: 'send_entry', stage: 'entry_post_start', mode: request.mode, ...(request.send ? { send: request.send } : {}), ...(request.attempt ? { attempt: request.attempt } : {}), request: request.request, ...(request.post ? { post: request.post } : {}), ...(request.reason ? { reason: request.reason } : {}) })
	return request
}

/** Completes only the exact request closure. A response after attempt end cannot be rebound to a newer retry. */
export function qaFinishBrowserEntryRequest(request: QaBrowserRequestContext | undefined, receiptKind: QaReceiptKind, reason?: string): void {
	if (!qaBrowserTraceEnabled() || !request) return
	if (qaFinishedBrowserRequests.has(request)) return
	qaFinishedBrowserRequests.add(request)
	if (request.doc !== qaDocumentToken) {
		qaEmitBrowserSendTrace({ at: Date.now(), doc: qaDocumentToken, channel: 'send_entry', stage: 'entry_post_result', mode: 'unknown', receipt_kind: 'unknown', outcome: 'unknown', reason: 'document_mismatch' })
		return
	}
	if (request.generation !== qaListenerGeneration || (request.callsiteGeneration !== undefined && request.callsiteGeneration !== request.generation)) {
		qaEmitBrowserSendTrace({ at: Date.now(), doc: request.doc, channel: 'send_entry', stage: 'entry_post_result', mode: 'unknown', ...(request.send ? { send: request.send } : {}), ...(request.attempt ? { attempt: request.attempt } : {}), request: request.request, ...(request.post ? { post: request.post } : {}), receipt_kind: 'unknown', outcome: 'unknown', reason: 'listener_generation_changed' })
		return
	}
	const attemptStillActive = !!request.attemptToken && qaAttemptContexts.get(request.attemptToken)?.active === true
	const unknown = !request.send || !request.attempt || !request.activeAtStart || !attemptStillActive || request.callsiteGeneration === undefined || request.mode !== 'browser_js' || !qaListenerReady
	qaEmitBrowserSendTrace({ at: Date.now(), doc: request.doc, channel: 'send_entry', stage: 'entry_post_result', mode: request.mode, ...(request.send ? { send: request.send } : {}), ...(request.attempt ? { attempt: request.attempt } : {}), request: request.request, ...(request.post ? { post: request.post } : {}), receipt_kind: unknown ? 'unknown' : receiptKind, ...(unknown ? { outcome: 'unknown', reason: request.reason || reason || (!attemptStillActive ? 'attempt_ended' : 'request_context_unknown') } : reason ? { outcome: 'unknown', reason: qaCode(reason) } : {}) })
}

export function qaTraceBrowserSendCallsite(sendId?: string, attemptToken?: string): void {
	if (!qaBrowserTraceEnabled()) return
	const context = attemptToken ? qaAttemptContexts.get(attemptToken) : undefined
	const valid = !!context && context.doc === qaDocumentToken && context.sendId === sendId
	const listenerMode: QaBrowserMode = qaListenerSelectorMode === 'out_of_scope' ? 'blocked' : qaListenerSelectorMode === 'browser_js' && qaListenerFactoryCreated && qaListenerWorkerCreated && qaListenerReady ? 'browser_js' : 'unknown'
	if (valid && context && !context.browserSendCallsite) {
		context.browserSendCallsite = Object.freeze({ doc: qaDocumentToken, generation: qaListenerGeneration, mode: listenerMode })
	}
	const callsite = valid ? context?.browserSendCallsite : undefined
	const sameCallsiteGeneration = !!callsite && callsite.doc === qaDocumentToken && callsite.generation === qaListenerGeneration
	const mode: QaBrowserMode = sameCallsiteGeneration ? callsite!.mode : callsite ? 'unknown' : listenerMode
	const reason = !valid ? (attemptToken ? 'attempt_unbound' : 'attempt_missing') : !callsite ? 'send_callsite_missing' : !sameCallsiteGeneration ? 'listener_generation_changed' : mode === 'blocked' ? 'selector_mismatch' : mode === 'unknown' ? 'listener_not_confirmed' : undefined
	qaEmitBrowserSendTrace({ at: Date.now(), doc: qaDocumentToken, channel: 'send_entry', stage: 'send_callsite', mode, ...(valid ? { send: context?.send, attempt: context?.attempt } : {}), outcome: 'browser_js', ...(reason ? { reason } : {}) })
}

/** Queue/click lifecycle events use the browser-only sink and whitelist aliases. */
export function qaTraceBrowserQueue(stage: string, sendId: string, click?: string, outcome?: string, reason?: string): void {
	if (!qaBrowserTraceEnabled()) return
	if (qaListenerSelectorMode === 'out_of_scope') return
	const mode: QaBrowserMode = qaListenerSelectorMode === 'browser_js' && qaListenerFactoryCreated && qaListenerWorkerCreated && qaListenerReady ? 'browser_js' : 'unknown'
	qaEmitBrowserSendTrace({ at: Date.now(), doc: qaDocumentToken, channel: 'send_entry', stage: qaCode(stage), send: qaSendAlias(sendId), mode, ...(click ? { click: click.slice(0, 16) } : {}), ...(outcome ? { outcome: qaCode(outcome) } : {}), ...(reason ? { reason: qaCode(reason) } : {}) })
}

/** Result is emitted only for an attempt that crossed the actual browser send callsite. */
export function qaTraceBrowserSendComplete(sendId?: string, attemptToken?: string, outcome?: string): void {
	if (!qaBrowserTraceEnabled() || !sendId || !attemptToken) return
	const context = qaAttemptContexts.get(attemptToken)
	const callsite = context?.browserSendCallsite
	if (!context || context.doc !== qaDocumentToken || context.sendId !== sendId || !callsite || callsite.doc !== qaDocumentToken) return
	const generationChanged = callsite.generation !== qaListenerGeneration
	const attemptActive = context.active
	const requestObserved = (qaPostCounts.get(attemptToken) ?? 0) > 0
	const currentMode: QaBrowserMode = qaListenerSelectorMode === 'out_of_scope' ? 'blocked' : qaListenerSelectorMode === 'browser_js' && qaListenerFactoryCreated && qaListenerWorkerCreated && qaListenerReady ? 'browser_js' : 'unknown'
	const mode: QaBrowserMode = generationChanged ? 'unknown' : callsite.mode === 'browser_js' && currentMode === 'browser_js' ? 'browser_js' : callsite.mode
	const unknown = generationChanged || !attemptActive || !requestObserved || callsite.mode !== 'browser_js' || currentMode !== 'browser_js'
	const reason = generationChanged ? 'listener_generation_changed' : !attemptActive ? 'attempt_ended' : !requestObserved ? 'entry_post_missing' : 'listener_not_confirmed'
	qaEmitBrowserSendTrace({ at: Date.now(), doc: qaDocumentToken, channel: 'send_entry', stage: 'send_complete', mode, send: context.send, attempt: context.attempt, ...(unknown ? { outcome: 'unknown', reason } : outcome ? { outcome: qaCode(outcome) } : {}) })
}

/** Safe marker for the browser mailbox listener's ACK request; carries no hash/id and never uses a native debug bridge. */
export function qaTraceBrowserMailboxAck(): void {
	if (!qaBrowserTraceEnabled()) return
	try { qaEmitBrowserSendTrace({ at: Date.now(), doc: qaDocumentToken, channel: 'mailbox_ack', stage: 'mailbox_ack_request', receipt_kind: 'not_applicable' }) } catch { /* diagnostics only */ }
}

export function qaTraceSend(input: {
	stage: string
	channel?: QaSendChannel
	sendId?: string
	requestId?: number
	attemptToken?: string
	click?: string
	generation?: number | 'unknown' | 'legacy'
	post?: number
	receiptKind?: QaReceiptKind
	outcome?: string
	reason?: string
}): void {
	if (process.env.REACT_APP_QA_ACK_ORDER_HOOK !== 'true') return
	const stage = qaCode(input.stage)
	const channel = input.channel ?? 'send_entry'
	let send: string | undefined
	let attempt: string | undefined
	let post = input.post
	let click = input.click
	let reason = input.reason
	if (input.sendId) {
		const context = input.attemptToken ? qaAttemptContexts.get(input.attemptToken) : undefined
		const matched = context?.doc === qaDocumentToken && context.sendId === input.sendId
		send = matched ? context.send : qaSendAlias(input.sendId)
		if (matched) {
			attempt = context.attempt
			if ((stage === 'entry_post_start' || stage === 'entry_post_result') && post === undefined) {
				post = (qaPostCounts.get(input.attemptToken as string) ?? 0) + (stage === 'entry_post_start' ? 1 : 0)
				if (stage === 'entry_post_start') qaPostCounts.set(input.attemptToken as string, post)
			}
		} else if (input.attemptToken) {
			reason = reason || 'attempt_unbound'
		} else if (stage === 'entry_post_start' || stage === 'entry_post_result' || stage === 'send_complete') {
			reason = reason || 'attempt_missing'
		}
	}
	let request: string | undefined
	if (typeof input.requestId === 'number' && Number.isFinite(input.requestId)) request = qaRequestAlias()
	qaEmitSendTrace({
		at: Date.now(), doc: qaDocumentToken, channel, stage,
		...(send ? { send } : {}), ...(attempt ? { attempt } : {}), ...(request ? { request } : {}), ...(click ? { click } : {}),
		...(Number.isSafeInteger(post) && Number(post) > 0 ? { post } : {}),
		...(typeof input.generation === 'number' && Number.isSafeInteger(input.generation) ? { generation: input.generation } : input.generation ? { generation: input.generation } : {}),
		...(input.receiptKind ? { receipt_kind: input.receiptKind } : {}),
		...(input.outcome ? { outcome: qaCode(input.outcome) } : {}),
		...(reason ? { reason: qaCode(reason) } : {}),
	})
}

/** Returns an opaque token so the click and its own later queue write share a local context without a global FIFO. */
export function qaTraceClick(): string | undefined {
	if (!qaBrowserTraceEnabled()) return undefined
	if (qaListenerSelectorMode === 'out_of_scope') return undefined
	const click = `c${++qaClickAliasSeq}`
	const mode: QaBrowserMode = qaListenerSelectorMode === 'browser_js' && qaListenerFactoryCreated && qaListenerWorkerCreated ? 'browser_js' : 'unknown'
	qaEmitBrowserSendTrace({ at: Date.now(), doc: qaDocumentToken, channel: 'send_entry', stage: 'click', click, mode })
	return click
}

/** Creates an immutable, document-scoped token at the start of one actual send attempt. */
export function qaStartSendAttempt(sendId: string): string | undefined {
	if (!qaBrowserTraceEnabled() || !sendId || qaListenerSelectorMode === 'out_of_scope') return undefined
	const token = 't' + (++qaAttemptTokenSeq)
	const context: QaAttemptContext = { sendId, send: qaSendAlias(sendId), attempt: 'a' + (++qaAttemptAliasSeq), doc: qaDocumentToken, active: true }
	qaAttemptContexts.set(token, context)
	qaActiveAttemptTokens.set(sendId, token)
	qaPostCounts.set(token, 0)
	if (qaAttemptContexts.size > 160) {
		const oldest = qaAttemptContexts.keys().next().value as string
		const removed = qaAttemptContexts.get(oldest)
		if (removed?.active && qaActiveAttemptTokens.get(removed.sendId) === oldest) qaActiveAttemptTokens.delete(removed.sendId)
		qaAttemptContexts.delete(oldest)
		qaPostCounts.delete(oldest)
	}
	qaEmitBrowserSendTrace({ at: Date.now(), doc: qaDocumentToken, channel: 'send_entry', stage: 'attempt_start', send: context.send, attempt: context.attempt, mode: 'unknown' })
	return token
}

/** Returns the active token only at native request creation; callbacks must carry their captured token. */
export function qaActiveAttemptTokenForSend(sendId: string): string | undefined {
	if (process.env.REACT_APP_QA_ACK_ORDER_HOOK !== 'true') return undefined
	const token = qaActiveAttemptTokens.get(sendId)
	const context = token ? qaAttemptContexts.get(token) : undefined
	return context?.active && context.doc === qaDocumentToken && context.sendId === sendId ? token : undefined
}

export function qaEndSendAttempt(token?: string): void {
	if (!qaBrowserTraceEnabled() || !token) return
	const context = qaAttemptContexts.get(token)
	if (!context) return
	context.active = false
	if (qaActiveAttemptTokens.get(context.sendId) === token) qaActiveAttemptTokens.delete(context.sendId)
}

/** Missing after a write may be an immediate acknowledgement cleanup or a read race; it is never upgraded to a durable proof. */
export function qaQueueReadbackOutcome(kind: 'item' | 'absent' | 'unreadable' | 'read_error', matchesSendId = false): { outcome: 'confirmed' | 'unknown'; reason?: string } {
	if (kind === 'item' && matchesSendId) return { outcome: 'confirmed' }
	return { outcome: 'unknown', reason: kind === 'item' ? 'id_mismatch' : kind }
}

/** Called at the actual native request-id allocation and again when that exact request answers or times out. */
export function qaTraceBridgeRequest(input: { sendId: string; requestId: number; digest?: string; generation?: number; stage?: string; attemptToken?: string }): void {
	if (process.env.REACT_APP_QA_ACK_ORDER_HOOK !== 'true') return
	const stage = input.stage === 'send_prepare' ? 'prepare_request' : 'bridge_request'
	const send = qaSendAlias(input.sendId)
	const attemptContext = input.attemptToken ? qaAttemptContexts.get(input.attemptToken) : undefined
	const validAttempt = attemptContext?.doc === qaDocumentToken && attemptContext.sendId === input.sendId
	const previous = qaRequestContexts.get(input.requestId)
	if (previous) previous.ambiguous = true
	const request = qaRequestAlias()
	qaRequestContexts.set(input.requestId, { sendId: input.sendId, send, attempt: validAttempt ? attemptContext?.attempt : undefined, attemptToken: validAttempt ? input.attemptToken : undefined, request, doc: qaDocumentToken, digest: input.digest, generation: input.generation, stage, ambiguous: !!previous })
	if (qaRequestContexts.size > 160) qaRequestContexts.delete(qaRequestContexts.keys().next().value as number)
	qaEmitSendTrace({ at: Date.now(), doc: qaDocumentToken, channel: 'send_entry', stage, send, ...(validAttempt ? { attempt: attemptContext?.attempt } : {}), request, generation: input.generation ?? 'legacy', ...(!validAttempt ? { outcome: 'unknown', reason: 'attempt_unbound' } : {}), ...(previous ? { outcome: 'unknown', reason: 'request_id_ambiguous' } : {}) })
}

export function qaTraceBridgeAnswer(requestId: number, receiptKind: QaReceiptKind, reason?: string): void {
	if (process.env.REACT_APP_QA_ACK_ORDER_HOOK !== 'true') return
	const context = qaRequestContexts.get(requestId)
	if (!context) return
	const untrusted = context.ambiguous || receiptKind === 'stored' || receiptKind === 'duplicate' || receiptKind === 'unknown'
	const finalKind = context.ambiguous ? 'unknown' : receiptKind
	qaEmitSendTrace({ at: Date.now(), doc: context.doc, channel: 'send_entry', stage: context.stage === 'prepare_request' ? 'prepare_answer' : 'bridge_answer', send: context.send, ...(context.attempt ? { attempt: context.attempt } : {}), request: context.request, generation: context.generation ?? 'legacy', receipt_kind: finalKind, ...(untrusted ? { outcome: 'unknown' } : {}), ...(context.ambiguous ? { reason: 'request_id_ambiguous' } : reason ? { reason: qaCode(reason) } : {}) })
	qaRequestContexts.delete(requestId)
}

export function qaTraceBridgeResult(requestId: number, result: unknown, accepted: boolean): void {
	if (process.env.REACT_APP_QA_ACK_ORDER_HOOK !== 'true') return
	const context = qaRequestContexts.get(requestId)
	if (!context) return
	if (!accepted) {
		qaTraceBridgeAnswer(requestId, 'unknown', 'document_unbound')
		return
	}
	const classification = qaNativeReceiptClassification(result, context.sendId, context.digest)
	// The current bridge reply has no trusted document/session echo. A reused reqId after reload cannot be ruled out here.
	qaTraceBridgeAnswer(requestId, 'unknown', classification.reason || 'document_unbound')
}

/** Map only the structured native business answer; malformed/old answers remain UNKNOWN. */
export type QaNativeReceiptClassification = { kind: QaReceiptKind; reason?: string }
export function qaNativeReceiptClassification(result: unknown, expectedSendId: string, expectedDigest?: string): QaNativeReceiptClassification {
	if (!result || typeof result !== 'object') return { kind: 'unknown', reason: 'malformed_result' }
	const r = result as Record<string, unknown>
	if (r.sendId !== expectedSendId || typeof r.sent !== 'boolean') return { kind: 'unknown', reason: 'identity_or_sent_missing' }
	if (typeof r.armorDigest === 'string' && expectedDigest && r.armorDigest.toLowerCase() !== expectedDigest.toLowerCase()) return { kind: 'wrong_digest' }
	if (!expectedDigest) return { kind: 'unknown', reason: 'expected_digest_missing' }
	const e = r.entryAnswer
	if (!e || typeof e !== 'object') return { kind: 'unknown', reason: 'entry_answer_missing' }
	const answer = e as Record<string, unknown>
	const answerDigestMatches = typeof answer.h === 'string' && answer.h.toLowerCase() === expectedDigest.toLowerCase() && answer.hMatches !== false
	const positiveEntry = answer.kind === 'bound' && ((answer.stored === true) || (answer.duplicate === true)) && answerDigestMatches
	if (r.sent === false && positiveEntry) return { kind: 'unknown', reason: 'sent_receipt_conflict' }
	if (r.sent === false) return { kind: 'rejected' }
	switch (answer.kind) {
		case 'bound':
			if (answer.stored === true) return { kind: answerDigestMatches ? 'stored' : 'wrong_digest' }
			if (answer.duplicate === true) return { kind: answerDigestMatches ? 'duplicate' : 'wrong_digest' }
			return { kind: 'rejected' }
		case 'empty_200': return { kind: 'empty_2xx' }
		case 'network_error':
		case 'timeout': return { kind: 'no_response' }
		case 'unreadable': return { kind: 'unreadable' }
		case 'store_failed':
		case 'rejected': return { kind: 'rejected' }
		default: return { kind: 'unknown', reason: 'entry_answer_unrecognized' }
	}
}

export function qaNativeReceiptKind(result: unknown, expectedSendId: string, expectedDigest?: string): QaReceiptKind {
	return qaNativeReceiptClassification(result, expectedSendId, expectedDigest).kind
}

/** Bucket a browser entry reply without ever retaining its raw body or digest. */
export function qaBrowserReceiptKind(status: number, answer: string | null, expectedDigest: string): QaReceiptKind {
	if (!Number.isInteger(status) || status < 200 || status >= 300) return 'rejected'
	if (answer === null) return 'unreadable'
	const body = answer.trim()
	if (!body) return 'empty_2xx'
	let parsed: Record<string, unknown>
	try {
		const value = JSON.parse(body) as unknown
		if (!value || typeof value !== 'object' || Array.isArray(value)) return 'unknown'
		parsed = value as Record<string, unknown>
	} catch { return 'unknown' }
	if (parsed.ok === false) return 'rejected'
	if (parsed.ok !== true || (parsed.stored !== true && parsed.duplicate !== true)) return 'unknown'
	if (typeof parsed.h !== 'string') return 'unknown'
	if (parsed.h.toLowerCase() !== expectedDigest.toLowerCase()) return 'wrong_digest'
	return parsed.duplicate === true ? 'duplicate' : 'stored'
}

export const qaSendTraceList = (): QaSendTraceEvent[] => process.env.REACT_APP_QA_ACK_ORDER_HOOK === 'true' ? [...qaSendTraceEvents] : []
/** Browser-only bounded aliases; no legacy state exporter, raw IDs, bridge debugLog, or periodic log is enabled by this flag. */
export const qaBrowserSendTraceList = (): QaSendTraceEvent[] => QA_BROWSER_SEND_TRACE ? [...qaBrowserSendTraceEvents] : []

export const QA_STATE_LINE_TAG = '[QA-STATE]'
const QA_LINE_MAX_BYTES = 2800 // a logcat entry holds about 4000 bytes; the line stays well inside
export function qaStateLine(state: Awaited<ReturnType<typeof qaExportState>>, now: number): string {
	const tail = (s: string) => s.slice(-8)
	const build = (queueCap: number, msgCap: number, kickCap: number) => ({
		t: now,
		q: state.queue.slice(0, queueCap).map((q) => ({ id: tail(q.sendId), s: q.state, a: q.attempts, cs: q.confirmedSince, la: q.lastAttemptAt })),
		k: state.kicks.slice(-kickCap).map((k) => ({ at: k.at, tr: k.trigger, on: k.online ? 1 : 0, n: k.started })),
		cu: state.confirmedUnbacked,
		ev: state.events.slice(-14).map((e) => ({ at: e.at, n: e.n, ...(e.id ? { id: e.id } : {}), ...(e.dt ? { dt: e.dt } : {}), ...(e.x ? { x: e.x } : {}) })),
		rc: state.receipts.slice(-8).map((r) => ({ at: r.at, id: r.id, f: r.from, o: r.outcome })),
		qd: state.queueDocs.length,
		qn: state.queue.length,
		de: state.docsErrors,
		ft: { m: state.transportFault.mode, n: state.transportFault.hits },
		rx: { t: state.receiveCounters.totals, i: state.receiveCounters.ids.slice(-Math.max(2, Math.ceil(msgCap / 5))) },
		rh: { h: state.receiptHold.held, k: state.receiptHold.noKey, u: state.receiptHold.unreadable, d: state.receiptHold.disk, p: state.receiptHold.permanent, pa: state.receiptHold.permanentActive },
		lk: { w: state.lock.writing ? 1 : 0, u: Number(state.lock.unsaved) || 0, q: Number(state.lock.queued) || 0, aw: Number(state.lock.awaiting) || 0, d: Number(state.lock.dirtyDrafts) || 0, f: Number(state.lock.inFlight) || 0, h: state.lock.heldReload ? 1 : 0 },
		pp: state.persist ? { m: state.persist.mode, f: state.persist.flag, c: state.persist.capable, s: state.persist.state, e: state.persist.evidence } : undefined, // the account-level persistence rule and its evidence (readable before a conversation is mounted)
		c: state.conversation
			? { peer: state.conversation.peer, ma: state.conversation.mountAt, sn: state.conversation.seen, lr: state.conversation.libraryRead, lm: state.conversation.libraryMode, pf: state.conversation.purgedFlag, ls: state.conversation.libraryState, pm: state.conversation.persistMode, cp: state.conversation.capable, cs: state.conversation.firstCopySource, ack: state.conversation.libraryAcked.slice(0, msgCap).map(tail), m: state.conversation.messages.slice(-msgCap).map((m) => ({ id: tail(m.sendId), s: m.status, e: m.sendError })) }
			: { pm: state.conversationPersist?.mode ?? 'unregistered' }, // no conversation probe: the persistence rule is the word `unregistered` (never null)
	})
	let line = ''
	const steps: Array<[number, number, number]> = [[20, 30, 8], [10, 15, 5], [5, 6, 3], [3, 3, 2]]
	for (const [queueCap, msgCap, kickCap] of steps) {
		line = `${QA_STATE_LINE_TAG} ${JSON.stringify(build(queueCap, msgCap, kickCap))}`
		if (line.length <= QA_LINE_MAX_BYTES) break
	}
	return line.slice(0, QA_LINE_MAX_BYTES)
}

/**
 * Where the line goes. `console.*` is NOT enough: the production build strips every console call (craco.config.js terser `drop_console: true`), the hook variant included, so a console.info alone would never print.
 * The shells' own debug-log channel is a bridge call and survives: Android `CashTreesAndroid.debugLog` -> CashTreesWebConsoleRelay -> logcat tag `PWA-JS`; iOS `CashTreesIOS.debugLog` -> the same relay -> unified log
 * (subsystem com.beamio.beamio, category PWA-JS; Debug and BEAMIO_QA builds only). The console call stays for a browser build that is not minified (dev, tests).
 */
export function qaEmitStateLine(line: string): void {
	try {
		const w = window as unknown as { CashTreesIOS?: { debugLog?: (l: string, t: string) => void }; CashTreesAndroid?: { debugLog?: (l: string, t: string) => void } }
		if (typeof w.CashTreesIOS?.debugLog === 'function') w.CashTreesIOS.debugLog('info', line)
		else if (typeof w.CashTreesAndroid?.debugLog === 'function') w.CashTreesAndroid.debugLog('info', line)
	} catch {
		// diagnostics only
	}
	console.info(line)
}

type Held = { sendId: string; release: () => void }

let holdLeft = 0
const heldList: Held[] = []

/** Awaited by the send path after the entry answered and before the receipt is acted on. Without the hook it returns at once. */
export async function qaHoldAck(sendId: string): Promise<void> {
	if (process.env.REACT_APP_QA_ACK_ORDER_HOOK !== 'true') return
	if (holdLeft <= 0) return
	holdLeft -= 1
	await new Promise<void>((resolve) => {
		heldList.push({ sendId, release: resolve })
	})
}

if (process.env.REACT_APP_QA_ACK_ORDER_HOOK === 'true' && typeof window !== 'undefined') {
	;(window as unknown as Record<string, unknown>).__beamioQaAckOrder = {
		holdNext: (n: number) => { holdLeft = Math.max(0, Math.floor(Number(n) || 0)) },
		release: (sendId?: string) => {
			for (const h of [...heldList]) {
				if (sendId && h.sendId !== sendId) continue
				heldList.splice(heldList.indexOf(h), 1)
				h.release()
			}
		},
		held: () => heldList.map((h) => h.sendId),
		state: () => qaExportState(),
		/** Sanitised correlation only: per-document aliases and fixed stage / receipt codes. */
		sendTrace: () => qaSendTraceList(),
		// the QA control round of the first-copy question: only the plaintext history-cache keys of this account are deleted (numbers before and after come back)
		// the account-level persistence rule and what it was decided from (read-only; readable before any conversation is mounted)
		persistMode: () => qaPersistExport(),
		clearPlainCache: () => qaClearPlainCacheForOwner((n, d) => qaEvent(n, undefined, d)),
	}
	qaEvent('app_start')
	{ const origin = typeof performance !== 'undefined' ? Math.round(Number(performance.timeOrigin)) : NaN; if (Number.isFinite(origin) && origin > 0) qaEvents[0].at = origin } // the page's own start
	window.addEventListener('online', () => qaEvent('network_up'))
	window.addEventListener('offline', () => qaEvent('network_down'))
	// the state printed every 5 s (qaStateLine); an interval that cannot run or a failed export prints nothing and never throws into the page
	window.setInterval(() => {
		void qaExportState().then((st) => qaEmitStateLine(qaStateLine(st, Date.now()))).catch(() => undefined)
	}, 5000)
}

if (QA_BROWSER_SEND_TRACE && typeof window !== 'undefined') {
	;(window as unknown as Record<string, unknown>).__beamioQaBrowserSendTrace = {
		sendTrace: () => qaBrowserSendTraceList(),
	}
}
