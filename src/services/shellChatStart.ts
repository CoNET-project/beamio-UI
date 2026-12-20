/**
 * Chat start in a native shell from the native public identity. The start reads the public
 * material with `identityPublic` and starts the native listen with it. It does not read the wallet key, and it does not run any
 * page-key step (own-chain reads, registration, the connection signer). The collaborators are passed in, so the order is testable.
 */

import type { NativeIdentityPublic } from './nativeIdentityPublic'
import type { PgpEvaluation, PgpRestoreOutcome } from './nativePgpRestore'

export type ShellStartResult =
	| 'started'
	| 'initialised'
	| 'no_key'
	| 'identity_pending'
	| 'not_ready'
	| 'identity_mismatch'
	| 'identity_source_missing'
	| 'pgp_not_ready'
	| 'pgp_restored'
	| 'pgp_failed'
	| 'pgp_first_identity'
	| 'pgp_identity_pending'
	| 'chat_unavailable'
	| 'identity_closed'
	| 'failed'

export interface ShellListenParams {
	ownRouteArmoredPublicKey: string
	eoaAddress: string
	pgpPublicKeyArmored: string
	nodes: nodeInfo[]
	rootSignal: AbortSignal
	onLine: (line: string) => void
	onActivity: () => void
	onLog: (level: 'info' | 'warn' | 'error', message: string) => void
}

type nodeInfo = { domain: string; armoredPublicKey?: string }

export interface ShellChatStartDeps {
	readIdentity: () => Promise<NativeIdentityPublic>
	/** S16 R3b (J816 1): the page's own account (any case; empty when none is known). A native identity for another account starts no listen. */
	pageAccount?: () => string
	getNodes: () => Promise<nodeInfo[]>
	setAllNodes: (nodes: nodeInfo[]) => void
	setGossip: (on: boolean) => void
	mailboxDomainsFor: (nodes: nodeInfo[], routeArmored: string) => Set<string>
	/** Healthy entries among the candidates (host probe). */
	pickEntries: (candidates: nodeInfo[]) => Promise<nodeInfo[]>
	/** Called once the listen has its entries, before it starts: the ack context uses the same mailboxes and entries. */
	/** `account` is the native identity's address: what the page keeps of this listen belongs to it. */
	onListenPlanned: (plan: { account: string; routeArmored: string; entryNodes: nodeInfo[]; mailboxDomains: Set<string> }) => void
	/** Called with the controller that owns the listen, so the caller can tear it down. */
	onController: (controller: AbortController) => void
	startListen: (p: ShellListenParams) => Promise<boolean>
	onLine: (line: string) => void
	onActivity: () => void
	log: (level: 'info' | 'warn' | 'error', message: string) => void
	/** true: no identity source, show "retry later"; false: the identity is read, clear it. */
	setIdentityPending: (pending: boolean) => void
	/** G1: init with the persisted EOA only; route and PGP keys are not sent. A refusal leaves the start waiting. */
	initWithPersistedEoa?: (eoa: string, nodes: nodeInfo[]) => Promise<{ ok: true } | { ok: false; reason: string }>
	/** the reason of a listen start the native layer refused (read once after a start that did not start); null otherwise. */
	listenRefusal?: () => string | null
	/** Read-only PGP evaluation (pgpRestoreEvaluate). Run when identityPublic answers pgpReady false; never a create. */
	evaluatePgp: () => Promise<PgpEvaluation>
	/** Restores the original identity (pgpRestore). Called only after an evaluation of ok. */
	restorePgp: () => Promise<PgpRestoreOutcome>
	/**
	 * Offline copy: shows or clears the offline copy in the existing retry position. Shown at once on offline case (no local data and
	 * offline or IPFS fault); not counted as a retry. Optional: absent in builds without the copy.
	 */
	setOfflineNotice?: (on: boolean) => void
	/** the unified chat-unavailable state (option A), the same screen as a missing identity capability. */
	showChatUnavailable: () => void
	markChatUiReady?: () => Promise<void> | void
	/**
	 * Schedules another start. Identity `not_ready` uses the identity backoff; `continue` does not count as a failure.
	 */
	retry: (reason: string, kind?: 'failure' | 'continue' | 'not_ready') => void
	/** the closed reason of the listen start (`clear_failed`or `unregister_refused`), read once. Null otherwise. */
	takeIdentityClosed?: () => 'clear_failed' | 'unregister_refused' | null
	/** shows the closed notice with its button. No automatic retry follows. */
	showIdentityClosed?: (reason: 'clear_failed' | 'unregister_refused', eoa: string) => void
	/** Reports the EOA whose native identity actually started; used to release only its matching handoff gate. */
	onChatStarted?: (eoa: string) => void
}

/**
 * Runs one start. Outcomes:
 *  - no_key: G0 (the gate shows the import route; nothing to start).
 *  - not_ready: G1 (init is needed first; the public identity is G2-only, so this start waits for the next attempt).
 *  - pgp_not_ready: G2 but no PGP record yet (the PGP restore has not produced one; no retry from here).
 *  - failed: a transient failure (unreadable answer, no nodes, no entry, listen did not start); the caller may retry.
 */
/**
 * the node list is read here. A failure (or an empty list) is an explicit unavailable state: the chat shows it, and the start is
 * retried. Nothing is passed on as an empty list.
 */
async function readNodesOrUnavailable(deps: ShellChatStartDeps): Promise<nodeInfo[] | null> {
	try {
		const nodes = await deps.getNodes()

		if (nodes.length) return nodes

		deps.log('warn', 'shell chat: the node list is empty: unavailable; the start is retried')
	} catch (err) {

		deps.log('warn', `shell chat: the node list could not be read (${err instanceof Error ? err.message : String(err)}): unavailable; the start is retried`)
	}
	deps.setGossip(false)
	deps.showChatUnavailable()
	deps.retry('node list unavailable')
	return null
}

export async function startShellChatFromNativeIdentity(deps: ShellChatStartDeps): Promise<ShellStartResult> {
	// S-1 (D349): every start entry withdraws the offline copy first. The early returns below do not clear it, so a stale copy would hide their state.
	// Only the PGP evaluation (evaluateMissingPgp) sets it again, and only for the offline case.
	deps.setOfflineNotice?.(false)
	const id = await deps.readIdentity()
	// S16 R3b (J816 1): the native identity must be this page's account. Another account is neutral: no listen, no retry, no notice; a later ready or hello re-enters.
	if (id.kind === 'ok') {
		const pageAccount = (deps.pageAccount?.() ?? '').trim().toLowerCase()
		if (pageAccount && id.eoa.toLowerCase() !== pageAccount) {
			deps.setGossip(false)
			deps.setIdentityPending(false)
			deps.log('warn', 'shell chat: the native identity is another account than this page; no listen is started; a later ready or hello re-enters')
			return 'identity_pending'
		}
	}
	if (id.kind === 'no_key') {
		deps.setGossip(false)
		deps.log('info', 'shell chat: no key on this device (G0); the import route applies')
		return 'no_key'
	}
	if (id.kind === 'not_ready') {
		deps.setGossip(false)
		// A legacy identityPublic not_ready snapshot is neutral. It must not hold the Chat page,
		// start a 180-second retry window, or create a user-facing notice. A later valid hello
		// or native wallet-ready event can re-enter this start and read the current account result.
		deps.setIdentityPending(false)
		deps.log('info', 'shell chat: ignored legacy identityPublic not_ready; no notice or retry; a later ready event can re-enter')
		return 'identity_pending'
	}
	// H27 step 3: a locked wallet is neutral, not a failed try. The start waits for the unlock (the passcode watcher re-enters the start); no counted retry, no notice.
	if (id.kind === 'locked') {
		deps.setGossip(false)
		deps.setIdentityPending(false)
		deps.log('info', 'shell chat: identityPublic locked; no counted retry; the unlock re-enters the start')
		return 'identity_pending'
	}
	if (id.kind !== 'ok') {
		deps.setGossip(false)
		deps.log('warn', `shell chat: identityPublic answered ${id.kind}; the start is retried`)
		// an unanswered identityPublic (the hello or the read not answered yet) is a not_ready read: the cold-start schedule, no counted failure
		deps.retry(`identityPublic ${id.kind}`, id.kind === 'unavailable' ? 'not_ready' : undefined)
		return 'failed'
	}
	deps.setIdentityPending(false)
	if (!id.pgpReady || !id.pgpPublicKeyArmored || !id.ownRouteArmoredPublicKey) {
		deps.setGossip(false)
		if (id.pgpReadyKnown === false) {
			// Deprecated context only. It must not become a page error, retry, or PGP evaluation.
			// A positive identityPublic snapshot above still wins even if this stale false flag is attached.
			deps.log('info', 'shell chat: ignored deprecated pgpReadyKnown=false; no PGP evaluate or retry')
			return 'pgp_not_ready'
		}
		if (confirmedAccounts.has(accountKeyOf(id))) {
			deps.log('info', 'shell chat: already_exists was confirmed for this account; stale pgpReady=false is neutral and does not repeat PGP commands')
			return 'pgp_not_ready'
		}
		deps.log('warn', 'shell chat: pgpReady false; the state is read by pgpRestoreEvaluate (no create, no restore from this flag)')
		return evaluateMissingPgp(deps, accountKeyOf(id))
	}

	// the identity is ready: a notice left by an earlier start of this process (identity pending, set up) is withdrawn
	deps.setOfflineNotice?.(false)
	await deps.markChatUiReady?.()
	const nodes = await readNodesOrUnavailable(deps)
	if (!nodes) return 'failed'
	if (!nodes.length) {
		deps.setGossip(false)
		deps.log('warn', 'shell chat: no CoNET nodes; the start is retried')
		deps.retry('no CoNET nodes')
		return 'failed'
	}
	deps.setAllNodes(nodes)

	const route = id.ownRouteArmoredPublicKey
	const mailboxDomains = deps.mailboxDomainsFor(nodes, route)
	const candidates = nodes.filter((n) => !mailboxDomains.has(n.domain))
	const entryNodes = await deps.pickEntries(candidates.length ? candidates : nodes)

	if (!entryNodes.length) {
		deps.setGossip(false)
		deps.log('warn', 'shell chat: no healthy entry C; the start is retried')
		deps.retry('no healthy entry')
		return 'failed'
	}

	deps.onListenPlanned({ account: id.eoa, routeArmored: route, entryNodes, mailboxDomains })
	const controller = new AbortController()
	deps.onController(controller)
	deps.setGossip(true)
	const started = await deps.startListen({
		ownRouteArmoredPublicKey: route,
		eoaAddress: id.eoa,
		pgpPublicKeyArmored: id.pgpPublicKeyArmored,
		nodes,
		rootSignal: controller.signal,
		onLine: deps.onLine,
		onActivity: deps.onActivity,
		onLog: deps.log,
	})
	if (!started) {
		deps.setGossip(false)
		// the native layer closed the identity module (clear_failed, or unregister_refused after an import). The
		// start does not retry it: the closed notice takes over, with its own button.
		const closed = deps.takeIdentityClosed?.() ?? null
		if (closed) {
			deps.log('warn', `shell chat: the native layer closed the identity (${closed}); no automatic retry, the closed notice is shown`)
			deps.showIdentityClosed?.(closed, id.eoa)
			return 'identity_closed'
		}
		//a refusal of the account is not a failure to retry. No retry, no init loop, and no import or lock page.
		if (deps.listenRefusal?.() === 'address_mismatch') {
			deps.log('warn', 'shell chat: init refused with address_mismatch (G2); the start is not retried')
			return 'identity_mismatch'
		}
		deps.log('warn', 'shell chat: the native listen did not start; the start is retried')
		deps.retry('native listen did not start')
		return 'failed'
	}
	deps.onChatStarted?.(id.eoa)
	return 'started'
}

/**
 * `already_exists`means this account's local identity already matches the backup. The accounts
 * confirmed in this page process are kept here (by account key). For those accounts, later starts in this process send neither
 * pgpRestoreEvaluate nor pgpRestore. A process restart (a cold start) starts with an empty set, so at most one restore per cold start.
 */
const confirmedAccounts = new Set<string>()
/** For tests: a cold start (an empty confirmation set). */
export function resetShellChatStartLoopGuard(): void {
	confirmedAccounts.clear()
}
function accountKeyOf(id: { accountKey?: string; eoa?: string }): string {
	return (id.accountKey || id.eoa || '').trim().toLowerCase()
}

/**
 * pgpReady false: the state is read through the existing evaluate path. A restore runs only after an evaluation of
 * ok, and never from the flag alone. A repeat restore that the native layer refuses as already_exists stops here (no retry loop).
 */
async function evaluateMissingPgp(deps: ShellChatStartDeps, accountKey: string): Promise<ShellStartResult> {
	const ev = await deps.evaluatePgp()
	if (ev.kind === 'unclassified_failed') {
		// Offline copy: failed without failureClass: no local data and offline (or IPFS fault). The copy shows at once; no restore, no counted retry.
		deps.setOfflineNotice?.(true)
		deps.log('info', 'shell chat: pgpRestoreEvaluate failed without failureClass: the offline copy is shown; no restore, no counted retry')
		return 'pgp_not_ready'
	}
	deps.setOfflineNotice?.(false)
	if (ev.kind === 'source_unavailable') {
		deps.log('info', 'shell chat: ignored deprecated pgp_source_unavailable; no PGP notice or retry')
		return 'pgp_not_ready'
	}
	if (ev.kind !== 'evaluated') {
		deps.log('info', ev.kind === 'refused' && ev.code === 'not_ready' ? 'shell chat: ignored deprecated pgpRestoreEvaluate not_ready; no PGP notice or retry' : ev.kind === 'refused' ? `shell chat: pgpRestoreEvaluate refused (${ev.code}); no Chat PGP state is changed` : 'shell chat: pgpRestoreEvaluate unanswered; no Chat PGP state is changed')
		return 'pgp_not_ready'
	}
	if (ev.state === 'first_identity') {
		deps.log('info', 'shell chat: ignored deprecated first_identity evaluation state; SDK initialization proceeds independently')
		return 'pgp_not_ready'
	}
	if (ev.state === 'failed') {
		// J776/J751 (2026-12-08): a failure answer is the no-data value on the shell path: no notice, no retry (pgp_not_ready).
		deps.log('info', 'shell chat: pgpRestoreEvaluate failed on the shell path; treated as no data (no notice, no retry)')
		return 'pgp_not_ready'
	}
	if (ev.state === 'undetermined') {
		deps.log('info', 'shell chat: ignored deprecated undetermined PGP snapshot; no PGP error or retry')
		return 'pgp_not_ready'
	}
	// ok: the native layer verified the backup and the fingerprint; restore the original identity.
	const r = await deps.restorePgp()
	if (r.ok) {
		deps.log('info', 'shell chat: original PGP identity restored; the start is retried')
		deps.retry('pgp restored', 'continue')
		return 'pgp_restored'
	}
	if (r.failure) {
		// J776/J751: every restore failure on the shell path is the no-data value (no notice, no retry); nothing is shown.
		deps.log('info', `shell chat: pgpRestore failure (${r.failure}) on the shell path; treated as no data (no notice, no retry)`)
		return 'pgp_not_ready'
	}
	// already_exists = the local identity already matches the backup and is usable. The account is
	// confirmed for this process (no further pgpRestore), and the start continues once (no notice, no pgp_not_ready).
	if (r.code === 'already_exists') {
		if (accountKey) confirmedAccounts.add(accountKey)
		deps.log('info', 'shell chat: the identity already matches the backup (already_exists); the account is confirmed for this session; the start continues')
		deps.retry('pgp already matches the backup', 'continue')
		return 'pgp_restored'
	}
	if (r.code === 'not_ready') {
		deps.log('info', 'shell chat: ignored deprecated pgpRestore not_ready; no PGP error or retry')
		return 'pgp_not_ready'
	}
	// J75 (PM 2026-12-05; PWA-internal, native interface unchanged): cancelled = the wallet is locked (J58/J41): not an error and not a failure.
	// No counted retry, no error shown, no failure path. The restore is sent again when the unlock event re-enters the start.
	// Behaviour change: before J75, cancelled was a counted retry (deps.retry, returned 'failed').
	if (r.code === 'cancelled') {
		deps.log('info', 'shell chat: pgpRestore cancelled (the wallet is locked); no error, no counted retry; the unlock event re-enters the start')
		return 'pgp_not_ready'
	}
	deps.retry(`pgp restore ${r.code}`)
	return 'failed'
}

/**
 * G1 init from the chain. Off in the integration branch: the entry path (reachNativeWallet) is the only G1 initiator
 * Only one of the two may be enabled; rejected enabling both. Enabling this switch requires the entry
 * path to be disabled in the same change.
 */
export const SHELL_G1_INIT_ENABLED = false
