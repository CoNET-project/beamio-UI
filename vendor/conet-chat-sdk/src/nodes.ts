/**
 * Node selection + health helpers. Runtime-agnostic (Worker-safe: uses `fetch`,
 * `globalThis` timers). Ported from SilentPassUI `services/chat.ts` with window.* removed.
 *
 * Routing rule reminder: send business payloads to entry A ≠ mailbox B; listen via
 * entry C ≠ B. Mailbox B is identified by matching the contact route armored key.
 * Client → entry uses HTTPS by default (PWA mixed-content). Never set
 * `X-CoNET-Hop-Sigs` on these requests.
 */

import type { NodeInfo } from './types.js'

const NODE_LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/

/** The registry supplies a single ASCII DNS label, never a host, IP or URL. */
export function conetNodeUrl(domain: unknown, path: '/' | '/post' = '/post', https = true): string | null {
	if (typeof domain !== 'string' || !NODE_LABEL.test(domain)) return null
	const label = domain.toLowerCase()
	if (label.startsWith('xn--')) return null
	const hostname = `${label}.conet.network`
	const origin = `${https ? 'https' : 'http'}://${hostname}`
	try {
		const url = new URL(origin + path)
		if (url.origin !== origin || url.hostname !== hostname || url.pathname !== path || url.search || url.hash) return null
		return url.href
	} catch {
		return null
	}
}

/** SI developer guide `postUrl`: validates the registry label before returning the URL. */
export function postUrl(domain: string, https = true): string {
	const url = conetNodeUrl(domain, '/post', https)
	if (!url) throw new Error('invalid_conet_node')
	return url
}

export const getRandomNode = (allNodes: NodeInfo[]): NodeInfo | null => {
	if (!allNodes.length) return null
	return allNodes[Math.floor(Math.random() * allNodes.length)]
}

/** Random n distinct nodes (used for send fan-out / presence). */
export const getRandomNodes = (allNodes: NodeInfo[], n: number): NodeInfo[] => {
	if (!allNodes.length || n <= 0) return []
	const shuffled = [...allNodes].sort(() => Math.random() - 0.5)
	return shuffled.slice(0, Math.min(n, shuffled.length))
}

export const normalizeArmoredKey = (v?: string): string => (v || '').replace(/\r/g, '').trim()

/**
 * True when the node carries a PGP public key. An entry without one cannot take
 * the outer wrap, so it is never a listen or send target (no unwrapped send).
 */
export const hasEntryPgpKey = (node: { armoredPublicKey?: string } | null | undefined): boolean =>
	normalizeArmoredKey(node?.armoredPublicKey).includes('BEGIN PGP PUBLIC KEY BLOCK')

/** Mailbox B nodes = nodes whose armored public key equals the contact route key. */
export const pickRouteNodesByArmoredKey = (
	nodes: NodeInfo[],
	routerArmoredPublicKey: string,
): NodeInfo[] => {
	const target = normalizeArmoredKey(routerArmoredPublicKey)
	if (!target) return []
	return nodes.filter((n) => normalizeArmoredKey(n.armoredPublicKey) === target)
}

/**
 * Rule 19: an entry is never the recipient's mailbox nor the sender's own
 * mailbox. Domains of every node serving one of these route keys.
 */
export const mailboxDomainsFor = (nodes: NodeInfo[], ...routeKeys: Array<string | undefined>): Set<string> => {
	const out = new Set<string>()
	for (const key of routeKeys) {
		for (const n of pickRouteNodesByArmoredKey(nodes, key || '')) if (n.domain) out.add(n.domain)
	}
	return out
}

/** Keep the signed relay identifier, while treating equivalent DNS labels as one host. */
export function pickVoiceV4Nodes(nodes: readonly NodeInfo[], ...routeKeys: string[]): NodeInfo[] {
	const valid = nodes.filter(node => conetNodeUrl(node.domain))
	const mailboxKeys = new Set(routeKeys.map(normalizeArmoredKey))
	const unavailable = new Set(valid
		.filter(node => mailboxKeys.has(normalizeArmoredKey(node.armoredPublicKey)))
		.map(node => node.domain.toLowerCase()))
	return valid.filter(node => {
		const label = node.domain.toLowerCase()
		if (!hasEntryPgpKey(node) || unavailable.has(label)) return false
		unavailable.add(label)
		return true
	})
}

const GOSSIP_HEALTH_TTL_MS = 120_000
const gossipHealthyCache = new Map<string, number>()

export const markGossipNodeHealthy = (domain: string): void => {
	gossipHealthyCache.set(domain, Date.now() + GOSSIP_HEALTH_TTL_MS)
}
export const markGossipNodeBad = (domain: string): void => {
	gossipHealthyCache.delete(domain)
}
export const isGossipNodeHealthy = (domain: string): boolean => (gossipHealthyCache.get(domain) || 0) > Date.now()

async function postWithTimeout(url: string, init: RequestInit, timeoutMs = 12_000): Promise<Response> {
	const ctrl = new AbortController()
	const t = setTimeout(() => ctrl.abort(), timeoutMs)
	try {
		return await fetch(url, { ...init, signal: ctrl.signal, redirect: 'error' })
	} finally {
		clearTimeout(t)
	}
}

export { postWithTimeout }

const probeGossipNode = async (node: NodeInfo, timeoutMs = 4_000): Promise<boolean> => {
	// GET / only — never OPTIONS /post. Init samples up to 10 entries; SI 404 on a
	// partial first record used to paint Chrome red even when the node was fine.
	// Listen POST still does the real CORS preflight.
	const url = conetNodeUrl(node.domain, '/')
	if (!url) return false
	try {
		const res = await postWithTimeout(
			url,
			{ method: 'GET', headers: { Accept: 'text/html' } },
			timeoutMs,
		)
		if (res.status >= 200 && res.status < 400) {
			markGossipNodeHealthy(node.domain)
			return true
		}
	} catch {
		/* ignore */
	}
	markGossipNodeBad(node.domain)
	return false
}

/**
 * Background warm-up of the healthy cache, so a pick returns at once instead of
 * probing then. Runs only while the worker runs (page open and not paused): a
 * tick every 20 s keeps about [GOSSIP_WARM_TARGET] healthy nodes, re-checking the
 * ones about to expire. Probes are the same bare `GET /`: no wallet, no identity.
 */
const GOSSIP_WARM_TARGET = 8
const GOSSIP_WARM_TICK_MS = 20_000
let gossipWarmTimer: ReturnType<typeof setInterval> | null = null
let gossipWarmBusy = false

export const warmGossipNodesOnce = async (nodes: NodeInfo[]): Promise<void> => {
	if (gossipWarmBusy || !nodes.length) return
	gossipWarmBusy = true
	try {
		const now = Date.now()
		const eligible = nodes.filter(node => conetNodeUrl(node.domain))
		const healthy = eligible.filter((n) => isGossipNodeHealthy(n.domain))
		// Refresh the two closest to expiry, and add enough new ones to reach the target.
		const expiring = healthy
			.filter((n) => (gossipHealthyCache.get(n.domain) || 0) - now < GOSSIP_HEALTH_TTL_MS / 3)
			.slice(0, 2)
		const need = Math.max(0, GOSSIP_WARM_TARGET - healthy.length + expiring.length)
		const fresh = getRandomNodes(eligible.filter((n) => !isGossipNodeHealthy(n.domain)), Math.min(need + 2, 8))
		await Promise.all([...expiring, ...fresh].map((n) => probeGossipNode(n)))
	} finally {
		gossipWarmBusy = false
	}
}

/** Start (or keep) the warm loop over `getNodes()`; returns a stop function. */
export const startGossipWarm = (getNodes: () => NodeInfo[]): (() => void) => {
	stopGossipWarm()
	void warmGossipNodesOnce(getNodes())
	gossipWarmTimer = setInterval(() => void warmGossipNodesOnce(getNodes()), GOSSIP_WARM_TICK_MS)
	return stopGossipWarm
}

export const stopGossipWarm = (): void => {
	if (gossipWarmTimer) clearInterval(gossipWarmTimer)
	gossipWarmTimer = null
}

export const pickHealthyGossipNodes = async (nodes: NodeInfo[]): Promise<NodeInfo[]> => {
	const eligible = nodes.filter(node => conetNodeUrl(node.domain))
	if (!eligible.length) return []
	const cached = eligible.filter((n) => isGossipNodeHealthy(n.domain))
	if (cached.length >= 2) return cached
	// Too few warm: use what is warm now and top up in the background.
	if (cached.length === 1) {
		void warmGossipNodesOnce(nodes)
		return cached
	}
	const sample = getRandomNodes(eligible, Math.min(10, eligible.length))
	const checks = await Promise.all(sample.map(async (node) => ({ node, ok: await probeGossipNode(node) })))
	return checks.filter((n) => n.ok).map((n) => n.node)
}

/** Pick up to n entry nodes for gossip send (healthy preferred, exclude mailbox B). */
export const pickGossipEntryNodesForSend = async (
	pool: NodeInfo[],
	n = 4,
	excludeDomains?: Set<string>,
): Promise<NodeInfo[]> => {
	// Entries without a PGP key are skipped: they cannot be wrapped to (2.4).
	const keyed = pool.filter(node => conetNodeUrl(node.domain) && hasEntryPgpKey(node))
	const excluded = new Set(Array.from(excludeDomains ?? [], domain => domain.toLowerCase()))
	const filtered = keyed.filter(node => !excluded.has(node.domain.toLowerCase()))
	if (!filtered.length) return []
	const healthy = await pickHealthyGossipNodes(filtered)
	const source = healthy.length >= 2 ? healthy : filtered
	return getRandomNodes(source, Math.min(n, source.length))
}

/** Per-attempt wait for an answer, and entries tried, for one delivery. */
export const POST_ATTEMPT_TIMEOUT_MS = 8_000
export const POST_MAX_ENTRIES = 4
const POST_TOTAL_BUDGET_MS = 25_000

/** A 2xx whose JSON body says `{ "ok": false }` is a failure too. */
export const isExplicitFailureBody = (text: string): boolean => {
	try {
		const parsed = JSON.parse(text.trim()) as unknown
		return !!parsed && typeof parsed === 'object' && (parsed as { ok?: unknown }).ok === false
	} catch {
		return false
	}
}

/**
 * Deliver one ciphertext through ONE entry at a time; try the next entry only
 * when this one clearly failed: connection error or reset before an answer,
 * non-2xx, a `{ ok: false }` body, or no answer within `timeoutMs`. A
 * timed-out POST may still have arrived; retrying is safe because the mailbox
 * keeps one copy per ciphertext and clients dedupe by `sendId`.
 */
export async function postArmorOneEntryAtATime(args: {
	nodes: NodeInfo[]
	exclude: Set<string>
	/** JSON body for this entry (e.g. armor wrapped to that entry's key). */
	buildBody: (node: NodeInfo) => Promise<string>
	maxAttempts?: number
	timeoutMs?: number
}): Promise<{ ok: boolean; body: string; domain?: string; attempts: number }> {
	const tried = new Set(args.exclude)
	const maxAttempts = Math.max(1, args.maxAttempts ?? POST_MAX_ENTRIES)
	const started = Date.now()
	let attempts = 0
	while (attempts < maxAttempts && Date.now() - started < POST_TOTAL_BUDGET_MS) {
		const [node] = await pickGossipEntryNodesForSend(args.nodes, 1, tried)
		if (!node) break
		tried.add(node.domain)
		attempts++
		try {
			const body = await args.buildBody(node)
			const left = POST_TOTAL_BUDGET_MS - (Date.now() - started)
			const res = await postWithTimeout(postUrl(node.domain), {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body,
				referrerPolicy: 'no-referrer',
			}, Math.max(1_000, Math.min(args.timeoutMs ?? POST_ATTEMPT_TIMEOUT_MS, left)))
			if (!res.ok) {
				markGossipNodeBad(node.domain)
				continue
			}
			const text = await res.text().catch(() => '')
			if (isExplicitFailureBody(text)) continue
			markGossipNodeHealthy(node.domain)
			return { ok: true, body: text, domain: node.domain, attempts }
		} catch {
			markGossipNodeBad(node.domain)
		}
	}
	return { ok: false, body: '', attempts }
}
