/**
 * The CoNET infrastructure node table kept by the browser SDK (PWA-internal storage, not shared with the native shells).
 *
 * The table is the CoNET L1 GuardianNodesInfoV6 registry, read from the chain and verified with the same rules as the iOS and
 * Android SDKs. Only a verified read is written; a failed, empty or refused read leaves the stored table untouched. No page-pushed or
 * bundled list is ever written. Storage: IndexedDB database `beamio-infra-nodes`, object store `roster`, key
 * `chain-224422:GuardianNodesInfoV6` (one record, schema 1). Without IndexedDB the table lives in memory for this page only.
 */
import { isAddress, JsonRpcProvider } from 'ethers'
import { readKey, readKeys } from 'openpgp'
import { CONET_MAINNET_CHAIN_ID, CONET_RPC_SECONDARY } from '@/config/chainAddresses'
import { GuardianNodesMainnet, conetDepinProvider } from '@/utils/constants'
import { conetNodeUrl } from '../../vendor/conet-chat-sdk/dist/nodes.js'
import type { VoiceV4NodeSnapshot } from '../../vendor/conet-chat-sdk/dist/voice-v4-runtime.js'

const DB_NAME = 'beamio-infra-nodes'
const STORE_NAME = 'roster'
const RECORD_KEY = 'chain-224422:GuardianNodesInfoV6'
const SCHEMA = 1
const PAGE_SIZE = 400
const MAX_ROWS = 1000
const REGISTRY_HASH = /^0x[0-9a-f]{64}$/i
const ROOT_HASH = /^0x[0-9a-f]{64}$/i
/** Lifetime of a background or caller-driven read. */
const READ_BUDGET_MS = 20_000
/** Lifetime of a read started on demand; the caller waits at most DEMAND_WAIT_MS for it. */
const DEMAND_BUDGET_MS = 12_000
const DEMAND_WAIT_MS = 8_000
/** Full reads are at least this far apart (SDK rule). */
const MIN_READ_GAP_MS = 60_000
const PERIOD_MS = 5 * 60_000
/** A shrink below half of a 20-row-plus table is taken only when a second read 20 minutes later gives the same count. */
const SHRINK_CONFIRM_MS = 20 * 60_000
const FAIL_BACKOFF_BASE_MS = 30_000
const FAIL_BACKOFF_MAX_MS = 15 * 60_000

export type ChainReader = {
	getBlock(tag: 'latest' | number): Promise<{ number: number; hash: string | null } | null>
	send(method: string, params: unknown[]): Promise<unknown>
}
export type ChainReaders = { primary: ChainReader; secondary: ChainReader }
export type PendingShrink = { count: number; firstSeenAt: number }
export type StoredRoster = {
	schema: typeof SCHEMA
	chainId: number
	contract: string
	blockNumber: number
	blockHash: string
	storageRoot: string
	fetchedAt: number
	nodes: nodeInfo[]
	pendingShrink: PendingShrink | null
}
export type RosterStore = { load(): Promise<StoredRoster | null>; save(state: StoredRoster): Promise<void> }
export type RosterDeps = { readers: ChainReaders; store: RosterStore; now: () => number }
type TrustedTable = { blockNumber: number; blockHash: string; nodes: nodeInfo[] }

const contractAddress = (): string => String(GuardianNodesMainnet.target)

/** The ip rule of the SDKs (BeamioSiCipherPost.normalizeIp): IPv4 with four 0–255 parts and no leading zeros, or IPv6 without a dot. */
export function normalizeInfraIp(raw: string): string | null {
	let text = raw.trim()
	if (!text || text.includes('/') || text.includes(' ')) return null
	if (text.startsWith('[') && text.endsWith(']')) text = text.slice(1, -1)
	if (text.includes(':')) {
		if ((text.match(/:/g) ?? []).length < 2 || text.includes('.')) return null
		return text
	}
	const parts = text.split('.')
	if (parts.length !== 4) return null
	for (const part of parts) {
		if (!/^[0-9]{1,3}$/.test(part) || (part.length > 1 && part.startsWith('0'))) return null
		if (Number(part) > 255) return null
	}
	return text
}

export type RelayArmorIdentity = {
	keyId: string
	primaryFingerprint: string
	encSubkeyFingerprint: string
}

const utf8ByteLength = (text: string): number => {
	if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(text).length
	return Buffer.byteLength(text, 'utf8')
}

const countPublicKeyBlocks = (armor: string): number => {
	const begins = armor.match(/-----BEGIN PGP PUBLIC KEY BLOCK-----/g)
	const ends = armor.match(/-----END PGP PUBLIC KEY BLOCK-----/g)
	if (!begins || !ends || begins.length !== ends.length) return -1
	return begins.length
}

/**
 * Five format checks for a relay / registry public-key armor, as defined by the wire contract:
 * OpenPGP public key, exactly one primary key, encryption subkey present, no private block,
 * armor ≤ 8192 UTF-8 bytes. Returns keyID + primary / encryption-subkey fingerprints.
 */
export async function validateRelayArmorFormat(armor: string): Promise<RelayArmorIdentity | null> {
	if (typeof armor !== 'string') return null
	if (utf8ByteLength(armor) > 8192) return null
	if (/PRIVATE KEY/i.test(armor)) return null
	if (countPublicKeyBlocks(armor) !== 1) return null
	try {
		const keys = await readKeys({ armoredKeys: armor })
		if (keys.length !== 1) return null
		const key = keys[0]
		if (key.isPrivate()) return null
		const enc = await key.getEncryptionKey()
		if (!enc) return null
		const keyId = enc.getKeyID().toHex().toLowerCase()
		const primaryFingerprint = key.getFingerprint().toLowerCase()
		const encSubkeyFingerprint = enc.getFingerprint().toLowerCase()
		if (!keyId || !primaryFingerprint || !encSubkeyFingerprint) return null
		return { keyId, primaryFingerprint, encSubkeyFingerprint }
	} catch {
		return null
	}
}

async function encryptionKeyIdOf(armor: string): Promise<string | null> {
	const identity = await validateRelayArmorFormat(armor)
	return identity?.keyId ?? null
}

/**
 * Decode a GuardianNodesInfoV6 row PGP (encodedKey) under the wire-contract rules.
 * ASCII whitespace only; drop last char when length mod 4 === 1; then length must be a
 * multiple of 4 (no auto-pad `=`); RFC 4648 alphabet; trailing `=` only (0–2); canonical
 * re-encode must equal the cleaned input. Failures drop this row only.
 */
export function decodeInfraEncodedKey(raw: string): Buffer | null {
	let s = raw.replace(/[ \t\r\n]+/g, '')
	if (!s) return null
	if (s.length % 4 === 1) s = s.slice(0, -1)
	if (!s || s.length % 4 !== 0) return null
	if (!/^[A-Za-z0-9+/]+={0,2}$/.test(s)) return null
	const eq = s.indexOf('=')
	if (eq !== -1 && /[^=]/.test(s.slice(eq))) return null
	const keyBytes = Buffer.from(s, 'base64')
	if (keyBytes.length === 0) return null
	if (keyBytes.toString('base64') !== s) return null
	return keyBytes
}

/** One row of the registry; null when the row does not qualify (it is dropped, the rest of the table is kept). */
async function qualifyRow(row: unknown): Promise<nodeInfo | null> {
	if (!Array.isArray(row) || row.length < 5) return null
	const [id, encodedKey, domainRaw, ipRaw, region] = row as unknown[]
	if (typeof id !== 'bigint' || id < 0n || !Number.isSafeInteger(Number(id)) ||
		typeof encodedKey !== 'string' || typeof domainRaw !== 'string' ||
		typeof ipRaw !== 'string' || typeof region !== 'string') return null
	const domain = domainRaw.trim()
	if (!conetNodeUrl(domain)) return null
	const ip = normalizeInfraIp(ipRaw)
	if (!ip) return null
	const keyBytes = decodeInfraEncodedKey(encodedKey)
	if (!keyBytes) return null
	if (keyBytes.length > 8192) return null
	const armoredPublicKey = keyBytes.toString('utf8')
	const identity = await validateRelayArmorFormat(armoredPublicKey)
	if (!identity || identity.keyId !== domain.toLowerCase()) return null
	return { domain, armoredPublicKey, nftNumber: Number(id), ip_addr: ip, region }
}

/**
 * One trusted read: every page pinned to the same canonical block, an ABI that decodes, and a non-empty table of qualifying rows.
 * Any page failure, pinned-block move, RPC error or budget expiry returns null for the whole table.
 */
export async function readTrustedGuardianTable(
	primary: ChainReader,
	opts: { stopAt: number; signal: AbortSignal; now?: () => number },
): Promise<TrustedTable | null> {
	const now = opts.now ?? Date.now
	let expired = false
	const current = () => !expired && !opts.signal.aborted && now() < opts.stopAt
	if (!current()) return null
	let timer: ReturnType<typeof setTimeout> | undefined
	let cancel: () => void = () => {}
	try {
		return await Promise.race([
			readPinnedTable(primary, current),
			new Promise<null>(resolve => {
				cancel = () => {
					expired = true
					resolve(null)
				}
				timer = setTimeout(cancel, Math.max(0, opts.stopAt - now()))
				opts.signal.addEventListener('abort', cancel, { once: true })
			}),
		])
	} catch {
		return null
	} finally {
		if (timer !== undefined) clearTimeout(timer)
		opts.signal.removeEventListener('abort', cancel)
	}
}

async function readPinnedTable(primary: ChainReader, current: () => boolean): Promise<TrustedTable | null> {
	const block = await primary.getBlock('latest')
	if (!current() || !block?.hash || !REGISTRY_HASH.test(block.hash) ||
		!Number.isSafeInteger(block.number) || block.number < 0) return null
	const to = contractAddress()
	if (!isAddress(to)) return null
	const blockTag = { blockHash: block.hash, requireCanonical: true }
	const abi = GuardianNodesMainnet.interface
	const nodes = new Map<string, nodeInfo>()
	let total = 0
	for (let start = 0; current(); start += PAGE_SIZE) {
		const data = abi.encodeFunctionData('getAllNodes', [start, PAGE_SIZE])
		const result = await primary.send('eth_call', [{ to, data }, blockTag])
		if (!current() || typeof result !== 'string' || !/^0x(?:[0-9a-f]{2})+$/i.test(result)) return null
		const [page] = abi.decodeFunctionResult('getAllNodes', result)
		if (!Array.isArray(page) || page.length > PAGE_SIZE) return null
		total += page.length
		if (total > MAX_ROWS) return null
		for (const row of page) {
			const node = await qualifyRow(row)
			if (!current()) return null
			if (!node) continue
			const label = node.domain.toLowerCase()
			if (!nodes.has(label)) nodes.set(label, node)
		}
		if (page.length === PAGE_SIZE) continue
		const pinned = await primary.getBlock(block.number)
		if (!current() || pinned?.hash !== block.hash) return null
		if (nodes.size === 0) return null
		return { blockNumber: block.number, blockHash: block.hash, nodes: [...nodes.values()] }
	}
	return null
}

const storageHashOf = (value: unknown): string | null => {
	const hash = (value as { storageHash?: unknown } | null)?.storageHash
	return typeof hash === 'string' && ROOT_HASH.test(hash) ? hash.toLowerCase() : null
}

/** The storage root of the registry contract at the same block from both RPCs; null unless both answer and agree. */
async function crossCheckStorageRoot(
	readers: ChainReaders,
	blockNumber: number,
	stopAt: number,
	signal: AbortSignal,
	now: () => number,
): Promise<string | null> {
	if (signal.aborted) return null
	const to = contractAddress()
	const tag = `0x${blockNumber.toString(16)}`
	let timer: ReturnType<typeof setTimeout> | undefined
	let cancel: () => void = () => {}
	try {
		const proofPromise = Promise.all([
			readers.primary.send('eth_getProof', [to, [], tag]),
			readers.secondary.send('eth_getProof', [to, [], tag]),
		])
		// Silence late rejections if aborted or timed out first.
		proofPromise.catch(() => undefined)
		const raceResult = await Promise.race([
			proofPromise,
			new Promise<null>(resolve => {
				cancel = () => resolve(null)
				timer = setTimeout(cancel, Math.max(0, stopAt - now()))
				signal.addEventListener('abort', cancel, { once: true })
			}),
		])
		if (!raceResult || signal.aborted) return null
		const [first, second] = raceResult
		const a = storageHashOf(first)
		return a !== null && a === storageHashOf(second) ? a : null
	} catch {
		return null
	} finally {
		if (timer !== undefined) clearTimeout(timer)
		signal.removeEventListener('abort', cancel)
	}
}

/**
 * The shrink hold (SDK rule): with 20 or more stored rows, a new table below half is held and taken only when a read 20 minutes
 * later gives the same count. An empty read is always refused.
 */
export function shrinkDecision(
	before: number, after: number, pending: PendingShrink | null, now: number,
): { accept: true; pending: null } | { accept: false; pending: PendingShrink | null; reason: string } {
	if (after === 0) return { accept: false, pending, reason: 'empty read' }
	if (before < 20 || after >= before * 0.5) return { accept: true, pending: null }
	if (pending && pending.count === after) {
		if (now - pending.firstSeenAt >= SHRINK_CONFIRM_MS) return { accept: true, pending: null }
		return { accept: false, pending, reason: 'shrink awaiting confirmation' }
	}
	return { accept: false, pending: { count: after, firstSeenAt: now }, reason: 'shrink needs a second read' }
}

const sameNodes = (a: nodeInfo[], b: nodeInfo[]) => JSON.stringify(a) === JSON.stringify(b)

/** Resolves when the promise settles or after ms, whichever comes first. */
function within(promise: Promise<unknown>, ms: number): Promise<void> {
	return new Promise(resolve => {
		const timer = setTimeout(resolve, ms)
		void promise.then(() => resolve(), () => resolve()).then(() => clearTimeout(timer))
	})
}

export class InfraNodeRoster {
	private state: StoredRoster | null | undefined = undefined
	private loading: Promise<void> | null = null
	private inflight: Promise<boolean> | null = null
	private lastAttemptAt = Number.NEGATIVE_INFINITY
	private failures = 0
	private blockedUntil = 0
	private started = false
	private intervalHandle: ReturnType<typeof setInterval> | null = null
	private visibilityListener: (() => void) | null = null
	private generation = 0
	private backgroundControllers = new Set<AbortController>()
	private saveChain: Promise<void> = Promise.resolve()

	constructor(private readonly deps: RosterDeps) {}

	/** Startup refresh, five-minute timer and foreground refresh. Idempotent; the wiring for foreground is a page listener. */
	start(): Promise<boolean> {
		if (this.started) return Promise.resolve(false)
		this.started = true
		this.intervalHandle = setInterval(() => void this.refresh(), PERIOD_MS)
		if (typeof document !== 'undefined') {
			const listener = () => {
				if (document.visibilityState === 'visible') void this.foreground()
			}
			this.visibilityListener = listener
			document.addEventListener('visibilitychange', listener)
		}
		return this.refresh()
	}

	/** Idempotent teardown: stops periodic/visibility background refresh and invalidates any in-flight refresh. */
	stop(): void {
		this.generation += 1
		this.inflight = null
		for (const ctrl of [...this.backgroundControllers]) {
			try {
				ctrl.abort()
			} catch {
				/* ignore */
			}
		}
		this.backgroundControllers.clear()
		this.started = false
		if (this.intervalHandle !== null) {
			clearInterval(this.intervalHandle)
			this.intervalHandle = null
		}
		if (this.visibilityListener && typeof document !== 'undefined') {
			document.removeEventListener('visibilitychange', this.visibilityListener)
		}
		this.visibilityListener = null
	}

	foreground(): Promise<boolean> {
		return this.refresh()
	}

	/** A V4 call reads the local table; a read only happens while no table exists yet, bounded by the caller's deadline. */
	async snapshotForCall(deadline: number, signal: AbortSignal): Promise<VoiceV4NodeSnapshot | null> {
		await this.ensureLoaded()
		if (!this.state?.nodes.length) {
			const remaining = deadline - this.deps.now()
			if (remaining <= 0 || signal.aborted) return null
			await within(this.refresh(Math.min(DEMAND_BUDGET_MS, remaining)), remaining)
			if (signal.aborted || this.deps.now() >= deadline) return null
		}
		const state = this.state
		if (!state?.nodes.length) return null
		return { blockNumber: state.blockNumber, blockHash: state.blockHash, nodes: state.nodes.map(node => ({ ...node })) }
	}

	/**
	 * Whether a key id is an infrastructure node in the table. A miss refreshes once on demand
	 * (bypassing the 60s gap and failure backoff) and waits at most 8 seconds.
	 */
	async confirmKeyId(keyId: string): Promise<boolean> {
		await this.ensureLoaded()
		if (this.has(keyId)) return true
		await within(this.refresh(DEMAND_BUDGET_MS, { onDemand: true }), DEMAND_WAIT_MS)
		return this.has(keyId)
	}

	/**
	 * Refresh the table. Periodic / foreground refreshes respect MIN_READ_GAP and failure backoff.
	 * On-demand refreshes (relay miss) reuse inflight but bypass gap/backoff so a newly listed node
	 * is not mis-rejected for up to 60s / 15min.
	 */
	async refresh(budgetMs = READ_BUDGET_MS, opts: { onDemand?: boolean } = {}): Promise<boolean> {
		const gen = this.generation
		await this.ensureLoaded()
		if (gen !== this.generation) return false
		if (this.inflight) return this.inflight
		if (!opts.onDemand && !this.allowed(this.deps.now())) return false
		const controller = new AbortController()
		if (!opts.onDemand) this.backgroundControllers.add(controller)
		const run: Promise<boolean> = this.run(budgetMs, gen, controller.signal)
			.catch(() => false)
			.finally(() => {
				if (!opts.onDemand) this.backgroundControllers.delete(controller)
				if (this.inflight === run) this.inflight = null
			})
		this.inflight = run
		return run
	}

	private allowed(now: number): boolean {
		if (now < this.blockedUntil) return false
		if (this.hasTable() && now - this.lastAttemptAt < MIN_READ_GAP_MS) return false
		return true
	}

	private async run(budgetMs: number, gen: number, signal: AbortSignal): Promise<boolean> {
		const { now, readers } = this.deps
		const current = () => !signal.aborted && this.generation === gen
		if (!current()) return false
		const stopAt = now() + budgetMs
		this.lastAttemptAt = now()
		const table = await readTrustedGuardianTable(readers.primary, { stopAt, signal, now })
		if (!table || !current()) return current() ? this.fail(gen) : false
		const prev = this.state
		if (prev && sameNodes(prev.nodes, table.nodes)) {
			await this.save({ ...prev, fetchedAt: now(), pendingShrink: null }, gen)
			return current() ? this.succeed(gen) : false
		}
		const decision = shrinkDecision(prev?.nodes.length ?? 0, table.nodes.length, prev?.pendingShrink ?? null, now())
		if (!decision.accept) {
			if (prev && current()) await this.save({ ...prev, pendingShrink: decision.pending }, gen)
			return false
		}
		const storageRoot = await crossCheckStorageRoot(readers, table.blockNumber, stopAt, signal, now)
		if (!storageRoot || !current()) return current() ? this.fail(gen) : false
		await this.save({
			schema: SCHEMA,
			chainId: CONET_MAINNET_CHAIN_ID,
			contract: contractAddress().toLowerCase(),
			blockNumber: table.blockNumber,
			blockHash: table.blockHash,
			storageRoot,
			fetchedAt: now(),
			nodes: table.nodes,
			pendingShrink: null,
		}, gen)
		return current() ? this.succeed(gen) : false
	}

	private succeed(gen: number): boolean {
		if (this.generation !== gen) return false
		this.failures = 0
		this.blockedUntil = 0
		return true
	}

	private fail(gen: number): boolean {
		if (this.generation !== gen) return false
		this.failures += 1
		const backoff = Math.min(FAIL_BACKOFF_MAX_MS, FAIL_BACKOFF_BASE_MS * 2 ** (this.failures - 1))
		this.blockedUntil = this.deps.now() + backoff
		return false
	}

	private async save(state: StoredRoster, gen: number): Promise<void> {
		if (this.generation !== gen) return
		this.state = state
		const next = this.saveChain.then(async () => {
			if (this.generation !== gen) return
			await this.deps.store.save(state)
		})
		this.saveChain = next.catch(() => undefined)
		try {
			await next
		} catch {
			// The verified table stays in memory for this page even when persistence fails.
		}
	}

	private async ensureLoaded(): Promise<void> {
		if (this.state !== undefined) return
		if (!this.loading) {
			this.loading = this.deps.store.load().then(
				value => { if (this.state === undefined) this.state = value },
				() => { if (this.state === undefined) this.state = null },
			)
		}
		await this.loading
	}

	private hasTable(): boolean {
		return !!this.state && this.state.nodes.length > 0
	}

	private has(keyId: string): boolean {
		return !!this.nodeForKeyId(keyId)
	}

	/** Listed node for a registry keyID / domain, or null. */
	nodeForKeyId(keyId: string): nodeInfo | null {
		const needle = keyId.toLowerCase()
		return this.state?.nodes.find(node => node.domain.toLowerCase() === needle) ?? null
	}
}

/**
 * Browser-internal relay key check: five format checks, keyID + primary fingerprint +
 * encryption-subkey fingerprint must match a listed infrastructure node. Format failures
 * return false (caller maps that to infra_fail / relay_key_check_failed).
 */
export async function relayArmorIsInfrastructureNode(armor: string): Promise<boolean> {
	const identity = await validateRelayArmorFormat(armor)
	if (!identity) return false
	const roster = infraNodeRoster()
	if (!(await roster.confirmKeyId(identity.keyId))) return false
	const listed = roster.nodeForKeyId(identity.keyId)
	if (!listed?.armoredPublicKey) return false
	const listedIdentity = await validateRelayArmorFormat(listed.armoredPublicKey)
	if (!listedIdentity) return false
	return listedIdentity.keyId === identity.keyId
		&& listedIdentity.primaryFingerprint === identity.primaryFingerprint
		&& listedIdentity.encSubkeyFingerprint === identity.encSubkeyFingerprint
}

function isStoredRoster(value: unknown): value is StoredRoster {
	const record = value as Partial<StoredRoster> | null
	return !!record && record.schema === SCHEMA && record.chainId === CONET_MAINNET_CHAIN_ID &&
		typeof record.contract === 'string' && typeof record.blockNumber === 'number' &&
		typeof record.blockHash === 'string' && typeof record.storageRoot === 'string' && Array.isArray(record.nodes)
}

function memoryRosterStore(): RosterStore {
	let value: StoredRoster | null = null
	return {
		load: async () => value,
		save: async state => {
			value = state
		},
	}
}

function idbRosterStore(): RosterStore | null {
	const factory = (globalThis as { indexedDB?: IDBFactory }).indexedDB
	if (!factory) return null
	let opening: Promise<IDBDatabase> | null = null
	const open = (): Promise<IDBDatabase> => {
		if (!opening) {
			opening = new Promise<IDBDatabase>((resolve, reject) => {
				const request = factory.open(DB_NAME, SCHEMA)
				request.onupgradeneeded = () => {
					if (!request.result.objectStoreNames.contains(STORE_NAME)) request.result.createObjectStore(STORE_NAME)
				}
				request.onsuccess = () => {
					const db = request.result
					db.onversionchange = () => {
						db.close()
						opening = null
					}
					resolve(db)
				}
				request.onerror = () => reject(request.error)
				request.onblocked = () => reject(new Error('infra node table database blocked'))
			}).catch(error => {
				opening = null
				throw error
			})
		}
		return opening
	}
	const run = async <T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
		const db = await open()
		return new Promise<T>((resolve, reject) => {
			const tx = db.transaction(STORE_NAME, mode)
			const request = work(tx.objectStore(STORE_NAME))
			tx.oncomplete = () => resolve(request.result)
			tx.onerror = () => reject(tx.error)
			tx.onabort = () => reject(tx.error ?? new Error('infra node table transaction aborted'))
		})
	}
	return {
		load: async () => {
			const value: unknown = await run('readonly', store => store.get(RECORD_KEY))
			return isStoredRoster(value) ? value : null
		},
		save: async state => {
			await run('readwrite', store => store.put(state, RECORD_KEY))
		},
	}
}

function defaultDeps(overrides: Partial<RosterDeps>): RosterDeps {
	return {
		readers: overrides.readers ?? {
			primary: conetDepinProvider as unknown as ChainReader,
			secondary: new JsonRpcProvider(CONET_RPC_SECONDARY, CONET_MAINNET_CHAIN_ID, {
				staticNetwork: true,
				batchMaxCount: 1,
			}) as unknown as ChainReader,
		},
		store: overrides.store ?? idbRosterStore() ?? memoryRosterStore(),
		now: overrides.now ?? Date.now,
	}
}

let singleton: InfraNodeRoster | null = null
let browserSessionEpoch = 0
let browserSessionRevoked = false

const INFRA_NODE_SESSION_INVALIDATE_SYMBOL = Symbol.for('beamio:infraNodeSessionInvalidate')

export function infraNodeRoster(): InfraNodeRoster {
	if (!singleton) singleton = new InfraNodeRoster(defaultDeps({}))
	return singleton
}

/** Stop the active infra node roster without triggering lazy creation. */
export function stopInfraNodeRoster(): void {
	if (!singleton) return
	singleton.stop()
}

export function beginBrowserInfraNodeSession(): number {
	browserSessionRevoked = false
	browserSessionEpoch += 1
	return browserSessionEpoch
}

export function clearBrowserInfraNodeSessionRevocation(): void {
	browserSessionRevoked = false
}

export function isBrowserInfraNodeSessionRevoked(): boolean {
	return browserSessionRevoked
}

export function isBrowserInfraNodeSessionCurrent(epoch: number): boolean {
	return !browserSessionRevoked && browserSessionEpoch === epoch
}

export function startInfraNodeRosterForSession(epoch: number): Promise<boolean> {
	if (!isBrowserInfraNodeSessionCurrent(epoch)) return Promise.resolve(false)
	return infraNodeRoster().start()
}

export function invalidateBrowserInfraNodeSession(_reason?: string): void {
	browserSessionRevoked = true
	browserSessionEpoch += 1
	stopInfraNodeRoster()
}

;(globalThis as Record<symbol, unknown>)[INFRA_NODE_SESSION_INVALIDATE_SYMBOL] = invalidateBrowserInfraNodeSession

/** Test-only: replace the roster and its sources. Not a host or shell API. */
export function resetInfraNodeTableForTests(overrides: Partial<RosterDeps> = {}): void {
	singleton?.stop()
	browserSessionEpoch = 0
	browserSessionRevoked = false
	singleton = new InfraNodeRoster(defaultDeps(overrides))
}
