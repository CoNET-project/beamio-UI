/**
 * The CoNET node list read from the chain (the Guardian registry). Two readers use it: the chat start keeps the last good list when a read
 * fails, and the identity-only init reads fresh only : a cached list is never sent to the init. The V4 node snapshot is served from the
 * verified persistent table (infraNodeTable.ts); a page-pushed or bundled list is never a source.
 */
import { GuardianNodesMainnet } from '@/utils/constants'
import { conetNodeUrl } from '../../vendor/conet-chat-sdk/dist/nodes.js'
import type { VoiceV4NodeSnapshot } from '../../vendor/conet-chat-sdk/dist/voice-v4-runtime.js'
import { infraNodeRoster } from './infraNodeTable'

/** The node snapshot for one V4 call: the local verified table first; a read happens only while no table exists yet. */
export async function readVoiceV4NodeSnapshot(deadline: number, signal: AbortSignal): Promise<VoiceV4NodeSnapshot | null> {
	return infraNodeRoster().snapshotForCall(deadline, signal)
}

export type NodeListOutcome = { ok: true; nodes: nodeInfo[] } | { ok: false }

export type PresenceNodeReadResult =
	| { status: 'ok'; nodes: nodeInfo[] }
	| { status: 'empty' }
	| { status: 'failed'; reason: 'aborted' | 'read_failed' }

async function readCoNETNodesOutcome(signal?: AbortSignal): Promise<PresenceNodeReadResult> {
	if (signal?.aborted) {
		return { status: 'failed', reason: 'aborted' }
	}
	let timer: ReturnType<typeof setTimeout> | undefined
	let onAbort: (() => void) | undefined
	try {
		const raceBranches: Promise<unknown[]>[] = [
			(async () => {
				const [_nodes1, _nodes2] = await Promise.all([
					GuardianNodesMainnet.getAllNodes(0, 400),
					GuardianNodesMainnet.getAllNodes(400, 800),
				])
				if (!Array.isArray(_nodes1) || !Array.isArray(_nodes2)) {
					throw new Error('invalid_node_rows')
				}
				return [..._nodes1, ..._nodes2]
			})(),
			new Promise<never>((_, reject) => {
				timer = setTimeout(() => reject(new Error('getAllNodes timeout')), 15_000)
			}),
		]
		if (signal) {
			raceBranches.push(
				new Promise<never>((_, reject) => {
					onAbort = () => reject(new Error('aborted'))
					signal.addEventListener('abort', onAbort, { once: true })
				}),
			)
		}
		const _nodes = await Promise.race(raceBranches)
		if (signal?.aborted) {
			return { status: 'failed', reason: 'aborted' }
		}
		const Guardian_Nodes: nodeInfo[] = []
		for (let i = 0; i < _nodes.length; i++) {
			const node = _nodes[i] as unknown[]
			const domain = typeof node?.[2] === 'string' ? node[2] : ''
			if (!conetNodeUrl(domain)) continue
			const rawId = node[0]
			const id = parseInt(
				typeof rawId === 'bigint' || typeof rawId === 'number' || typeof rawId === 'string'
					? rawId.toString()
					: String(rawId ?? ''),
			)
			const pgpString = typeof node[1] === 'string' ? Buffer.from(node[1], 'base64').toString() : ''
			const ipAddr = typeof node[3] === 'string' ? node[3] : ''
			const region = typeof node[4] === 'string' ? node[4] : ''
			Guardian_Nodes.push({
				ip_addr: ipAddr,
				armoredPublicKey: pgpString,
				domain,
				nftNumber: id,
				region,
			})
		}
		if (!Guardian_Nodes.length) {
			return { status: 'empty' }
		}
		return { status: 'ok', nodes: Guardian_Nodes }
	} catch {
		return { status: 'failed', reason: signal?.aborted ? 'aborted' : 'read_failed' }
	} finally {
		if (timer !== undefined) clearTimeout(timer)
		if (signal && onAbort) signal.removeEventListener('abort', onAbort)
	}
}

/** A read that succeeded (possibly with zero nodes) or failed (timeout, RPC error). */
export const loadCoNETNodesOutcome = async (): Promise<NodeListOutcome> => {
	const result = await readCoNETNodesOutcome()
	if (result.status === 'ok') return { ok: true, nodes: result.nodes }
	if (result.status === 'empty') return { ok: true, nodes: [] }
	return { ok: false }
}

/**
 * Presence-round registry read with cancellation support and explicit empty/failed discrimination.
 * Never falls back to cached or last-good node lists.
 */
export const loadCoNETNodesForPresence = async (opts?: { signal?: AbortSignal }): Promise<PresenceNodeReadResult> =>
	readCoNETNodesOutcome(opts?.signal)


/**
 * The node list for the identity-only init: a fresh read only. An unavailable read and an empty list both return [], and the init then
 * omits the `nodes` key (the native layer keeps its stored nodes). Accepted records retain their registry fields.
 */
export const readNodeListForInit = async (): Promise<nodeInfo[]> => {
	const outcome = await loadCoNETNodesOutcome()
	return outcome.ok ? outcome.nodes : []
}
