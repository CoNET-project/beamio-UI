import { ethers } from 'ethers'
import { CONET_MAINNET_CHAIN_ID, CONET_RPC_URL } from '@/config/chainAddresses'

export class ConetRpcTimeoutError extends Error {
	constructor(operation: string, timeoutMs: number) {
		super(`CoNET RPC timeout (${timeoutMs}ms): ${operation}`)
		this.name = 'ConetRpcTimeoutError'
	}
}

export interface CreateConetRpcProviderOptions {
	chainId?: number
	name?: string
}

/**
 * Create a static-network ethers JsonRpcProvider for CoNET RPC calls.
 * Passing an explicit Network as both constructor network and `staticNetwork` avoids
 * ethers' async `eth_chainId` auto-detection and background 1s retry timer (`_start()`).
 */
export function createConetRpcProvider(
	url = CONET_RPC_URL,
	opts?: CreateConetRpcProviderOptions,
): ethers.JsonRpcProvider {
	const chainId = opts?.chainId ?? CONET_MAINNET_CHAIN_ID
	const name = opts?.name ?? 'conet'
	const network = new ethers.Network(name, chainId)
	return new ethers.JsonRpcProvider(url, network, { staticNetwork: network })
}

export function destroyProviderSafely(
	provider: { destroy?: () => void } | null | undefined,
): void {
	if (!provider || typeof provider.destroy !== 'function') return
	try {
		provider.destroy()
	} catch {
		/* ignore provider teardown fault */
	}
}

export interface WithConetRpcProviderOptions extends CreateConetRpcProviderOptions {
	url?: string
	timeoutMs?: number
	operation?: string
}

/**
 * Run a bounded RPC task against a single-use static CoNET JsonRpcProvider and
 * unconditionally destroy the provider when the task settles, throws, or times out.
 */
export async function withConetRpcProvider<T>(
	fn: (provider: ethers.JsonRpcProvider) => Promise<T>,
	opts?: WithConetRpcProviderOptions,
): Promise<T> {
	const provider = createConetRpcProvider(opts?.url ?? CONET_RPC_URL, opts)
	let timer: ReturnType<typeof setTimeout> | undefined
	try {
		const work = Promise.resolve().then(() => fn(provider))
		if (!opts?.timeoutMs || opts.timeoutMs <= 0) {
			return await work
		}
		// Prevent late unhandled rejection if the timeout branch settles first.
		work.catch(() => undefined)
		const timeoutPromise = new Promise<never>((_, reject) => {
			timer = setTimeout(() => {
				reject(new ConetRpcTimeoutError(opts.operation ?? 'conet_rpc', opts.timeoutMs!))
			}, opts.timeoutMs)
		})
		return await Promise.race([work, timeoutPromise])
	} finally {
		if (timer !== undefined) clearTimeout(timer)
		destroyProviderSafely(provider)
	}
}
