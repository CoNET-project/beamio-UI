/**
 * This account's mailbox nodes, for the entry choice of a mailbox query. An entry is never the queried contact's mailbox nor this
 * account's own. Known: from the live listen and the cached chain record, or else from a chain read. A node is the mailbox's when it
 * serves the record's route key, or when its domain's first label is the record's route key ID. Known means at least one node of the
 * list is identified this way; a chain read that confirms the account has no mailbox means there is nothing to leave out. A mailbox the
 * account should have but that identifies no node of the list, and a read that fails, are unknown: the query is skipped for this round
 * and the last value stays.
 */
export type OwnMailboxKnowledge = { known: true; domains: string[] } | { known: false }

export type OwnMailboxRead = { chainId: string; armor: string } | 'unreachable' | 'unregistered'

/** The route key ID a node's domain, or a chain record, names. */
export const mailboxKeyLabel = (domainOrKeyId: string): string => String(domainOrKeyId || '').split('.')[0].trim().toUpperCase()

export type OwnMailboxHeld = { chainId: string; armor: string }

export interface OwnMailboxForQueryDeps<Node extends { domain?: string }> {
	/** The own mailbox domains of this wallet's live listen (empty before it is planned, and for any other wallet's listen). */
	liveDomains: (wallet: string) => string[]
	/** The cached chain record of this wallet, or null. */
	cachedRecord: (wallet: string) => OwnMailboxHeld | null
	readChain: (wallet: string) => Promise<OwnMailboxRead>
	remember: (wallet: string, chainId: string, armor: string) => void
	/** The domains of the nodes that serve this route key. */
	domainsFor: (nodes: Node[], routeArmor: string) => string[]
	now?: () => number
}

/** Engineering default: after a read that gave nothing, the next one waits this long. */
export const OWN_MAILBOX_RETRY_MS = 30_000

export function createOwnMailboxForQuery<Node extends { domain?: string }>(deps: OwnMailboxForQueryDeps<Node>) {
	const now = deps.now ?? (() => Date.now())
	/** One read at a time per wallet: queries for many contacts start together. */
	const reading = new Map<string, Promise<OwnMailboxRead>>()
	const unknownSince = new Map<string, number>()

	/**
	 * The own mailbox domains, when at least one node of the list is identified as the mailbox's: by the live listen's domain, by the
	 * record's route key, or by the record's route key ID. Null when none is.
	 */
	const identify = (nodes: Node[], live: string[], record: OwnMailboxHeld | null): string[] | null => {
		const labels = new Set([...live, record?.chainId ?? ''].map(mailboxKeyLabel).filter(Boolean))
		const byLabel = nodes.map((n) => n.domain ?? '').filter((domain) => !!domain && labels.has(mailboxKeyLabel(domain)))
		const byKey = record?.armor ? deps.domainsFor(nodes, record.armor).filter(Boolean) : []
		if (!byLabel.length && !byKey.length) return null
		return [...new Set([...live, ...byLabel, ...byKey])]
	}

	/** What is known without a read, or null. */
	const held = (wallet: string, nodes: Node[]): string[] | null => {
		const live = deps.liveDomains(wallet).filter(Boolean)
		const cached = deps.cachedRecord(wallet)
		if (!live.length && !cached) return null
		return identify(nodes, live, cached)
	}

	const read = (wallet: string): Promise<OwnMailboxRead> => {
		let pending = reading.get(wallet)
		if (!pending) {
			pending = Promise.resolve()
				.then(() => deps.readChain(wallet))
				.catch((): OwnMailboxRead => 'unreachable')
				.finally(() => reading.delete(wallet))
			reading.set(wallet, pending)
		}
		return pending
	}

	return async function ownMailboxForQuery(wallet: string, nodes: Node[]): Promise<OwnMailboxKnowledge> {
		if (!wallet) return { known: false }
		const before = held(wallet, nodes)
		if (before) return { known: true, domains: before }
		const since = unknownSince.get(wallet)
		if (since !== undefined && now() - since < OWN_MAILBOX_RETRY_MS) return { known: false }
		const answer = await read(wallet)
		if (typeof answer === 'object') {
			if (answer.armor) deps.remember(wallet, answer.chainId, answer.armor)
			// the listen can have been planned while the read was on its way: it counts as well
			const found = identify(nodes, deps.liveDomains(wallet).filter(Boolean), answer)
			if (found) {
				unknownSince.delete(wallet)
				return { known: true, domains: found }
			}
		}
		const after = held(wallet, nodes)
		if (after) {
			unknownSince.delete(wallet)
			return { known: true, domains: after }
		}
		if (answer === 'unregistered') {
			unknownSince.delete(wallet)
			return { known: true, domains: [] }
		}
		unknownSince.set(wallet, now())
		return { known: false }
	}
}
