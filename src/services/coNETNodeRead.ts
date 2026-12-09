/**
 * The CoNET node list read from the chain (the Guardian registry). Two readers use it: the chat start keeps the last good list when a read
 * fails, and the identity-only init reads fresh only : a cached list is never sent to the init.
 */
import { isAddress } from 'ethers'
import { readKey } from 'openpgp'
import { GuardianNodesMainnet, conetDepinProvider } from '@/utils/constants'
import { conetNodeUrl } from '../../vendor/conet-chat-sdk/dist/nodes.js'
import type { VoiceV4NodeSnapshot } from '../../vendor/conet-chat-sdk/dist/voice-v4-runtime.js'

const registryBlockHash = /^0x[0-9a-f]{64}$/i
const VOICE_NODE_PAGE_SIZE = 400

/** Fresh Guardian state for a single browser call. Never fall back to a cached chat roster. */
export async function readVoiceV4NodeSnapshot(deadline: number, signal: AbortSignal): Promise<VoiceV4NodeSnapshot | null> {
	const stopAt = Math.min(deadline, Date.now() + 12_000)
	let expired = false
	const current = () => !expired && !signal.aborted && Date.now() < stopAt
	if (!current()) return null

	let timer: ReturnType<typeof setTimeout> | undefined
	let cancel: () => void = () => {}
	try {
		return await Promise.race([
			(async () => {
				const block = await conetDepinProvider.getBlock('latest')
				if (!current() || !block?.hash || !registryBlockHash.test(block.hash) ||
					!Number.isSafeInteger(block.number) || block.number < 0) return null

				const to = GuardianNodesMainnet.target
				if (typeof to !== 'string' || !isAddress(to)) return null
				const blockTag = { blockHash: block.hash, requireCanonical: true }
				const abi = GuardianNodesMainnet.interface
				const nodes = new Map<string, nodeInfo>()
				for (let start = 0; current(); start += VOICE_NODE_PAGE_SIZE) {
					const data = abi.encodeFunctionData('getAllNodes', [start, VOICE_NODE_PAGE_SIZE])
					const result: unknown = await conetDepinProvider.send('eth_call', [{ to, data }, blockTag])
					if (!current() || typeof result !== 'string' || !/^0x(?:[0-9a-f]{2})+$/i.test(result)) return null
					const [page] = abi.decodeFunctionResult('getAllNodes', result)
					if (!Array.isArray(page) || page.length > VOICE_NODE_PAGE_SIZE) return null
					for (const row of page) {
						const [id, encodedKey, domain, ipAddress, region] = row
						if (typeof id !== 'bigint' || !Number.isSafeInteger(Number(id)) || id < 0n ||
							typeof encodedKey !== 'string' || typeof domain !== 'string' ||
							typeof ipAddress !== 'string' || typeof region !== 'string') return null
						// An unregistered route has no label or PGP key and cannot serve Voice.
						if (domain === '' && encodedKey === '') continue
						if (!conetNodeUrl(domain) || !/^[A-Za-z0-9+/]+={0,2}$/.test(encodedKey)) return null
						const keyBytes = Buffer.from(encodedKey, 'base64')
						if (keyBytes.toString('base64').replace(/=+$/, '') !== encodedKey.replace(/=+$/, '')) return null
						const armoredPublicKey = keyBytes.toString('utf8')
						const key = await readKey({ armoredKey: armoredPublicKey })
						if (!current() || (await key.getEncryptionKey()).getKeyID().toHex() !== domain.toLowerCase()) return null
						if (!current()) return null
						const label = domain.toLowerCase()
						if (nodes.has(label)) return null
						nodes.set(label, { domain, armoredPublicKey, nftNumber: Number(id), ip_addr: ipAddress, region })
					}
					if (page.length === VOICE_NODE_PAGE_SIZE) continue
					const pinned = await conetDepinProvider.getBlock(block.number)
					if (!current() || pinned?.hash !== block.hash) return null
					return { blockNumber: block.number, blockHash: block.hash, nodes: [...nodes.values()] }
				}
				return null
			})(),
			new Promise<null>(resolve => {
				cancel = () => {
					expired = true
					resolve(null)
				}
				timer = setTimeout(cancel, stopAt - Date.now())
				signal.addEventListener('abort', cancel, { once: true })
			}),
		])
	} catch {
		return null
	} finally {
		if (timer !== undefined) clearTimeout(timer)
		signal.removeEventListener('abort', cancel)
	}
}

export type NodeListOutcome = { ok: true; nodes: nodeInfo[] } | { ok: false }

/** A read that succeeded (possibly with zero nodes) or failed (timeout, RPC error). */
export const loadCoNETNodesOutcome = async (): Promise<{ ok: true; nodes: nodeInfo[] } | { ok: false }> => {
	let timer: ReturnType<typeof setTimeout> | undefined
	try {
		const _nodes = await Promise.race([
			(async () => {
				const [_nodes1, _nodes2] = await Promise.all([
					GuardianNodesMainnet.getAllNodes(0, 400),
					GuardianNodesMainnet.getAllNodes(400, 800),
				])
				return [..._nodes1, ..._nodes2]
			})(),
			new Promise<never>((_, reject) => {
				timer = setTimeout(() => reject(new Error('getAllNodes timeout')), 15_000)
			}),
		])
		const Guardian_Nodes: nodeInfo[] = []
		for (let i = 0; i < _nodes.length; i++) {
			const node = _nodes[i]
			const domain: string = node[2]
			if (!conetNodeUrl(domain)) continue
			const id = parseInt(node[0].toString())
			const pgpString: string = Buffer.from(node[1], 'base64').toString()
			const ipAddr: string = node[3]
			const region: string = node[4]
			Guardian_Nodes.push({
				ip_addr: ipAddr,
				armoredPublicKey: pgpString,
				domain,
				nftNumber: id,
				region,
			})
		}
		return { ok: true, nodes: Guardian_Nodes }
	} catch {
		return { ok: false }
	} finally {
		if (timer !== undefined) clearTimeout(timer)
	}
}


/**
 * The node list for the identity-only init: a fresh read only. An unavailable read and an empty list both return [], and the init then
 * omits the `nodes` key (the native layer keeps its stored nodes). Accepted records retain their registry fields.
 */
export const readNodeListForInit = async (): Promise<nodeInfo[]> => {
	const outcome = await loadCoNETNodesOutcome()
	return outcome.ok ? outcome.nodes : []
}
