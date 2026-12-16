/**
 * Gossip core — runs entirely inside the Worker. All `openpgp` encrypt/decrypt
 * happens here so the main thread never blocks (root cause of the multi-second
 * freeze in SilentPassUI `services/chat.ts` L945-955 inbound decrypt).
 *
 * Ported from SilentPassUI `services/chat.ts`:
 * - `startGossip` (SSE connect/reconnect, entry health, single in-flight read)
 * - inbound decrypt → emit host-ready line
 * - `sendMessage` (encrypt → POST to entry A ≠ B)
 * - `wallet_online_query` presence (encrypt to mailbox B route key, POST via C ≠ B)
 *
 * Routing rules preserved (repo `conet-p2p-mailbox-routing-protocol`,
 * `beamio-conet-chat-protocol`, `src/docs/gitbook/l0/si-developer-guide.md`):
 * listen encrypted to mailbox B route key via entry C ≠ B with `mailbox_listen`;
 * business payload encrypted to recipient EOA user PGP via entry A ≠ B; ACK
 * encrypted to mailbox B route key. Each POST wraps inner armor to **that entry's**
 * route public key. Clients never set `X-CoNET-Hop-Sigs`.
 */

import {
	createMessage,
	decrypt,
	decryptKey,
	encrypt,
	enums,
	readKey,
	readMessage,
	readPrivateKey,
	type PrivateKey,
} from 'openpgp'
import { ethers } from 'ethers'
import { createAccountSigning, type AccountSignFn, type AccountSigning } from '../signer.js'

import {
	VOICE_MAX_FRAME_B64,
	type ChatRoute,
	type GroupInboundEvent,
	type GroupIssueRosterRequest,
	type GroupIssueRosterResult,
	type GroupIssueTombstoneRequest,
	type GroupIssueTombstoneResult,
	type GroupMemberV1,
	type GroupSendRequest,
	type GroupSendResult,
	type GroupRosterV1,
	type NodeInfo,
	type PresenceEvent,
	type StatusEvent,
	type VoiceFrame,
} from '../types.js'
import type { WorkerInitPayload } from '../protocol.js'
import {
	getRandomNode,
	getRandomNodes,
	markGossipNodeBad,
	markGossipNodeHealthy,
	pickGossipEntryNodesForSend,
	pickHealthyGossipNodes,
	hasEntryPgpKey,
	pickRouteNodesByArmoredKey,
	isGossipNodeHealthy,
	startGossipWarm,
	stopGossipWarm,
	mailboxDomainsFor,
	postArmorOneEntryAtATime,
	conetNodeUrl,
	postUrl,
	postWithTimeout,
} from '../nodes.js'
import { createMailboxStreamKey, isSealedMailboxFrame, openMailboxStreamFrame } from '../mailbox-stream.js'
import { base64ToUtf8, keccakUtf8, utf8ToBase64 } from '../crypto.js'
import { chatEnvelope } from '../wire.js'
import {
	GROUP_V1_MAX_MEMBERS,
	assertGroupRosterV1,
	classifyGroupPlaintext,
	createGroupMessageV1,
	createPaddedGroupDeliveryPacket,
	groupRosterHash,
	looksLikeGroupText,
	normalizeGroupAddress,
	signGroupObject,
} from '../group.js'
import type { GroupTombstoneV1 } from '../types.js'
import { armorToString, buildPostBody, encryptOpaqueVoiceCommand, encryptRouteCommand, encryptVoiceChunkLiteral, wrapArmorToEntryRoute, wrapArmorToMailboxWork } from '../envelope.js'

/**
 * Step timeouts of the SSE start (R76-3, R77). A step that does not answer in time fails with a named error (`sign_timeout` or
 * `wrap_timeout`). The start-up path logs the class and retries with the existing backoff; a wrap timeout relaunches the listen like any
 * other connect failure. Key material is never part of these messages.
 */
export const LISTEN_SIGN_TIMEOUT_MS = 20_000
export const WRAP_TIMEOUT_MS = 10_000

export type ListenStep = 'sign' | 'wrap'

export class ListenStepError extends Error {
	constructor(readonly step: ListenStep) {
		super(`${step}_timeout`)
		this.name = 'ListenStepError'
	}
}

/** Rejects with ListenStepError(step) when `p` has not settled within `ms`. The late result of `p` is ignored. */
export function withStepTimeout<T>(p: Promise<T>, step: ListenStep, ms: number): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined
	return Promise.race([
		p,
		new Promise<never>((_, reject) => {
			timer = setTimeout(() => reject(new ListenStepError(step)), ms)
		}),
	]).finally(() => clearTimeout(timer))
}

/** The class of a start-up error for the log: a named step timeout, a failed fetch, or other (message not logged). */
export function listenErrorClass(ex: unknown): 'sign_timeout' | 'wrap_timeout' | 'fetch_failed' | 'other' {
	if (ex instanceof ListenStepError) return ex.step === 'sign' ? 'sign_timeout' : 'wrap_timeout'
	const msg = (ex as { message?: unknown })?.message
	if (typeof msg === 'string' && /failed to fetch|networkerror|fetch failed/i.test(msg)) return 'fetch_failed'
	return 'other'
}

/**
 * A message that may be shown or logged (R79): armor blocks, long hex and long base64 runs are removed, and the text is cut.
 * Used only for the `other` class; the named classes never carry a message.
 */
export function sanitizeErrorMessage(msg: string): string {
	return String(msg ?? '')
		.replace(/-----BEGIN PGP[\s\S]*?-----END PGP[^\n]*/g, '[armor]')
		.replace(/0x[0-9a-fA-F]{8,}/g, '0x…')
		.replace(/[A-Za-z0-9+/=_-]{32,}/g, '…')
		.slice(0, 120)
}

/** The start-up error log line: the class for every named class; the sanitized message only for `other`. */
export function listenErrorLogLine(ex: unknown): string {
	const cls = listenErrorClass(ex)
	if (cls !== 'other') return `startListen error [${cls}]`
	const msg = (ex as { message?: unknown })?.message
	return `startListen error [other]: ${sanitizeErrorMessage(typeof msg === 'string' ? msg : String(ex))}`
}

/** The status reason: the class only. The raw message is never a status reason (R79). */
export function listenStatusReason(ex: unknown): string {
	return listenErrorClass(ex)
}
import {
	VOICE_KIND_AUDIO,
	VOICE_KIND_CONTROL,
	VOICE_KIND_VIDEO,
	aesDecryptV1,
	aesEncryptV1,
	base64ToBytes,
	bytesToBase64,
	locatorFromSessionId,
	openVoiceChunk,
	sealVoiceChunk,
} from '../voice-channel-v2.js'
import { buildVoiceListenV3, type VoiceCallV3Config, type VoiceOwnChannel } from '../voice-v3.js'
import type { VoiceCallV4Config, VoiceV4Active, VoiceV4NodeRefresh, VoiceV4Terminal } from '../voice-v4-runtime.js'
import { VoiceV4Session } from './voice-v4-session.js'
import { postUntilPeerChannel } from '../voice-peer-wait.js'
import {
	DEFAULT_VIDEO_REORDER_DELAY_MS,
	DEFAULT_VOICE_REORDER_DELAY_MS,
	VoiceFrameReorderBuffer,
	type VoiceConflictEvent,
	type VoiceFrameChunk,
	type VoiceGapEvent,
} from '../voice-reorder.js'
import { VoiceEntryPool } from '../voice-entry-pool.js'

/** One v3 channel: locator and keys as bytes. */
type VoiceV3Chan = { sid: string; locator: Uint8Array; key: Uint8Array; wk: Uint8Array }

/** Voice protocol v3 call state in the worker (memory only, never logged). */
type VoiceV3State = {
	cfg: VoiceCallV3Config
	uiKey: Uint8Array
	/** Domains of both mailboxes: never a relay or an entry for this call. */
	avoidDomains: Set<string>
	own: Record<'voice' | 'video', VoiceV3Chan & {
		wire: VoiceOwnChannel
		relay: NodeInfo
		controller: AbortController | null
		ready: boolean
		reopenTimer: ReturnType<typeof setTimeout> | null
		reopenAttempt: number
	}>
	peer: Record<'voice' | 'video', VoiceV3Chan & { relay: NodeInfo | null }>
	/** The peer knows our relays (callee: from the accept; caller: after channel_ready). */
	relaysAnnounced: boolean
	announcing: boolean
	txOk: number
	rx: number
	miss: number
	stopped: boolean
	/**
	 * Entries for this call's chunks: random candidates, frames only on those
	 * within 50 ms of the fastest, still a different entry each frame. Rebuilt
	 * for every call (`voice-entry-pool.ts`).
	 */
	entryPool: VoiceEntryPool<NodeInfo>
}

/** Callbacks the worker entry wires to `postMessage`. */
export interface GossipEmit {
	message(line: string, armorHash: string | undefined, plain: boolean, viaDomain?: string): void
	group(payload: GroupInboundEvent): void
	voiceFrame(payload: VoiceFrame): void
	voiceV4Terminal?(payload: VoiceV4Terminal): void
	voiceV4Active?(payload: VoiceV4Active): void
	voiceGap(payload: VoiceGapEvent): void
	voiceConflict(payload: VoiceConflictEvent): void
	status(status: StatusEvent['status'], detail?: string): void
	log(level: 'info' | 'warn' | 'error', message: string): void
	presence(payload: PresenceEvent): void
}

interface TimeoutConfig {
	connectTimeout: number
	idleTimeout: number
	readOperationTimeout: number
	retryDelay: number
}

const GOSSIP_STOP_REASONS = new Set([
	'root_stop',
	'replaced_by_new_connection',
	'component_unmount',
	'relaunching',
	'connect_failed',
	'foreground_resume',
	'background_pause',
	'destroy',
])

function extractGossipListingBlockHeight(payload: unknown): string | null {
	if (!payload || typeof payload !== 'object') return null
	const epoch = (payload as Record<string, unknown>).epoch
	if (epoch == null) return null
	if (typeof epoch === 'number' && Number.isFinite(epoch)) return String(Math.trunc(epoch))
	if (typeof epoch === 'string' && epoch.trim()) return epoch.trim()
	return null
}

function isGossipListingLivenessFrame(payload: unknown): boolean {
	if (!payload || typeof payload !== 'object') return false
	const row = payload as Record<string, unknown>
	return typeof row.ipaddress === 'string' || 'nodeWallets' in row
}

const INBOUND_WRAPPER_KEYS = ['data', 'message', 'payload', 'body', 'text'] as const

export function findInboundArmor(value: unknown, depth = 0): string {
	if (depth > 5) return ''
	if (typeof value === 'string') {
		const text = value.trim()
		// Return the armor exactly as the mailbox stored it: the ACK hash is
		// keccak256 of that string, and a trimmed copy (e.g. a voice offer that
		// ends with a newline) never matches, so the mailbox kept replaying it.
		if (/^-----BEGIN PGP MESSAGE-----/i.test(text)) return value
		if (text.startsWith('{') || text.startsWith('[')) {
			try {
				return findInboundArmor(JSON.parse(text), depth + 1)
			} catch {
				return ''
			}
		}
		// A few mailbox relays wrap the armor in base64 before placing it in
		// their JSON envelope. Decode only bounded, plausible base64 strings;
		// never treat arbitrary text as a candidate.
		if (text.length >= 32 && /^[A-Za-z0-9+/=_-]+$/.test(text)) {
			try {
				const normalized = text.replace(/-/g, '+').replace(/_/g, '/')
				const decoded = base64ToUtf8(normalized).trim()
				if (decoded && decoded !== text) {
					return findInboundArmor(decoded, depth + 1)
				}
			} catch {
				/* not base64 */
			}
		}
	}
	if (!value || typeof value !== 'object') return ''
	const row = value as Record<string, unknown>
	for (const key of INBOUND_WRAPPER_KEYS) {
		const found = findInboundArmor(row[key], depth + 1)
		if (found) return found
	}
	return ''
}

function parseInboundJson(value: string): unknown {
	let current: unknown = value
	for (let depth = 0; depth <= 5; depth += 1) {
		if (typeof current !== 'string') return current
		const text = current.trim()
		try {
			const parsed = JSON.parse(text) as unknown
			if (parsed && typeof parsed === 'object') return parsed
		} catch {
			/* try base64 below */
		}
		try {
			const decoded = base64ToUtf8(text).trim()
			if (decoded && decoded !== text) {
				current = decoded
				continue
			}
		} catch {
			/* not base64 */
		}
		return current
	}
	return current
}

export class GossipCore {
	private cfg: WorkerInitPayload | null = null
	private nodes: NodeInfo[] = []
	private routes: ChatRoute[] = []
	private wallet: AccountSigning | null = null
	private pgpPrivateKey: PrivateKey | null = null
	private userPgpKeyID = ''
	private listenController: AbortController | null = null
	/** This listen's mailbox stream key (memory only, never logged). */
	private listenStreamKey: CryptoKey | null = null
	private listenStreamFailures = 0
	/**
	 * Voice protocol v3 call (paid channels): this side's voice and video SSEs on
	 * relays it picked, and the peer's two channels it sends to. Incoming
	 * chunks are re-keyed to the page's own AES key, so the page code stays as is.
	 */
	private voiceV3: VoiceV3State | null = null
	/** v3 state after a stop: a reconnect reopens the same channels. */
	private voiceV3Retained: VoiceV3State | null = null
	private voiceV4: VoiceV4Session | null = null
	private readonly voiceReorder = new VoiceFrameReorderBuffer({
		// Voice jitter ~120ms; video fragment groups ~200ms. Do not skip_ahead
		// immediately when a later seq arrives first — wait then timeout.
		reorderDelayMs: DEFAULT_VOICE_REORDER_DELAY_MS,
		videoReorderDelayMs: DEFAULT_VIDEO_REORDER_DELAY_MS,
		onEvent: (event) => {
			if (event.type === 'frame') this.emit.voiceFrame(event.frame as VoiceFrame)
			if (event.type === 'gap') this.emit.voiceGap(event.gap)
			if (event.type === 'conflict') this.emit.voiceConflict(event.conflict)
		},
	})
	private lastActivityAt = 0
	private paused = false
	private pgpReady: Promise<void> = Promise.resolve()
	private ackContext: {
		routerArmoredPublicKey: string
		entryNodes: NodeInfo[]
		mailboxDomains: string[]
	} | null = null

	constructor(
		private readonly emit: GossipEmit,
		/** Host signer: every account signature is asked of the host; the worker holds no key. */
		private readonly signRequest: AccountSignFn,
		private readonly refreshVoiceNodes?: VoiceV4NodeRefresh,
	) {}

	async init(payload: WorkerInitPayload): Promise<void> {
		this.cfg = payload
		this.nodes = (payload.nodes || []).filter(node => conetNodeUrl(node.domain))
		this.routes = payload.routes || []
		this.wallet = createAccountSigning(payload.identity.eoaAddress, this.signRequest)
		this.paused = false
		// Keep entries warm while the worker runs, so picks return at once.
		startGossipWarm(() => this.nodes)
		// Unlocking the PGP key can take longer than the client init budget.
		// Returning here lets the worker stay alive; voice listen waits for
		// the same promise instead of being told the relay could not open.
		this.emit.log('info', 'chat worker accepted init')
		this.pgpReady = this.openPgpAndListen(payload)
		void this.pgpReady
	}

	private async openPgpAndListen(payload: WorkerInitPayload): Promise<void> {
		this.emit.log(
			'info',
			`chat worker init pgpArmor=${payload.identity.pgpPrivateKeyArmored.length} passphrase=${payload.identity.pgpPassphrase ? 'set' : 'empty'}`,
		)
		const pk = await Promise.race([
			readPrivateKey({ armoredKey: payload.identity.pgpPrivateKeyArmored }),
			new Promise<never>((_, reject) => {
				setTimeout(() => reject(new Error('pgp key open timed out')), 20_000)
			}),
		])
		this.emit.log('info', `chat worker pgp key decrypted=${pk.isDecrypted()}`)
		this.pgpPrivateKey = pk.isDecrypted()
			? pk
			: await decryptKey({ privateKey: pk, passphrase: payload.identity.pgpPassphrase || '' })
		this.emit.log('info', 'chat worker pgp decrypt ready')
		if (payload.identity.pgpPublicKeyArmored) {
			try {
				const keyObj = await readKey({ armoredKey: payload.identity.pgpPublicKeyArmored })
				this.userPgpKeyID = keyObj.getKeyIDs()[1].toHex().toUpperCase()
			} catch {
				/* keyID optional */
			}
		}
		if (!this.paused) await this.startListen()
	}

	setNodes(nodes: NodeInfo[]): void {
		if (nodes?.length) this.nodes = nodes.filter(node => conetNodeUrl(node.domain))
	}

	setRoutes(routes: ChatRoute[]): void {
		this.routes = routes || []
	}

	pause(): void {
		this.paused = true
		stopGossipWarm()
		this.clearListen('background_pause')
		this.parkVoiceV3()
		this.voiceReorder.clear()
		this.lastActivityAt = 0
		this.emit.status('paused')
	}

	resume(): void {
		if (!this.paused && this.listenController && !this.listenController.signal.aborted) return
		this.paused = false
		startGossipWarm(() => this.nodes)
		void this.startListen()
	}

	destroy(): void {
		void this.voiceV4?.stop(false)
		this.voiceV4 = null
		stopGossipWarm()
		this.clearListen('destroy')
		this.parkVoiceV3()
		this.voiceV3Retained = null
		this.voiceReorder.clear()
		this.wallet = null
		this.pgpPrivateKey = null
		this.cfg = null
	}

	private clearListen(reason: string): void {
		if (this.listenController) {
			try {
				this.listenController.abort(reason)
			} catch {
				/* ignore */
			}
			this.listenController = null
		}
	}

	// ---- Listen (dedicated Mailbox B route, entry C ≠ B) -------------------------
	private async startListen(): Promise<void> {
		if (this.paused) return
		if (!this.cfg || !this.wallet || !this.pgpPrivateKey) return
		if (this.listenController && !this.listenController.signal.aborted) {
			this.emit.log('info', 'listen skipped: SSE already live')
			return
		}
		this.listenController = null

		// Resolve mailbox B route from the identity's own route (host injects own route key).
		const ownRouteKey = this.cfg.identity.ownRouteArmoredPublicKey || ''
		const routeNodes = pickRouteNodesByArmoredKey(this.nodes, ownRouteKey)
		if (!ownRouteKey || !routeNodes.length) {
			// Ask host to refresh nodes; retry shortly.
			this.emit.log('warn', 'listen: no route node for own mailbox key; awaiting nodes')
			this.emit.status('reconnecting', 'awaiting_route_nodes')
			setTimeout(() => void this.startListen(), 6_000)
			return
		}
		const mailboxDomains = new Set(routeNodes.map((n) => n.domain))

		this.emit.status('connecting')
		const controller = new AbortController()
		this.listenController = controller
		const rootSignal = controller.signal

		try {
			const instanceId =
				typeof crypto.randomUUID === 'function'
					? crypto.randomUUID()
					: utf8ToBase64(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))))
			// Fresh stream key per listen: B seals every frame with it, so the
			// entry relaying the SSE cannot read the recipient key ID.
			const streamKey = await createMailboxStreamKey()
			const innerArmor = await withStepTimeout(encryptRouteCommand(
				this.wallet,
				{
					command: 'mailbox_listen',
					walletAddress: this.wallet.address,
					instanceId,
					streamKey: streamKey.base64,
				},
				ownRouteKey,
			), 'sign', LISTEN_SIGN_TIMEOUT_MS)
			this.listenStreamKey = streamKey.key
			this.listenStreamFailures = 0

			const keyed = this.nodes.filter(hasEntryPgpKey)
			const entryCandidates = keyed.filter((n) => !mailboxDomains.has(n.domain))
			const healthyNodes = await pickHealthyGossipNodes(entryCandidates.length ? entryCandidates : keyed)
			if (!healthyNodes.length) {
				this.emit.log('warn', 'listen: no healthy entry C; retry')
				this.emit.status('reconnecting', 'no_entry_c')
				this.clearListen('connect_failed')
				setTimeout(() => void this.startListen(), 6_000)
				return
			}
			this.ackContext = {
				routerArmoredPublicKey: ownRouteKey,
				entryNodes: healthyNodes,
				mailboxDomains: [...mailboxDomains],
			}

			this.spawnGossip(healthyNodes, innerArmor, rootSignal)
		} catch (ex) {
			this.emit.log('error', listenErrorLogLine(ex))
			this.clearListen('connect_failed')
			this.emit.status('error', listenStatusReason(ex))
			setTimeout(() => void this.startListen(), 6_000)
		}
	}

	private spawnGossip(
		nodes: NodeInfo[],
		innerArmor: string,
		rootSignal: AbortSignal,
		timeoutConfig?: Partial<TimeoutConfig>,
		reconnectAttempt = 0,
	): void {
		if (rootSignal.aborted) return
		if (!nodes.length) return
		const node = getRandomNode(nodes)!
		const config: TimeoutConfig = {
			connectTimeout: 12_000,
			// Mailbox B keepalives are bounded at 60–180s. Keep enough margin
			// for transport/proxy jitter before declaring the SSE idle.
			idleTimeout: 240_000,
			readOperationTimeout: 20_000,
			retryDelay: 2_000,
			...timeoutConfig,
		}
		const url = conetNodeUrl(node.domain)
		if (!url) return
		const controller = new AbortController()
		const onRootAbort = () => controller.abort('root_stop')
		rootSignal.addEventListener('abort', onRootAbort)

		let isRelaunching = false
		/** Mailbox B spoke on this stream (a frame opened with the stream key). */
		let heardMailbox = false
		const triggerRelaunch = (reason?: string) => {
			if (rootSignal.aborted) return
			if (isRelaunching) return
			isRelaunching = true
			rootSignal.removeEventListener('abort', onRootAbort)
			try {
				controller.abort('relaunching')
			} catch {
				/* ignore */
			}
			if (heardMailbox) {
				// B registered this listen under its instanceId. Reusing the same
				// command on another entry lets the old socket's late close remove the
				// new session at B: open a new listen (new instanceId and stream key).
				this.emit.log('info', `listen dropped after B answered (reason=${reason || 'stream_end'}); new listen`)
				if (this.listenController?.signal === rootSignal) {
					this.listenController.abort('relisten')
					this.listenController = null
				}
				setTimeout(() => void this.startListen(), 500)
				return
			}
			const nextAttempt = reconnectAttempt + 1
			const delay = Math.min(30_000, Math.round(config.retryDelay * Math.pow(1.6, Math.min(nextAttempt, 8))))
			setTimeout(() => {
				if (rootSignal.aborted) return
				this.emit.log('info', `reconnecting entry C attempt=${nextAttempt} reason=${reason || 'stream_end'}`)
				const remaining = nodes.filter((n) => n.domain !== node.domain)
				this.spawnGossip(remaining.length ? remaining : nodes, innerArmor, rootSignal, timeoutConfig, nextAttempt)
			}, delay)
		}

		let connectTimer: ReturnType<typeof setTimeout> | null = null
		let idleTimer: ReturnType<typeof setTimeout> | null = null
		const resetIdle = () => {
			if (idleTimer) clearTimeout(idleTimer)
			idleTimer = setTimeout(() => controller.abort('idle_timeout'), config.idleTimeout)
		}

		void (async () => {
			let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
			let pendingRead: Promise<ReadableStreamReadResult<Uint8Array>> | null = null
			try {
				connectTimer = setTimeout(() => controller.abort('connect_timeout'), config.connectTimeout)
				const armored = await withStepTimeout(wrapArmorToEntryRoute(innerArmor, node.armoredPublicKey), 'wrap', WRAP_TIMEOUT_MS)
				const res = await fetch(url, {
					method: 'POST',
					headers: {
						'Content-Type': 'application/json;charset=UTF-8',
						Accept: 'text/event-stream',
						Connection: 'keep-alive',
					},
					body: JSON.stringify(buildPostBody(armored)),
					signal: controller.signal,
					cache: 'no-store',
					redirect: 'error',
				})
				if (connectTimer) clearTimeout(connectTimer)
				if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`)
				markGossipNodeHealthy(node.domain)
				this.lastActivityAt = Date.now()
				reconnectAttempt = 0
				// HTTP 200 only means entry C took the request. 'listening' is reported
				// when mailbox B's sealed handshake frame arrives (handleInbound).
				reader = res.body.getReader()
				const decoder = new TextDecoder('utf-8')
				let buffer = ''
				resetIdle()

				while (true) {
					// eslint-disable-next-line no-throw-literal -- string stop-reason protocol (see resolveAbortReason)
					if (rootSignal.aborted) throw 'root_stop'
					if (controller.signal.aborted) throw controller.signal.reason
					let readResult: ReadableStreamReadResult<Uint8Array>
					let readTimer: ReturnType<typeof setTimeout> | undefined
					try {
						if (!pendingRead) pendingRead = reader.read()
						const timeoutPromise = new Promise<never>((_, reject) => {
							readTimer = setTimeout(() => reject(new Error('read_operation_timeout')), config.readOperationTimeout)
						})
						readResult = await Promise.race([pendingRead, timeoutPromise])
						pendingRead = null
					} catch (readErr: unknown) {
						if ((readErr as Error)?.message === 'read_operation_timeout') {
							// eslint-disable-next-line no-throw-literal -- string stop-reason protocol (see resolveAbortReason)
							if (rootSignal.aborted) throw 'root_stop'
							if (controller.signal.aborted) throw controller.signal.reason
							continue
						}
						pendingRead = null
						throw readErr
					} finally {
						if (readTimer) clearTimeout(readTimer)
					}

					const { value, done } = readResult
					if (done) break
					resetIdle()
					reconnectAttempt = 0
					this.lastActivityAt = Date.now()
					buffer += decoder.decode(value, { stream: true })

					let idx: number
					while ((idx = buffer.indexOf('\r\n\r\n')) !== -1 || (idx = buffer.indexOf('\n\n')) !== -1) {
						const isFour = buffer.substring(idx, idx + 4) === '\r\n\r\n'
						const separatorLen = isFour ? 4 : 2
						const block = buffer.slice(0, idx)
						buffer = buffer.slice(idx + separatorLen)
						const lines = block.split('\n')
						const dataLines = lines.filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trimStart())
						const payload = (dataLines.length ? dataLines.join('\n') : block).trim()
						if (!payload) continue
						const frame = await this.openListenFrame(payload)
						if (!frame) continue
						heardMailbox = true
						await this.handleInbound(frame, node.domain, rootSignal)
					}
				}
				triggerRelaunch('server_closed')
			} catch (err: unknown) {
				if (connectTimer) clearTimeout(connectTimer)
				if (idleTimer) clearTimeout(idleTimer)
				const msg = this.resolveAbortReason(err, controller, rootSignal)
				if (GOSSIP_STOP_REASONS.has(msg)) return
				if ((err as { name?: string })?.name === 'AbortError' && rootSignal.aborted) return
				if ((err as { name?: string })?.name !== 'AbortError') {
					this.emit.log('warn', `SSE error (${node.domain}): ${sanitizeErrorMessage(msg)}`)
				}
				if (msg === 'connect_timeout' || msg === 'idle_timeout' || msg === 'Failed to fetch') {
					markGossipNodeBad(node.domain)
				}
				triggerRelaunch(msg)
			} finally {
				rootSignal.removeEventListener('abort', onRootAbort)
				if (reader) {
					try {
						await reader.cancel()
						reader.releaseLock()
					} catch {
						/* ignore */
					}
				}
			}
		})()
	}

	private resolveAbortReason(err: unknown, controller: AbortController, rootSignal: AbortSignal): string {
		if (typeof err === 'string' && err) return err
		const signalReason = controller.signal.reason ?? rootSignal.reason
		if (typeof signalReason === 'string' && signalReason) return signalReason
		if (err && typeof err === 'object' && 'message' in err && typeof (err as Error).message === 'string') {
			return (err as Error).message
		}
		return 'unknown'
	}

	/**
	 * Open one mailbox SSE frame with this listen's stream key. Every mailbox
	 * seals every frame; anything else (plain JSON, a frame that does not open)
	 * is dropped. Contents are never logged.
	 */
	private async openListenFrame(payload: string): Promise<string | null> {
		const key = this.listenStreamKey
		const opened = key && isSealedMailboxFrame(payload) ? await openMailboxStreamFrame(key, payload) : null
		if (opened === null) {
			this.listenStreamFailures++
			this.emit.log('warn', `mailbox frame did not open (${this.listenStreamFailures})`)
			return null
		}
		this.listenStreamFailures = 0
		return opened
	}

	private async handleInbound(rawData: string, viaDomain: string, _rootSignal: AbortSignal): Promise<void> {
		const trimmedRaw = rawData.trim()
		let data: Record<string, unknown> | null = null
		try {
			const parsed = JSON.parse(trimmedRaw) as unknown
			if (parsed && typeof parsed === 'object') {
				data = parsed as Record<string, unknown>
			}
		} catch {
			// Some mailbox/entry implementations deliver the SSE `data:` value
			// as the armored PGP message itself. Keep that compatibility path;
			// do not require JSON before attempting decryption.
		}
		if (data && isGossipListingLivenessFrame(data) && extractGossipListingBlockHeight(data)) {
			// Liveness/listing frame: no business payload, but proves the SSE is alive.
			// Refresh internal activity + surface a heartbeat so the host can keep its
			// own foreground/background staleness timer fresh (parity with the old
			// main-thread noteGossipActivity() that fired on every frame).
			this.lastActivityAt = Date.now()
			this.emit.status('listening', 'heartbeat')
			return
		}
		if (data?.type === 'mailbox_keepalive') {
			this.lastActivityAt = Date.now()
			this.emit.status('listening', 'heartbeat')
			return
		}
		// Mailbox B's first frame: `{status:200, kind:'mailbox', instanceId, nodeWallet, }`.
		if (data?.kind === 'mailbox') {
			this.lastActivityAt = Date.now()
			this.emit.status('listening', 'handshake')
			return
		}
		try {
			if (data?.type === 'voice_frame_v1') {
				const frame = typeof data.frameTimestamp === 'number' ? { ...data, timestamp: data.frameTimestamp } : data
				this.voiceReorder.push(frame as unknown as VoiceFrameChunk)
				return
			}
			// Mailbox relays can add several JSON envelopes. Walk only a bounded
			// set of wrapper keys; never log or forward the plaintext/ciphertext.
			const armored = findInboundArmor(data ?? trimmedRaw)
			if (armored && /^-----BEGIN PGP MESSAGE-----/i.test(armored.trimStart())) {
				this.emit.log('info', `inbound PGP candidate bytes=${armored.length} via=${viaDomain}`)
				const msg = await readMessage({ armoredMessage: armored })
				const { data: decrypted } = await decrypt({ message: msg, decryptionKeys: this.pgpPrivateKey! })
				const decryptedString = typeof decrypted === 'string' ? decrypted : String(decrypted)
				// Senders historically used both base64(JSON) and JSON directly.
				// Normalize both, including bounded nested data/message wrappers.
				const parsed = parseInboundJson(decryptedString)
				const kkk =
					typeof parsed === 'string'
						? parsed
						: JSON.stringify(parsed)
				this.emit.log(
					'info',
					`inbound PGP decrypted chars=${kkk.length} json=${kkk.trim().startsWith('{')} voiceOffer=${kkk.includes('voice_call_offer_v1')}`,
				)
				if (this.tryConsumeGroupInbound(kkk)) return
				const armorHash = keccakUtf8(armored)
				let line = kkk
				try {
					const env = JSON.parse(kkk) as Record<string, unknown>
					if (env && typeof env === 'object') {
						env._beamioPgpArmorHash = armorHash
						line = JSON.stringify(env)
					}
				} catch {
					/* keep raw */
				}
				this.emit.message(line, armorHash, false, viaDomain)
			} else if (data && data.from && data.text != null && data.signMessage) {
				const plainLine = JSON.stringify(data)
				if (this.tryConsumeGroupInbound(plainLine)) return
				this.emit.message(plainLine, undefined, true, viaDomain)
			}
		} catch (ex: unknown) {
			const msg = (ex as Error)?.message ?? String(ex)
			if (msg.includes('No decryption key packets found')) {
				this.emit.log('warn', 'inbound PGP is not for this listen key (stale contact publicArmored or wrong recipient)')
				return
			}
			this.emit.log('warn', `inbound parse error: ${msg}`)
		}
	}

	// ---- Send (recipient EOA user PGP, entry A ≠ B, wrap to each A) ------------
	async send(to: ChatRoute, text: string, opts?: { beamioNoPush?: boolean }): Promise<boolean> {
		if (!this.wallet) throw new Error('not initialised')
		const pgpPublic = to.userPublicKeyArmored?.trim()
		if (!pgpPublic) {
			this.emit.log('error', 'send: missing recipient userPublicKeyArmored')
			return false
		}
		const signMessage = await this.wallet.signMessage(text)
		const message = chatEnvelope({ timestamp: Date.now(), text, from: this.wallet.address, signMessage })
		let innerArmor: string
		try {
			const encObj = {
				message: await createMessage({ text: utf8ToBase64(JSON.stringify(message)) }),
				encryptionKeys: await readKey({ armoredKey: pgpPublic }),
				config: { preferredCompressionAlgorithm: enums.compression.zlib },
			}
			innerArmor = await encrypt(encObj)
		} catch (ex: unknown) {
			this.emit.log('error', `send encrypt error: ${(ex as Error)?.message ?? String(ex)}`)
			return false
		}
		// Always wrap to the recipient's mailbox B: the entry then sees only B's
		// route key ID, never the recipient's key ID. No route, no send.
		const mailboxKey = to.routerArmoredPublicKey?.trim()
		if (!mailboxKey) {
			this.emit.log('error', 'send: recipient mailbox unknown (routerArmoredPublicKey); not sent')
			return false
		}
		try {
			innerArmor = await wrapArmorToMailboxWork(innerArmor, mailboxKey, opts?.beamioNoPush ? { NoPush: true } : undefined)
		} catch (ex: unknown) {
			this.emit.log('error', `send mailbox wrap error: ${(ex as Error)?.message ?? String(ex)}`)
			return false
		}
		const mailboxDomains = new Set(pickRouteNodesByArmoredKey(this.nodes, mailboxKey).map((n) => n.domain))
		return this.postToEntries(innerArmor, mailboxDomains)
	}

	/**
	 * V1 group send: one user-PGP armor per recipient. Never build a
	 * multi-recipient OpenPGP message — its key-id list would reveal membership.
	 */
	async sendGroup(request: GroupSendRequest): Promise<GroupSendResult> {
		if (!this.wallet) throw new Error('not initialised')
		if (request.maxMembers != null && request.maxMembers !== GROUP_V1_MAX_MEMBERS) {
			throw new Error('V1 group membership limit is fixed at 10')
		}
		assertGroupRosterV1(request.roster, GROUP_V1_MAX_MEMBERS)
		if (request.roster.expiresAt <= Date.now()) throw new Error('group roster has expired')
		const sender = normalizeGroupAddress(this.wallet.address)
		if (!request.roster.members.some((member) => normalizeGroupAddress(member.eoa) === sender)) {
			throw new Error('group sender is not an active member')
		}
		const now = Date.now()
		if (request.expiresAt <= now || request.expiresAt > now + 24 * 60 * 60 * 1000) {
			throw new Error('group message expiry must be within 24 hours')
		}
		const sendId = request.sendId || `${now}-${Math.random().toString(36).slice(2, 10)}`
		const message = await createGroupMessageV1(this.wallet, {
			groupId: request.roster.groupId,
			rosterHash: groupRosterHash(request.roster),
			sendId,
			seq: request.seq,
			createdAt: now,
			expiresAt: request.expiresAt,
			body: request.body,
		})
		const plaintext = JSON.stringify(createPaddedGroupDeliveryPacket(message, request.paddingBucketBytes))
		const counts = await this.fanOutGroupPlaintext(request.roster, plaintext, request.routes, request.maxConcurrency)
		this.emit.log('info', `group send completed: accepted=${counts.acceptedRecipients} failed=${counts.failedRecipients}`)
		return { sendId, message, ...counts }
	}

	async issueGroupRoster(request: GroupIssueRosterRequest): Promise<GroupIssueRosterResult> {
		if (!this.wallet) throw new Error('not initialised')
		const owner = normalizeGroupAddress(this.wallet.address)
		const previous = request.previous ?? null
		if (previous) assertGroupRosterV1(previous)
		const wanted = (previous ? request.nextMemberEoas ?? previous.members.map((member) => member.eoa) : request.memberEoas)
			.map((eoa) => normalizeGroupAddress(eoa))
		if (!wanted.includes(owner)) wanted.unshift(owner)
		const unique = [...new Set(wanted)]
		if (unique.length < 1 || unique.length > GROUP_V1_MAX_MEMBERS) throw new Error('unsupported group member count')
		const routes = this.routeMap(request.routes)
		const ownArmor = this.cfg?.identity.pgpPublicKeyArmored?.trim()
		if (!ownArmor) throw new Error('group owner PGP public key unavailable')
		const members: GroupMemberV1[] = []
		for (const eoa of unique) {
			const prior = previous?.members.find((member) => normalizeGroupAddress(member.eoa) === eoa)
			const armored = eoa === owner ? ownArmor : routes.get(eoa)?.userPublicKeyArmored?.trim()
			if (!armored) throw new Error('missing encrypted route for one or more group members')
			const key = await readKey({ armoredKey: armored })
			members.push({
				eoa,
				pgpFingerprint: key.getFingerprint().toLowerCase(),
				keyEpoch: prior?.keyEpoch ?? 0,
			})
		}
		const admins = (previous ? request.nextAdmins ?? previous.policy.admins : []).map((admin) => normalizeGroupAddress(admin))
		const now = Date.now()
		const roster = await signGroupObject<GroupRosterV1>(this.wallet, 'group roster', {
			type: 'conet_group_roster_v1' as const,
			groupId: previous?.groupId || request.groupId || crypto.randomUUID(),
			version: previous ? previous.version + 1 : 1,
			prevRosterHash: previous ? groupRosterHash(previous) : null,
			issuedAt: now,
			expiresAt: request.expiresAt,
			policy: {
				name: (previous && request.name.trim() === '' ? previous.policy.name : request.name).trim(),
				owner,
				admins,
			},
			members,
		})
		assertGroupRosterV1(roster)
		const counts = await this.fanOutGroupPlaintext(roster, JSON.stringify(roster), request.routes)
		this.emit.log('info', `group roster issued: accepted=${counts.acceptedRecipients} failed=${counts.failedRecipients}`)
		return { roster, ...counts }
	}

	async issueGroupTombstone(request: GroupIssueTombstoneRequest): Promise<GroupIssueTombstoneResult> {
		if (!this.wallet) throw new Error('not initialised')
		assertGroupRosterV1(request.roster)
		if (normalizeGroupAddress(request.roster.policy.owner) !== normalizeGroupAddress(this.wallet.address)) {
			throw new Error('only the group owner may issue a tombstone')
		}
		const tombstone = await signGroupObject<GroupTombstoneV1>(this.wallet, 'group tombstone', {
			type: 'conet_group_tombstone_v1',
			groupId: request.roster.groupId,
			removedAtVersion: request.roster.version + 1,
			previousRosterHash: groupRosterHash(request.roster),
			issuedAt: Date.now(),
		})
		const counts = await this.fanOutGroupPlaintext(request.roster, JSON.stringify(tombstone), request.routes)
		this.emit.log('info', `group tombstone issued: accepted=${counts.acceptedRecipients} failed=${counts.failedRecipients}`)
		return { tombstone, ...counts }
	}

	private routeMap(extra: ChatRoute[] | undefined): Map<string, ChatRoute> {
		const map = new Map<string, ChatRoute>()
		for (const route of [...this.routes, ...(extra ?? [])]) {
			if (route?.address && ethers.isAddress(route.address)) map.set(normalizeGroupAddress(route.address), route)
		}
		return map
	}

	private async fanOutGroupPlaintext(
		roster: GroupSendRequest['roster'],
		plaintext: string,
		routes: ChatRoute[] | undefined,
		maxConcurrency = 2,
	): Promise<{ acceptedRecipients: number; failedRecipients: number }> {
		if (!this.wallet) throw new Error('not initialised')
		const sender = normalizeGroupAddress(this.wallet.address)
		const routeByAddress = this.routeMap(routes)
		const recipients = roster.members
			.filter((member) => normalizeGroupAddress(member.eoa) !== sender)
			.map((member) => ({ member, route: routeByAddress.get(normalizeGroupAddress(member.eoa)) }))
		if (recipients.some(({ route }) => !route?.userPublicKeyArmored)) {
			throw new Error('missing encrypted route for one or more group members')
		}
		const concurrency = Math.min(4, Math.max(1, maxConcurrency))
		let acceptedRecipients = 0
		let failedRecipients = 0
		let next = 0
		const sendOne = async (): Promise<void> => {
			while (next < recipients.length) {
				const current = recipients[next++]
				await new Promise<void>((resolve) => setTimeout(resolve, 60 + Math.floor(Math.random() * 141)))
				try {
					const ok = await this.sendSingleRecipientGroupDelivery(
						current.member.pgpFingerprint,
						current.route!,
						plaintext,
					)
					if (ok) acceptedRecipients += 1
					else failedRecipients += 1
				} catch {
					failedRecipients += 1
				}
			}
		}
		if (recipients.length) {
			await Promise.all(Array.from({ length: Math.min(concurrency, recipients.length) }, () => sendOne()))
		}
		return { acceptedRecipients, failedRecipients }
	}

	private async sendSingleRecipientGroupDelivery(
		expectedFingerprint: string,
		to: ChatRoute,
		payload: string,
	): Promise<boolean> {
		if (!this.wallet) throw new Error('not initialised')
		const pgpPublic = to.userPublicKeyArmored?.trim()
		const routeKey = to.routerArmoredPublicKey?.trim()
		if (!pgpPublic) throw new Error('group recipient user PGP key unavailable')
		if (!routeKey) throw new Error('group recipient mailbox route unavailable')
		const key = await readKey({ armoredKey: pgpPublic })
		if (key.getFingerprint().toLowerCase() !== expectedFingerprint.toLowerCase()) {
			throw new Error('group recipient PGP key no longer matches the active roster')
		}
		const signMessage = await this.wallet.signMessage(payload)
		const envelope = { timestamp: Date.now(), text: payload, from: this.wallet.address, signMessage }
		const userArmor = await encrypt({
			message: await createMessage({ text: utf8ToBase64(JSON.stringify(envelope)) }),
			encryptionKeys: key,
			config: { preferredCompressionAlgorithm: enums.compression.uncompressed },
		})
		// Wrapped to the member's mailbox: the entry never sees the member's key ID.
		const innerArmor = await wrapArmorToMailboxWork(userArmor, routeKey)
		const mailboxDomains = new Set(pickRouteNodesByArmoredKey(this.nodes, routeKey).map((n) => n.domain))
		return this.postToEntries(innerArmor, mailboxDomains)
	}

	/** Drop group objects out of the 1:1 message stream after the outer EIP-191 check. */
	private tryConsumeGroupInbound(line: string): boolean {
		let env: Record<string, unknown>
		try {
			env = JSON.parse(line) as Record<string, unknown>
		} catch {
			return false
		}
		const text = typeof env.text === 'string' ? env.text : ''
		const signMessage = typeof env.signMessage === 'string' ? env.signMessage : ''
		const from = typeof env.from === 'string' ? env.from : ''
		if (!text || !signMessage || !from || !looksLikeGroupText(text)) return false
		let recovered = ''
		try {
			recovered = normalizeGroupAddress(ethers.verifyMessage(text, signMessage))
		} catch {
			this.emit.log('warn', 'group inbound rejected: outer signature')
			return true
		}
		if (!ethers.isAddress(from) || recovered !== normalizeGroupAddress(from)) {
			this.emit.log('warn', 'group inbound rejected: signer mismatch')
			return true
		}
		let parsed: ReturnType<typeof classifyGroupPlaintext>
		try {
			parsed = classifyGroupPlaintext(text)
		} catch {
			this.emit.log('warn', 'group inbound rejected: malformed object')
			return true
		}
		if (!parsed || !ethers.isAddress(parsed.signer) || normalizeGroupAddress(parsed.signer) !== recovered) {
			this.emit.log('warn', 'group inbound rejected: object signer')
			return true
		}
		const payload: GroupInboundEvent = {
			kind: parsed.kind,
			recoveredFrom: recovered,
			receivedAt: Date.now(),
		}
		if (parsed.kind === 'roster') payload.roster = parsed.roster
		if (parsed.kind === 'proposal') payload.proposal = parsed.proposal
		if (parsed.kind === 'tombstone') payload.tombstone = parsed.tombstone
		if (parsed.kind === 'message') payload.message = parsed.message
		this.emit.group(payload)
		return true
	}

	/**
	 * POST armor through one entry at a time (never the same ciphertext to
	 * several entries at once); the next entry only after a clear failure.
	 * Voice/video frames pass `{ fanout: 1 }`: at most two entries.
	 */
	private async postToEntries(
		innerArmor: string,
		recipientMailboxDomains: Set<string>,
		options?: { fanout?: number },
	): Promise<boolean> {
		// Rule 19: never the recipient's mailbox, never our own mailbox.
		const exclude = new Set([
			...recipientMailboxDomains,
			...mailboxDomainsFor(this.nodes, this.cfg?.identity.ownRouteArmoredPublicKey),
		])
		const result = await postArmorOneEntryAtATime({
			nodes: this.nodes,
			exclude,
			maxAttempts: (options?.fanout ?? 2) <= 1 ? 2 : undefined,
			buildBody: async (node) => {
				const armored = await wrapArmorToEntryRoute(innerArmor, node.armoredPublicKey)
				return JSON.stringify(buildPostBody(armored))
			},
		})
		if (!result.ok) this.emit.log('warn', `post failed after ${result.attempts} entr${result.attempts === 1 ? 'y' : 'ies'}`)
		return result.ok
	}

	// ---- Presence (wallet_online_query, encrypt to mailbox B, POST via C ≠ B) --
	async queryPresence(contacts: ChatRoute[]): Promise<Record<string, boolean>> {
		const out: Record<string, boolean> = {}
		if (!this.wallet || !contacts.length) return out
		await Promise.all(
			contacts.map(async (c) => {
				const addr = (c.address || '').trim().toLowerCase()
				const route = (c.routerArmoredPublicKey || '').trim()
				if (!addr || !ethers.isAddress(addr) || !route) return
				const routeNodes = pickRouteNodesByArmoredKey(this.nodes, route)
				const mailboxDomains = new Set(routeNodes.map((n) => n.domain).filter(Boolean))
				const r = await this.walletOnlineQuery(addr, route, mailboxDomains)
				if (r?.ok) out[addr] = r.online
			}),
		)
		this.emit.presence({ online: out })
		return out
	}

	/**
	 * After presence: whether the contact mailbox has a registered native shell
	 * (iOS, Android, Windows, Linux, or macOS) that push can wake.
	 * null = untrusted; do not clear the last trusted answer.
	 */
	async queryNativeWake(contact: ChatRoute): Promise<boolean | null> {
		if (!this.wallet) return null
		const addr = (contact.address || '').trim()
		const route = (contact.routerArmoredPublicKey || '').trim()
		if (!addr || !ethers.isAddress(addr) || !route) return null
		const routeNodes = pickRouteNodesByArmoredKey(this.nodes, route)
		const mailboxDomains = new Set(routeNodes.map((n) => n.domain).filter(Boolean))
		const r = await this.walletNativeWakeQuery(addr, route, mailboxDomains)
		if (!r?.ok) return null
		return r.nativeWakeable
	}

	/**
	 * A query's entries leave out the contact's mailbox and this account's own. Null while the own route key is not known, or serves no
	 * node of the list: nothing is asked.
	 */
	private queryExclusion(mailboxDomains: Set<string>): Set<string> | null {
		const ownRoute = this.cfg?.identity.ownRouteArmoredPublicKey || ''
		const own = ownRoute ? [...mailboxDomainsFor(this.nodes, ownRoute)] : []
		if (!own.length) return null
		return new Set([...mailboxDomains, ...own].map(domain => domain.toLowerCase()))
	}

	private async walletOnlineQuery(
		targetWallet: string,
		routerArmoredPublicKey: string,
		mailboxDomains: Set<string>,
	): Promise<{ ok: boolean; online: boolean } | null> {
		if (!this.wallet) return null
		const excluded = this.queryExclusion(mailboxDomains)
		if (!excluded) return null
		try {
			const timestamp = Math.floor(Date.now() / 1000)
			const command = {
				command: 'wallet_online_query',
				walletAddress: this.wallet.address,
				targetWallet: ethers.getAddress(targetWallet),
				timestamp,
			}
			const innerArmor = await encryptRouteCommand(this.wallet, command, routerArmoredPublicKey)
			const pool = this.nodes.filter((n) => conetNodeUrl(n?.domain) && hasEntryPgpKey(n) && !excluded.has(n.domain.toLowerCase()))
			if (!pool.length) return null
			const entries = await pickGossipEntryNodesForSend(pool, 4, excluded)
			const targets = entries.length ? entries : getRandomNodes(pool, Math.min(4, pool.length))
			if (!targets.length) return null
			const results = await Promise.all(
				targets.map(async (node) => {
					const url = conetNodeUrl(node.domain)
					if (!url) return null
					try {
						const armored = await wrapArmorToEntryRoute(innerArmor, node.armoredPublicKey)
						const res = await postWithTimeout(
							url,
							{
								method: 'POST',
								headers: { 'Content-Type': 'application/json' },
								body: JSON.stringify(buildPostBody(armored)),
								referrerPolicy: 'no-referrer',
							},
							10_000,
						)
						const text = (await res.text()).trim()
						if (!text) return null
						try {
							return JSON.parse(text)
						} catch {
							const m = text.match(/\{[\s\S]*\}/)
							return m ? JSON.parse(m[0]) : null
						}
					} catch {
						return null
					}
				}),
			)
			for (const r of results) {
				if (r && typeof r === 'object' && (r as { ok?: boolean }).ok === true) {
					return { ok: true, online: !!(r as { online?: boolean }).online }
				}
			}
			return null
		} catch {
			return null
		}
	}

	private async walletNativeWakeQuery(
		targetWallet: string,
		routerArmoredPublicKey: string,
		mailboxDomains: Set<string>,
	): Promise<{ ok: boolean; nativeWakeable: boolean } | null> {
		if (!this.wallet) return null
		const excluded = this.queryExclusion(mailboxDomains)
		if (!excluded) return null
		try {
			const timestamp = Math.floor(Date.now() / 1000)
			const command = {
				command: 'wallet_native_wake_query',
				walletAddress: this.wallet.address,
				targetWallet: ethers.getAddress(targetWallet),
				timestamp,
			}
			const innerArmor = await encryptRouteCommand(this.wallet, command, routerArmoredPublicKey)
			const pool = this.nodes.filter((n) => conetNodeUrl(n?.domain) && hasEntryPgpKey(n) && !excluded.has(n.domain.toLowerCase()))
			if (!pool.length) return null
			const entries = await pickGossipEntryNodesForSend(pool, 4, excluded)
			const targets = entries.length ? entries : getRandomNodes(pool, Math.min(4, pool.length))
			if (!targets.length) return null
			const results = await Promise.all(
				targets.map(async (node) => {
					const url = conetNodeUrl(node.domain)
					if (!url) return null
					try {
						const armored = await wrapArmorToEntryRoute(innerArmor, node.armoredPublicKey)
						const res = await postWithTimeout(
							url,
							{
								method: 'POST',
								headers: { 'Content-Type': 'application/json' },
								body: JSON.stringify(buildPostBody(armored)),
								referrerPolicy: 'no-referrer',
							},
							10_000,
						)
						const text = (await res.text()).trim()
						if (!text) return null
						try {
							return JSON.parse(text)
						} catch {
							const m = text.match(/\{[\s\S]*\}/)
							return m ? JSON.parse(m[0]) : null
						}
					} catch {
						return null
					}
				}),
			)
			for (const r of results) {
				if (r && typeof r === 'object' && (r as { ok?: boolean }).ok === true) {
					return { ok: true, nativeWakeable: !!(r as { nativeWakeable?: boolean }).nativeWakeable }
				}
			}
			return null
		} catch {
			return null
		}
	}

	/** Encrypt a mailbox command (e.g. gossip_delivery_ack) to route B and POST via entry C ≠ B. */
	async postMailboxCommand(
		routerArmoredPublicKey: string,
		command: Record<string, unknown>,
	): Promise<boolean> {
		if (!this.wallet) return false
		try {
			const innerArmor = await encryptRouteCommand(this.wallet, command, routerArmoredPublicKey)
			const mailboxDomains = new Set(
				pickRouteNodesByArmoredKey(this.nodes, routerArmoredPublicKey).map((n) => n.domain),
			)
			return this.postToEntries(innerArmor, mailboxDomains)
		} catch (ex) {
			this.emit.log('warn', `postMailboxCommand error: ${(ex as Error)?.message ?? String(ex)}`)
			return false
		}
	}

	async postOwnMailboxCommand(command: Record<string, unknown>): Promise<boolean> {
		const route = this.cfg?.identity.ownRouteArmoredPublicKey || ''
		if (!route) return false
		return this.postMailboxCommand(route, command)
	}

	/**
	 * The only way an offer travels: `voice_offer_store` with `push: 1` to the
	 * callee mailbox. The command is opaque (sessionId is the capability),
	 * encrypted to the callee mailbox route key and posted through an entry that
	 * is neither mailbox. That mailbox stores the offer, writes it to the callee's
	 * live sessions and rings the callee (found from the offer's recipient key
	 * ID). It never decrypts `offerArmor`; it is callee user-PGP ciphertext.
	 */
	async sendVoiceOffer(args: {
		callId: string
		sessionId: string
		expiresAt: number
		offerArmor: string
		calleeRoute: string
		pushTimestamp: number
	}): Promise<{ ok: boolean; pushed: boolean }> {
		try {
			const inner = await encryptOpaqueVoiceCommand({
				command: 'voice_offer_store',
				callId: args.callId,
				sessionId: args.sessionId,
				offerArmor: args.offerArmor,
				expiresAt: args.expiresAt,
				push: 1,
				pushTimestamp: args.pushTimestamp,
				timestamp: Math.floor(Date.now() / 1000),
			}, args.calleeRoute)
			if (!inner.includes('-----BEGIN PGP MESSAGE-----')) return { ok: false, pushed: false }
			const mailboxDomains = new Set([
				...pickRouteNodesByArmoredKey(this.nodes, args.calleeRoute).map((n) => n.domain),
				...mailboxDomainsFor(this.nodes, this.cfg?.identity.ownRouteArmoredPublicKey),
			])
			const result = await this.postVoiceCommandForJson(inner, mailboxDomains)
			const ok = result?.ok === true
			const pushed = result?.pushed === true
			this.emit.log(ok ? 'info' : 'warn', `voice offer ${ok ? 'stored' : 'failed'} delivered=${result?.delivered === true} pushed=${pushed} callId=${args.callId.slice(0, 8)}`)
			return { ok, pushed }
		} catch (ex) {
			this.emit.log('warn', `voice offer error: ${(ex as Error)?.message ?? String(ex)}`)
			return { ok: false, pushed: false }
		}
	}

	/** One voice command through up to two entries; the node's JSON answer or null. */
	private async postVoiceCommandForJson(
		innerArmor: string,
		excludeDomains: Set<string>,
	): Promise<Record<string, unknown> | null> {
		const tried = new Set(excludeDomains)
		for (let wave = 0; wave < 2; wave++) {
			const [node] = await pickGossipEntryNodesForSend(this.nodes, 1, tried)
			if (!node) return null
			tried.add(node.domain)
			try {
				const armored = await wrapArmorToEntryRoute(innerArmor, node.armoredPublicKey)
				const res = await postWithTimeout(postUrl(node.domain), {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify(buildPostBody(armored)),
					referrerPolicy: 'no-referrer',
				}, 12_000)
				if (!res.ok) {
					markGossipNodeBad(node.domain)
					continue
				}
				markGossipNodeHealthy(node.domain)
				const text = (await res.text()).trim()
				try {
					return JSON.parse(text.slice(text.indexOf('{'))) as Record<string, unknown>
				} catch {
					return { ok: true }
				}
			} catch {
				markGossipNodeBad(node.domain)
			}
		}
		return null
	}

	/** r4: opt the live V4 call into the BOPU path (browser page only). r5: carries the page's video caps. */
	enableVoiceAudioPath(callId: string, video: number, videoCodecs: readonly string[]): boolean {
		return !!this.voiceV4 && this.voiceV4.cfg.callId === callId && this.voiceV4.enableOpusPath(callId, video, videoCodecs)
	}

	/** r5: page asks the Worker to re-announce caps now (video on/off). Refused unless the call opted in. */
	setVoiceCaps(callId: string, video: number, videoCodecs: readonly string[]): boolean {
		return !!this.voiceV4 && this.voiceV4.cfg.callId === callId && this.voiceV4.setVoiceCaps(callId, video, videoCodecs)
	}

	/** r4: page PCM for BOPU encoding; false when the call is not on BOPU or not live. r5: no page tick. */
	async sendVoicePcm(callId: string, pcm: Int16Array): Promise<boolean> {
		if (!this.voiceV4 || this.voiceV4.cfg.callId !== callId) return false
		return this.voiceV4.pcmFrame({ callId, pcm })
	}

	/** r4: page playout clock pull; null when no decoded frame is due. */
	pullVoicePcm(callId: string, nowMs: number): Int16Array | null {
		if (!this.voiceV4 || this.voiceV4.cfg.callId !== callId) return null
		return this.voiceV4.pullPcm(callId, nowMs)
	}

	async sendVoiceFrame(_routerArmoredPublicKey: string, frame: Record<string, unknown>): Promise<boolean> {
		if (this.voiceV4 && frame.callId === this.voiceV4.cfg.callId) return this.voiceV4.send(frame)
		const candidate = frame as Partial<VoiceFrame> & { targetSessionId?: string; mediaKind?: string }
		if (
			typeof candidate.callId !== 'string' || !candidate.callId ||
			!Number.isSafeInteger(candidate.seq) || (candidate.seq as number) < 0 ||
			typeof candidate.payload !== 'string' || !candidate.payload ||
			candidate.payload.length > VOICE_MAX_FRAME_B64
		) {
			this.emit.log('warn', `sendVoiceFrame rejected: callId=${!!candidate.callId} seq=${candidate.seq} payload=${typeof candidate.payload === 'string' ? candidate.payload.length : 0}`)
			return false
		}
		// v3 only: every frame is a metadata-free chunk on the peer's paid channel.
		// Sending needs only the peer's channel, so a call whose own listens are
		// being reopened (parked by a reconnect) still sends.
		const st = this.voiceV3ForCall(candidate.callId)
		if (!st) {
			this.emit.log('warn', 'sendVoiceFrame: no v3 call for this frame')
			return false
		}
		try {
			const plain = await aesDecryptV1(st.uiKey, candidate.payload)
			const video = candidate.mediaKind === 'video'
			const target = video ? st.peer.video : st.peer.voice
			// The callee learns the caller's relays from voice_channel_ready_v3.
			// Until then there is nowhere to send: not accepted (the page's link
			// watchdog counts only accepted frames), and the page keeps going.
			if (!target.relay) return false
			const kind = video ? VOICE_KIND_VIDEO : parseVoiceControl(plain) ? VOICE_KIND_CONTROL : VOICE_KIND_AUDIO
			const ok = await this.postVoiceV3Chunk(st, target, kind, candidate.seq as number, plain)
			return ok
		} catch (ex) {
			this.emit.log('warn', `voice v3 send error: ${(ex as Error)?.message ?? String(ex)}`)
			return false
		}
	}

	/** The live call, or one parked by a reconnect, with this callId. */
	private voiceV3ForCall(callId: string): VoiceV3State | null {
		const live = this.voiceV3
		if (live && !live.stopped && live.cfg.callId === callId) return live
		const parked = this.voiceV3Retained
		if (parked && parked.cfg.callId === callId) return parked
		return null
	}

	/** Seal one chunk for a peer channel and post it through one entry. Resolves true only when the relay accepted it. */
	private async postVoiceV3Chunk(
		st: VoiceV3State,
		target: VoiceV3State['peer']['voice'],
		kind: number,
		seq: number,
		plain: Uint8Array,
	): Promise<boolean> {
		const relay = target.relay
		if (!relay) return false
		const literal = await sealVoiceChunk({
			sessionKey: target.key,
			locator: target.locator,
			writeKey: target.wk,
			kind,
			seq,
			captureMs: Date.now(),
			data: plain,
		})
		const inner = await encryptVoiceChunkLiteral(literal, relay.armoredPublicKey)
		const exclude = new Set([relay.domain, ...st.avoidDomains])
		// Before the first accepted chunk a missing channel means the caller's listen is
		// still opening (it announces its relays first): post the chunk again.
		const result = await postUntilPeerChannel({
			seenBefore: st.txOk > 0,
			post: () => this.postVoiceChunk(inner, exclude, st.entryPool),
			sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
			now: () => Date.now(),
			alive: () => this.voiceV3ForCall(st.cfg.callId) === st,
		})
		if (result.ok) {
			if (result.tries > 1 && st.txOk === 0) this.emit.log('info', `voice v3 peer channel up after tries=${result.tries}`)
			if (++st.txOk === 1) this.emit.log('info', 'voice v3 first chunk accepted')
			if (st.txOk % 250 === 0) {
				// Post times only (no entry names): how close the call's entries are.
				const times = st.entryPool.snapshot().map((e) => (e.ms === null ? '-' : String(e.ms))).join(',')
				this.emit.log('info', `voice v3 entries n=${st.entryPool.size} ms=${times}`)
			}
			st.miss = 0
			return true
		}
		if (result.error === 'target_voice_session_not_found') {
			// The peer's channel is reconnecting (or gone). The frame is lost, the call
			// is not; it is reported as not accepted, so the page's 25 s watchdog
			// still ends a call whose peer stays gone.
			if (++st.miss === 1 || st.miss % 50 === 0) this.emit.log('warn', `voice v3 peer channel missing x${st.miss}`)
			return false
		}
		this.emit.log('warn', `voice v3 chunk refused ${result.error ?? ''}`)
		return false
	}

	/**
	 * One entry POST for a v2 chunk (a second entry only on a network failure).
	 * Reads the node's JSON so a refused chunk can fall back to v1.
	 */
	private async postVoiceChunk(
		innerArmor: string,
		excludeDomains: Set<string>,
		pool?: VoiceEntryPool<NodeInfo>,
	): Promise<{ ok: boolean; error?: string }> {
		const tried = new Set(excludeDomains)
		for (let wave = 0; wave < 2; wave++) {
			const node = pool
				? await pool.next(tried)
				: (await pickGossipEntryNodesForSend(this.nodes, 1, tried))[0]
			if (!node) return { ok: false, error: 'no_entry' }
			tried.add(node.domain)
			const startedAt = Date.now()
			try {
				const armored = await wrapArmorToEntryRoute(innerArmor, node.armoredPublicKey)
				const res = await postWithTimeout(postUrl(node.domain), {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify(buildPostBody(armored)),
					referrerPolicy: 'no-referrer',
				}, 12_000)
				if (!res.ok) {
					markGossipNodeBad(node.domain)
					pool?.record(node.domain, 0, false)
					continue
				}
				markGossipNodeHealthy(node.domain)
				pool?.record(node.domain, Date.now() - startedAt, true)
				const text = (await res.text()).trim()
				try {
					const body = JSON.parse(text.slice(text.indexOf('{'))) as { ok?: boolean; error?: string }
					return body.ok === false ? { ok: false, error: body.error || 'refused' } : { ok: true }
				} catch {
					return { ok: true }
				}
			} catch {
				markGossipNodeBad(node.domain)
				pool?.record(node.domain, 0, false)
			}
		}
		return { ok: false, error: 'network' }
	}

	/** A chunk on one of our own channels → the ordinary frame the page handles. */
	private async handleVoiceV3Chunk(st: VoiceV3State, which: 'voice' | 'video', blobB64: string): Promise<void> {
		if (st !== this.voiceV3 || !blobB64) return
		const own = st.own[which]
		try {
			const opened = await openVoiceChunk(own.key, own.locator, base64ToBytes(blobB64))
			if (++st.rx === 1) this.emit.log('info', `voice v3 first chunk rx ${which} kind=${opened.kind}`)
			if (opened.kind === VOICE_KIND_CONTROL) {
				const control = parseVoiceControl(opened.data)
				if (control?.type === 'voice_channel_ready_v3') {
					this.applyPeerVoiceRelays(st, control)
					return
				}
			}
			this.voiceReorder.push({
				type: 'voice_frame_v1',
				callId: st.cfg.callId,
				sessionId: st.peer.voice.sid,
				seq: opened.seq,
				timestamp: opened.captureMs,
				payload: await aesEncryptV1(st.uiKey, opened.data),
				...(opened.kind === VOICE_KIND_VIDEO ? { mediaKind: 'video' } : {}),
			} as unknown as VoiceFrameChunk)
		} catch (ex) {
			this.emit.log('warn', `voice v3 chunk open failed (${which}): ${(ex as Error)?.message ?? String(ex)}`)
		}
	}

	/** The peer reports (or moves) the relays of its two channels. */
	private applyPeerVoiceRelays(st: VoiceV3State, control: Record<string, unknown>): void {
		if (String(control.callId || '') !== st.cfg.callId) return
		const firstVoice = !st.peer.voice.relay
		for (const which of ['voice', 'video'] as const) {
			const node = this.voiceRelayNode(
				String(control[which] || ''),
				String(control[`${which}Ip`] || ''),
				String(control[`${which}Key`] || ''),
			)
			if (node && !st.avoidDomains.has(node.domain)) st.peer[which].relay = node
		}
		this.emit.log('info', `voice v3 peer relays voice=${!!st.peer.voice.relay} video=${!!st.peer.video.relay}`)
		// Our own relays moved before the peer could hear about it: tell it now.
		if (firstVoice && st.peer.voice.relay && !st.relaysAnnounced) void this.sendVoiceChannelReady(st)
	}

	private voiceNodeByDomain(domain: string): NodeInfo | null {
		const want = domain.trim().toUpperCase()
		if (!want) return null
		return this.nodes.find((n) => String(n.domain || '').toUpperCase() === want) ?? null
	}

	/** A relay from our node table, else from the armored key the peer sent. */
	private voiceRelayNode(domain: string, ip: string, keyB64: string): NodeInfo | null {
		const known = this.voiceNodeByDomain(domain)
		if (known) return known
		if (!domain.trim() || !keyB64) return null
		try {
			const armor = base64ToUtf8(keyB64)
			if (!armor.includes('BEGIN PGP PUBLIC KEY')) return null
			return { region: '', ip_addr: ip, armoredPublicKey: armor, nftNumber: 0, domain: domain.trim().toUpperCase() } as NodeInfo
		} catch {
			return null
		}
	}

	/** A random relay outside both mailboxes and outside `skip`. */
	private pickVoiceRelay(avoid: Set<string>, skip: string[] = []): NodeInfo | null {
		const pool = this.nodes.filter((n) => n.domain && n.armoredPublicKey && !avoid.has(n.domain) && !skip.includes(n.domain))
		// Prefer a relay that answered a warm-up probe lately (alive now); still random.
		const warm = pool.filter((n) => isGossipNodeHealthy(n.domain))
		const from = warm.length ? warm : pool
		return from.length ? from[Math.floor(Math.random() * from.length)] : null
	}

	private buildVoiceV3State(call: VoiceCallV3Config): VoiceV3State | null {
		const avoidDomains = new Set<string>()
		for (const route of call.avoidRoutes || []) {
			for (const n of pickRouteNodesByArmoredKey(this.nodes, route)) if (n.domain) avoidDomains.add(n.domain)
		}
		for (const d of mailboxDomainsFor(this.nodes, this.cfg?.identity.ownRouteArmoredPublicKey)) avoidDomains.add(d)
		const chan = (c: { sid: string; key: string; wk: string }): VoiceV3Chan | null => {
			const locator = locatorFromSessionId(c.sid)
			try {
				const key = base64ToBytes(c.key)
				const wk = base64ToBytes(c.wk)
				if (!locator || key.length !== 32 || wk.length !== 32) return null
				return { sid: c.sid, locator, key, wk }
			} catch {
				return null
			}
		}
		const own = {} as VoiceV3State['own']
		const peer = {} as VoiceV3State['peer']
		for (const which of ['voice', 'video'] as const) {
			const o = chan(call.own[which])
			const p = chan(call.peer[which])
			const relay = this.voiceNodeByDomain(call.own[which].relay || '') ?? this.pickVoiceRelay(avoidDomains)
			if (!o || !p || !relay) {
				this.emit.log('warn', `voice v3 config refused (${which}) own=${!!o} peer=${!!p} relay=${!!relay}`)
				return null
			}
			own[which] = { ...o, wire: call.own[which], relay, controller: null, ready: false, reopenTimer: null, reopenAttempt: 0 }
			const peerRelay = this.voiceRelayNode(call.peer[which].relay || '', call.peer[which].relayIp || '', call.peer[which].relayKey || '')
			peer[which] = { ...p, relay: peerRelay && !avoidDomains.has(peerRelay.domain) ? peerRelay : null }
		}
		let uiKey: Uint8Array
		try {
			uiKey = base64ToBytes(call.uiKey)
		} catch {
			return null
		}
		if (uiKey.length !== 32) return null
		return {
			cfg: call, uiKey, avoidDomains, own, peer,
			relaysAnnounced: call.role === 'callee',
			announcing: false, txOk: 0, rx: 0, miss: 0, stopped: false,
			entryPool: new VoiceEntryPool<NodeInfo>((count, exclude) => pickGossipEntryNodesForSend(this.nodes, count, exclude)),
		}
	}

	/**
	 * Voice protocol v3: open this side's two paid channels (voice, video). With
	 * `call` a new call starts; without it, `sessionId` must be the own voice
	 * channel of the current or last call (reconnect). Resolves once the voice
	 * channel's relay answers; the video channel opens beside it (pre-warmed).
	 */
	async startVoiceListen(sessionId: string, call?: VoiceCallV3Config | VoiceCallV4Config): Promise<boolean> {
		if (call && 'v' in call && call.v === 4) {
			if (this.voiceV4?.cfg.callId===call.callId && this.voiceV4.cfg.own.voice.sid===sessionId)
				// The accept's full config completes a caller pre-listen; otherwise this is a reconnect.
				return this.voiceV4.awaitingRemote ? this.voiceV4.attach(call) : this.voiceV4.reconnect(call)
			if (!this.wallet || sessionId !== call.own.voice.sid || this.paused) return false
			const wallet = this.wallet
			try {
				const session = new VoiceV4Session(call, this.nodes, wallet.address,
					text => wallet.signMessage(text), frame => this.emit.voiceFrame(frame),
					event => {
						if (this.voiceV4 !== session) return
						this.voiceV4 = null
						this.emit.voiceV4Terminal?.(event)
					}, this.refreshVoiceNodes, event => this.emit.voiceV4Active?.(event))
				void this.voiceV4?.stop(false)
				this.voiceV4 = session
				const ready = await session.start()
				if (this.voiceV4 !== session) return false
				if (!ready) this.voiceV4 = null
				return ready
			} catch { return false }
		}
		if (!call && this.voiceV4?.cfg.own.voice.sid === sessionId) return false
		if (this.paused || !this.cfg || !sessionId) {
			this.emit.log('warn', `voice listen refused early: paused=${this.paused} cfg=${!!this.cfg} session=${!!sessionId}`)
			return false
		}
		let st: VoiceV3State | null = null
		const known = [this.voiceV3, this.voiceV3Retained].find((v) => v?.own.voice.sid === sessionId) ?? null
		if (known) st = known
		else if (call) st = this.buildVoiceV3State(call as VoiceCallV3Config)
		if (!st || st.own.voice.sid !== sessionId) {
			this.emit.log('warn', 'voice listen refused: no v3 call for this session')
			return false
		}
		if (this.voiceV3 && this.voiceV3 !== st) this.abortVoiceV3(this.voiceV3)
		this.voiceV3Retained = null
		this.voiceV3 = st
		st.stopped = false
		this.voiceReorder.clear()
		const opening = Promise.all([
			this.openVoiceV3Channel(st, 'voice'),
			this.openVoiceV3Channel(st, 'video'),
		])
		// Caller: our relays are chosen; tell the callee now, beside the listens. Its
		// chunks that arrive before our channel exists are posted again (voice-peer-wait).
		if (st.cfg.role === 'caller' && !st.relaysAnnounced) void this.sendVoiceChannelReady(st)
		const [voiceOk, videoOk] = await opening
		this.emit.log(voiceOk ? 'info' : 'warn', `voice v3 listen role=${st.cfg.role} voice=${voiceOk} video=${videoOk}`)
		if (voiceOk && !st.relaysAnnounced) void this.sendVoiceChannelReady(st)
		return voiceOk && this.voiceV3 === st
	}

	/**
	 * One own channel: `voice_listen` v3 to its relay through an entry that is
	 * neither the relay nor a mailbox. A relay that refuses or never answers is
	 * replaced by another random relay (twice at most); the peer is told.
	 */
	private async openVoiceV3Channel(st: VoiceV3State, which: 'voice' | 'video', attempt = 0): Promise<boolean> {
		const own = st.own[which]
		own.controller?.abort('voice_replace')
		own.ready = false
		if (own.reopenTimer) {
			clearTimeout(own.reopenTimer)
			own.reopenTimer = null
		}
		const relay = own.relay
		let inner: string
		try {
			inner = await encryptOpaqueVoiceCommand(await buildVoiceListenV3(own.wire, relay.domain), relay.armoredPublicKey)
		} catch (ex) {
			this.emit.log('warn', `voice v3 listen build failed: ${(ex as Error)?.message ?? String(ex)}`)
			return false
		}
		if (st.stopped || st !== this.voiceV3) return false
		const exclude = new Set([relay.domain, ...st.avoidDomains])
		const pool = this.nodes.filter((n) => hasEntryPgpKey(n) && !exclude.has(n.domain))
		const healthy = await pickHealthyGossipNodes(pool)
		const entry = getRandomNode(healthy.length ? healthy : pool)
		if (!entry) return false
		const controller = new AbortController()
		own.controller = controller
		const outcome = await this.runVoiceV3Sse(st, which, entry, inner, controller)
		if (outcome === 'ready') {
			own.ready = true
			own.reopenAttempt = 0
			return true
		}
		if (st.stopped || st !== this.voiceV3 || controller.signal.aborted) return false
		if (outcome === 'session_conflict' && attempt === 0) {
			// The relay still holds our last SSE: close it, then reopen the same session.
			await this.unlistenVoiceV3Channel(st, which)
			return this.openVoiceV3Channel(st, which, attempt + 1)
		}
		if (attempt >= 2) return false
		const next = this.pickVoiceRelay(st.avoidDomains, [relay.domain])
		if (!next) return false
		this.emit.log('warn', `voice v3 ${which} relay failed (${outcome}); another relay`)
		own.relay = next
		const ok = await this.openVoiceV3Channel(st, which, attempt + 1)
		if (ok && st.relaysAnnounced) {
			st.relaysAnnounced = false
			void this.sendVoiceChannelReady(st)
		}
		return ok
	}

	/**
	 * Runs one SSE until it closes. Resolves at the relay's first answer:
	 * `ready`, a refusal error from the relay, or `failed`.
	 */
	private runVoiceV3Sse(
		st: VoiceV3State,
		which: 'voice' | 'video',
		entry: NodeInfo,
		inner: string,
		controller: AbortController,
	): Promise<string> {
		const sessionId = st.own[which].sid
		return new Promise<string>((resolve) => {
			let settled = false
			const settle = (v: string) => {
				if (settled) return
				settled = true
				clearTimeout(timer)
				resolve(v)
			}
			const timer = setTimeout(() => settle('timeout'), 12_000)
			controller.signal.addEventListener('abort', () => settle('aborted'), { once: true })
			void (async () => {
				let opened = false
				try {
					const armored = await wrapArmorToEntryRoute(inner, entry.armoredPublicKey)
					const res = await fetch(postUrl(entry.domain), {
						method: 'POST',
						headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream', Connection: 'keep-alive' },
						body: JSON.stringify(buildPostBody(armored)),
						signal: controller.signal,
						cache: 'no-store',
						redirect: 'error',
					})
					if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`)
					const reader = res.body.getReader()
					const decoder = new TextDecoder()
					let buffer = ''
					const takeBlock = (): string | null => {
						const crlf = buffer.indexOf('\r\n\r\n')
						const lf = buffer.indexOf('\n\n')
						if (crlf < 0 && lf < 0) return null
						const cut = crlf >= 0 && (lf < 0 || crlf <= lf) ? crlf : lf
						const block = buffer.slice(0, cut)
						buffer = buffer.slice(cut + (cut === crlf ? 4 : 2))
						return block
					}
					while (!controller.signal.aborted) {
						const { value, done } = await reader.read()
						if (done) break
						buffer += decoder.decode(value, { stream: true })
						let block: string | null
						while ((block = takeBlock()) !== null) {
							const payload = block.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trimStart()).join('\n').trim()
							if (!payload) continue
							try {
								const frame = JSON.parse(payload) as Record<string, unknown>
								if (frame.t === 'c' && typeof frame.d === 'string') {
									void this.handleVoiceV3Chunk(st, which, frame.d)
								} else if (frame.type === 'voice_ready' && frame.ok === true && String(frame.sessionId || '') === sessionId) {
									if (Number(frame.listen) !== 3) {
										this.emit.log('warn', `voice v3 ${which} relay is not v3`)
										settle('not_v3')
										controller.abort('voice_not_v3')
										break
									}
									opened = true
									this.emit.log('info', `voice v3 ${which} ready`)
									settle('ready')
								}
							} catch { /* malformed frame */ }
						}
					}
					// A refusal is a plain JSON body, not an SSE event.
					if (!opened) {
						const rest = buffer.trim()
						try {
							const body = JSON.parse(rest.slice(rest.indexOf('{'))) as { ok?: boolean; error?: string }
							if (body.ok === false) {
								this.emit.log('warn', `voice v3 ${which} refused: ${body.error ?? ''}`)
								settle(String(body.error || 'refused'))
							}
						} catch { /* not JSON */ }
					}
					settle('closed')
					await reader.cancel().catch(() => {})
				} catch (ex) {
					if (!controller.signal.aborted) this.emit.log('warn', `voice v3 ${which} SSE failed: ${(ex as Error)?.message ?? String(ex)}`)
					settle('failed')
				}
				if (opened && !controller.signal.aborted && st === this.voiceV3 && !st.stopped) {
					st.own[which].ready = false
					this.emit.log('warn', `voice v3 ${which} closed`)
					// The page reconnects the voice channel; the video channel reopens here.
					if (which === 'video') this.scheduleVideoReopen(st)
				}
			})()
		})
	}

	private scheduleVideoReopen(st: VoiceV3State): void {
		const own = st.own.video
		if (own.reopenTimer) return
		const delay = Math.min(8_000, 1_000 * 2 ** own.reopenAttempt)
		own.reopenAttempt += 1
		own.reopenTimer = setTimeout(() => {
			own.reopenTimer = null
			if (st !== this.voiceV3 || st.stopped || own.ready) return
			void this.openVoiceV3Channel(st, 'video').then((ok) => {
				if (!ok && st === this.voiceV3 && !st.stopped) this.scheduleVideoReopen(st)
			})
		}, delay)
	}

	/**
	 * `voice_channel_ready_v3` on the peer's voice channel: the relays of our two
	 * channels. The caller sends it once both are open; either side sends it
	 * again after moving a channel to another relay. Retried every 300 ms for
	 * 10 s while the peer's channel is still opening.
	 */
	private async sendVoiceChannelReady(st: VoiceV3State): Promise<void> {
		if (st.announcing) return
		st.announcing = true
		// The caller announces while its listens open; a relay that moves meanwhile
		// is announced again when this one lands.
		const sentVoice = st.own.voice.relay.domain
		const sentVideo = st.own.video.relay.domain
		let stale = false
		try {
			const body = new TextEncoder().encode(JSON.stringify({
				type: 'voice_channel_ready_v3',
				callId: st.cfg.callId,
				voice: st.own.voice.relay.domain,
				voiceIp: st.own.voice.relay.ip_addr || '',
				voiceKey: utf8ToBase64(st.own.voice.relay.armoredPublicKey),
				video: st.own.video.relay.domain,
				videoIp: st.own.video.relay.ip_addr || '',
				videoKey: utf8ToBase64(st.own.video.relay.armoredPublicKey),
			}))
			const deadline = Date.now() + 10_000
			while (Date.now() < deadline && st === this.voiceV3 && !st.stopped) {
				const target = st.peer.voice
				if (target.relay) {
					const literal = await sealVoiceChunk({
						sessionKey: target.key,
						locator: target.locator,
						writeKey: target.wk,
						kind: VOICE_KIND_CONTROL,
						seq: 0,
						captureMs: Date.now(),
						data: body,
					})
					const inner = await encryptVoiceChunkLiteral(literal, target.relay.armoredPublicKey)
					const result = await this.postVoiceChunk(inner, new Set([target.relay.domain, ...st.avoidDomains]), st.entryPool)
					if (result.ok) {
						stale = st.own.voice.relay.domain !== sentVoice || st.own.video.relay.domain !== sentVideo
						st.relaysAnnounced = !stale
						this.emit.log('info', 'voice v3 channel ready sent')
						return
					}
					if (result.error !== 'target_voice_session_not_found' && result.error !== 'network' && result.error !== 'no_entry') {
						this.emit.log('warn', `voice v3 channel ready refused ${result.error ?? ''}`)
						return
					}
				}
				await new Promise((done) => setTimeout(done, 300))
			}
			this.emit.log('warn', 'voice v3 channel ready not delivered')
		} catch (ex) {
			this.emit.log('warn', `voice v3 channel ready error: ${(ex as Error)?.message ?? String(ex)}`)
		} finally {
			st.announcing = false
			if (stale && st === this.voiceV3 && !st.stopped) void this.sendVoiceChannelReady(st)
		}
	}

	private abortVoiceV3(st: VoiceV3State): void {
		st.stopped = true
		for (const which of ['voice', 'video'] as const) {
			const own = st.own[which]
			own.controller?.abort('voice_stop')
			own.controller = null
			own.ready = false
			if (own.reopenTimer) clearTimeout(own.reopenTimer)
			own.reopenTimer = null
		}
	}

	/** `voice_unlisten` for one own channel, to its relay. */
	private async unlistenVoiceV3Channel(st: VoiceV3State, which: 'voice' | 'video'): Promise<boolean> {
		const own = st.own[which]
		try {
			const inner = await encryptOpaqueVoiceCommand({
				command: 'voice_unlisten',
				sessionId: own.sid,
				timestamp: Math.floor(Date.now() / 1000),
			}, own.relay.armoredPublicKey)
			const result = await this.postVoiceCommandForJson(inner, new Set([own.relay.domain, ...st.avoidDomains]))
			return result !== null
		} catch {
			return false
		}
	}

	/** Close the call's SSEs but keep its channels, so a later listen reopens them. */
	private parkVoiceV3(): void {
		const st = this.voiceV3
		if (!st) return
		this.abortVoiceV3(st)
		this.voiceV3 = null
		this.voiceV3Retained = st
	}

	async stopVoiceListen(sessionId: string, notifyPeer=true): Promise<boolean> {
		if (this.voiceV4?.cfg.own.voice.sid === sessionId) {
			const session=this.voiceV4
			this.voiceV4=null
			await session.stop(notifyPeer)
			return true
		}
		const st = [this.voiceV3, this.voiceV3Retained].find((v) => v?.own.voice.sid === sessionId) ?? null
		if (!st) return true
		this.abortVoiceV3(st)
		if (this.voiceV3 === st) {
			this.voiceV3 = null
			this.voiceV3Retained = st
		}
		const done = await Promise.all([
			this.unlistenVoiceV3Channel(st, 'voice'),
			this.unlistenVoiceV3Channel(st, 'video'),
		])
		return done.every(Boolean)
	}

}

/** JSON control frame inside a decrypted voice payload, or null for media. */
function parseVoiceControl(plain: Uint8Array): Record<string, unknown> | null {
	if (!plain.length || plain[0] !== 0x7b) return null
	try {
		const obj = JSON.parse(new TextDecoder().decode(plain)) as unknown
		return obj && typeof obj === 'object' && typeof (obj as { type?: unknown }).type === 'string'
			? obj as Record<string, unknown>
			: null
	} catch {
		return null
	}
}
