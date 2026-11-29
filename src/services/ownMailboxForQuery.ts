/**
 * This account's mailbox nodes, for the entry choice of a mailbox query. An entry is never the queried contact's mailbox nor this
 * account's own. Known: from the live listen and the cached chain record, or else from a chain read. A chain read that confirms the
 * account has no mailbox means there is nothing to leave out. A mailbox the account should have but that is not known yet, and a read
 * that fails, are unknown: the query is skipped for this round and the last value stays.
 */
export type OwnMailboxKnowledge = { known: true; domains: string[] } | { known: false }

export type OwnMailboxRead = { chainId: string; armor: string } | 'unreachable' | 'unregistered'

export interface OwnMailboxForQueryDeps<Node> {
	/** The own mailbox domains of the live listen (empty before it is planned). */
	liveDomains: () => string[]
	/** The route key of the cached chain record of this wallet, or ''. */
	cachedArmor: (wallet: string) => string
	readChain: (wallet: string) => Promise<OwnMailboxRead>
	remember: (wallet: string, chainId: string, armor: string) => void
	/** The domains of the nodes that serve this route key. */
	domainsFor: (nodes: Node[], routeArmor: string) => string[]
	now?: () => number
}

/** Engineering default: after a read that gave nothing, the next one waits this long. */
export const OWN_MAILBOX_RETRY_MS = 30_000

export function createOwnMailboxForQuery<Node>(deps: OwnMailboxForQueryDeps<Node>) {
	const now = deps.now ?? (() => Date.now())
	/** One read at a time per wallet: queries for many contacts start together. */
	const reading = new Map<string, Promise<OwnMailboxRead>>()
	const unknownSince = new Map<string, number>()

	/** What is known without a read, or null. */
	const held = (wallet: string, nodes: Node[]): string[] | null => {
		const live = deps.liveDomains().filter(Boolean)
		const cached = deps.cachedArmor(wallet)
		if (!live.length && !cached) return null
		return [...new Set([...live, ...(cached ? deps.domainsFor(nodes, cached) : [])])]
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
		if (typeof answer === 'object' && answer.armor) deps.remember(wallet, answer.chainId, answer.armor)
		// the listen can have been planned while the read was on its way: it counts as well
		const live = deps.liveDomains().filter(Boolean)
		if (typeof answer === 'object' && answer.armor) {
			unknownSince.delete(wallet)
			return { known: true, domains: [...new Set([...live, ...deps.domainsFor(nodes, answer.armor)])] }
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
