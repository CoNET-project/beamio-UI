import { ethers } from 'ethers'
import { readKey } from 'openpgp'
import type { NodeInfo, VoiceFrame } from '../types.js'
import type { VoiceCallV4Config, VoiceV4Active, VoiceV4NodeRefresh, VoiceV4RuntimeChannel, VoiceV4Terminal } from '../voice-v4-runtime.js'
import { aesDecryptV1, aesEncryptV1, base64ToBytes } from '../voice-channel-v2.js'
import { openVoiceV4Blob, sealVoiceV4Chunk, VoiceV4ReceiveWindow, forgetVoiceV4NonceSequence } from '../voice-v4-media.js'
import { buildPostBody, encryptOpaqueVoiceCommand, encryptVoiceChunkLiteral, wrapArmorToEntryRoute } from '../envelope.js'
import { conetNodeUrl, mailboxDomainsFor, normalizeArmoredKey, pickVoiceV4Nodes } from '../nodes.js'
import { VoiceEntryPool } from '../voice-entry-pool.js'

type Kind = 'voice' | 'video'
type Own = { wire: VoiceV4RuntimeChannel; signedRelays: NodeInfo[]; relay: NodeInfo; abort: AbortController; ready: boolean; window: VoiceV4ReceiveWindow; lastControl: number; listenedRelay: NodeInfo | null }
type Remote = { sid: string; key: Uint8Array; wk: Uint8Array; relay: NodeInfo | null; seq: number; controlSeq: number }
type ReadyAnnounce = { voiceRelay: string; videoRelay: string; seq: number; at: number }
type ReadyDecision = { kind: 'ignore' } | { kind: 'same'; seq: number } | { kind: 'adopt'; seq: number; voice: NodeInfo; video: NodeInfo }
const controlText = (v: { type: string; callId: string; sessionId: string; from: string; at: number; seq: number }) =>
  ['CoNET voice_frame_v2', `type:${v.type}`, `callId:${v.callId}`, `sessionId:${v.sessionId}`, `from:${v.from}`, `at:${v.at}`, `seq:${v.seq}`].join('\n')
/** B6 r6: ready carries the sender's own voice and video receiving relays; both are signed (canonical lines after seq). */
const relayLabel = (v: unknown): v is string => typeof v === 'string' && /^[A-Z0-9](?:[A-Z0-9-]{0,61}[A-Z0-9])?$/.test(v)
const controlTextFor = (v: Record<string, unknown>): string =>
  v.type === 'voice_channel_ready_v3'
    ? [controlText(v as never), `voiceRelay:${String(v.voiceRelay)}`, `videoRelay:${String(v.videoRelay)}`].join('\n')
    : controlText(v as never)
const validControl = (v: unknown, cfg: VoiceCallV4Config, last: number): v is {type:'voice_channel_ready_v3'|'voice_end_v1';callId:string;sessionId:string;from:string;at:number;seq:number;sig:string;voiceRelay?:string;videoRelay?:string} => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false
  const f = v as Record<string, unknown>
  const ready = f.type === 'voice_channel_ready_v3'
  const keys = ready ? 'at,callId,from,seq,sessionId,sig,type,videoRelay,voiceRelay' : 'at,callId,from,seq,sessionId,sig,type'
  if (Object.keys(f).sort().join(',') !== keys ||
    (f.type !== 'voice_channel_ready_v3' && f.type !== 'voice_end_v1') || f.callId !== cfg.callId ||
    (ready && (!relayLabel(f.voiceRelay) || !relayLabel(f.videoRelay))) ||
    f.sessionId !== cfg.sessionId || f.from !== cfg.peer.toLowerCase() || !Number.isSafeInteger(f.seq) ||
    (f.seq as number) <= last || !Number.isSafeInteger(f.at) || (f.at as number) < Date.now()-60_000 ||
    (f.at as number) > Date.now()+5_000 || typeof f.sig !== 'string') return false
  try { return ethers.verifyMessage(controlTextFor(f), f.sig).toLowerCase() === cfg.peer.toLowerCase() } catch { return false }
}
const pageControl = (v:unknown, callId:string):boolean => {
  if (!v || typeof v!=='object' || Array.isArray(v)) return false
  const c=v as Record<string,unknown>
  return c.callId===callId && Number.isSafeInteger(c.timestamp) &&
    ['voice_media_caps_v1','voice_video_enable_v1','voice_video_disable_v1'].includes(String(c.type))
}


const channels = ['voice', 'video'] as const
const transportTimeout = 12_000
const mediaAttemptTimeout = 1_500
const mediaFrameTimeout = 2_000
const mediaAttemptMinRemaining = 600
type Delivery = 'accepted' | 'missing' | 'refused' | 'unavailable'
type PostOutcome = {
  delivery: Delivery | 'retry'
  httpStatus: number | null
  gotResponse: boolean
  businessError: string | null
  transportFailure: boolean
  entryIneligible?: boolean
}
/** Relay answers whose outcome is unknown and retryable; only voice_temp_reused refuses outright. */
const RETRYABLE_DELIVERY_ERRORS: ReadonlySet<string> = new Set([
  'unavailable', 'no_route', 'target_voice_session_closed', 'session_conflict', 'pool_full',
])

/** The refusal code a listen answers in its body (JSON without SSE framing), or undefined. */
function listenRefusal(rest: string): string | undefined {
  const text = rest.trim()
  if (!text.startsWith('{')) return undefined
  try {
    const body = JSON.parse(text) as { ok?: unknown; error?: unknown } | null
    return body?.ok === false && typeof body.error === 'string' ? body.error : undefined
  } catch { return undefined }
}

/** Race non-cancellable crypto and I/O against the same authority that owns their results. */
function within<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  if (signal.aborted) return Promise.reject(new Error('voice_operation_cancelled'))
  return new Promise((resolve, reject) => {
    const abort = () => reject(new Error('voice_operation_cancelled'))
    signal.addEventListener('abort', abort, { once: true })
    const cleanup = () => signal.removeEventListener('abort', abort)
    void Promise.resolve().then(() => {
      if (signal.aborted) throw new Error('voice_operation_cancelled')
      return work()
    }).then(value => {
      cleanup()
      resolve(value)
    }, error => {
      cleanup()
      reject(error)
    })
  })
}

function budget(parent: AbortSignal, deadline: number, controller = new AbortController(), revoked?: AbortSignal) {
  const abort = () => controller.abort()
  if (parent.aborted || revoked?.aborted || Date.now() >= deadline) abort()
  else {
    parent.addEventListener('abort', abort, { once: true })
    revoked?.addEventListener('abort', abort, { once: true })
  }
  const timer = setTimeout(abort, Math.max(0, deadline - Date.now()))
  return {
    signal: controller.signal,
    deadline,
    current: () => !controller.signal.aborted && Date.now() < deadline,
    release: () => {
      clearTimeout(timer)
      parent.removeEventListener('abort', abort)
      revoked?.removeEventListener('abort', abort)
    },
    abort,
  }
}
type Budget = ReturnType<typeof budget>
type RouteSnapshot = Readonly<{
  entries: readonly NodeInfo[]
  blockNumber: number
  blockHash: string
  revoked: AbortSignal
}>

function freezeEntries(entries: readonly NodeInfo[]): readonly NodeInfo[] {
  return Object.freeze(entries.map(entry => Object.freeze({ ...entry })))
}

function delay(ms: number, scope: Budget): Promise<void> {
  if (!scope.current()) return Promise.resolve()
  return new Promise(resolve => {
    const done = () => {
      clearTimeout(timer)
      scope.signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, Math.min(ms, scope.deadline - Date.now()))
    scope.signal.addEventListener('abort', done, { once: true })
  })
}

/** Runs one V4 call inside the existing chat Worker. */
export class VoiceV4Session {
  private readonly uiKey: Uint8Array
  private readonly own: Record<Kind, Own>
  private readonly remote: Record<Kind, Remote>
  private readonly lifetime = new AbortController()
  private readonly deadline: number
  private readonly excludedDomains: Set<string>
  private routeEpoch = new AbortController()
  private routeSnapshot: RouteSnapshot
  private readonly retiredBlockHashes = new Set<string>()
  private refreshRequest: Promise<void> | null = null
  private starting: Promise<boolean> | null = null
  private stopped = false
  private active = false
  private readySeen = new Set<Kind>()
  private lastRxAt = Date.now()
  private lastTxOkAt = Date.now()
  private watchdog: ReturnType<typeof setInterval> | null = null
  /** The setup deadline scope while establishing; an announcement that cannot be placed fails it (B6 §14.3). */
  private setupScope: Budget | null = null
  /** Highest ready announcement seq adopted so far (B6 §6). */
  private announcedSeq = 0
  /** B6 §5: phase B (own ready probes, peer readiness, 60 s deadline) starts once. */
  private setupStarted = false
  private readyProbesDone = false
  private setupAbortCleanup: (() => void) | null = null
  private setupTimer: ReturnType<typeof setTimeout> | null = null
  /** True while a caller pre-listen waits for the accept's remote material (attach). Absent or false = remote known. */
  private remotePending = false
  /** Both own listens are open (phase A complete); the remote may then be attached. */
  private listening = false
  /** R3-P1: the keyID label of the relay each remote channel announced (offer cv/cV or accept ev/eV); empty until known. */
  private remoteLabel: Record<Kind, string> = { voice: '', video: '' }
  /** Per-call entry pool for media frames only. Signalling still uses candidates(). */
  private readonly mediaEntryPool: VoiceEntryPool<NodeInfo>
  /** Read-only media counters for page diagnostics (M-1); no bridge / QA hooks. */
  private readonly mediaStats = { rxDecryptFail: 0, rxReplayDrop: 0, txOk: 0, txFail: 0, txRetry: 0 }

  constructor(
    readonly cfg: VoiceCallV4Config,
    nodes: NodeInfo[],
    ownAddress: string,
    private readonly sign: (text: string) => Promise<string>,
    private readonly emit: (frame: VoiceFrame) => void,
    private readonly emitTerminal?: (event: VoiceV4Terminal) => void,
    private readonly refreshNodes?: VoiceV4NodeRefresh,
    private readonly emitActive?: (event: VoiceV4Active) => void,
  ) {
    if (cfg.v !== 4 || cfg.self !== ownAddress.toLowerCase() || cfg.peer === ownAddress.toLowerCase() ||
        (cfg.role !== 'caller' && cfg.role !== 'callee') || (cfg.prelisten && cfg.role !== 'caller') ||
        !Number.isSafeInteger(cfg.setupDeadline) || cfg.setupDeadline <= Date.now() ||
        !/^[0-9a-f]{32}$/.test(cfg.sessionId) ||
        !/^[0-9a-f]{32}$/.test(cfg.callId) || cfg.uiKey.length > 80) throw new Error('bad_v4_config')
    this.uiKey = base64ToBytes(cfg.uiKey)
    this.deadline = cfg.setupDeadline
    if (this.uiKey.length !== 32) throw new Error('bad_v4_ui_key')
    const relays = freezeEntries(pickVoiceV4Nodes(nodes, ...cfg.avoidRoutes))
    if (relays.length < 2) throw new Error('no_v4_relay_or_entry')
    this.excludedDomains = new Set([...mailboxDomainsFor(nodes, ...cfg.avoidRoutes)].map(n => n.toLowerCase()))
    const pick = (wire: VoiceV4RuntimeChannel): Own => {
      const signedRelays = relays.filter(n => wire.listens[n.domain]?.sessionId === wire.sid)
      if (!signedRelays.length) throw new Error('no_signed_v4_relay')
      // R3-P1: the relay this channel announced (wire.relay, the keyID label of its relayArmor) is the one it receives on.
      const announced = wire.relay?.toLowerCase()
      const relay = announced ? signedRelays.find(n => n.domain.toLowerCase() === announced) : signedRelays[0]
      if (!relay) throw new Error('no_signed_v4_relay')
      return { wire, signedRelays, relay, abort:new AbortController(), ready:false,
        window:new VoiceV4ReceiveWindow(), lastControl:0, listenedRelay:null }
    }
    this.own = { voice:pick(cfg.own.voice), video:pick(cfg.own.video) }
    const remote = (c: VoiceCallV4Config['remote']['voice']): Remote => {
      const key = base64ToBytes(c.key), wk = base64ToBytes(c.wk)
      if (key.length !== 32 || wk.length !== 32 || !/^[0-9a-f]{32}$/.test(c.sid)) throw new Error('bad_v4_remote')
      return { sid:c.sid, key, wk, relay:null, seq:0, controlSeq:0 }
    }
    this.routeSnapshot = Object.freeze({
      entries:relays, blockNumber:-1, blockHash:'', revoked:this.routeEpoch.signal,
    })
    // Media frames use a per-call latency band; signalling keeps candidates().
    this.mediaEntryPool = new VoiceEntryPool<NodeInfo>(async (count, exclude) => {
      const blocked = new Set<string>()
      for (const d of exclude) blocked.add(d.toLowerCase())
      for (const d of this.excludedDomains) blocked.add(d)
      const avail = this.routeSnapshot.entries.filter(n =>
        !blocked.has(n.domain.toLowerCase()) && this.eligible(this.routeSnapshot, n))
      return this.shuffle(avail).slice(0, Math.max(0, count))
    })
    // A pre-listen has no remote yet; attach() supplies it from the accept.
    this.remotePending = !!cfg.prelisten
    if (cfg.prelisten) {
      const empty = (): Remote => ({ sid:'', key:new Uint8Array(0), wk:new Uint8Array(0), relay:null, seq:0, controlSeq:0 })
      this.remote = { voice: empty(), video: empty() }
    } else {
      this.remote = { voice:remote(cfg.remote.voice), video:remote(cfg.remote.video) }
      // The peer's offer or accept announced its receiving relay; a ready must identify the same relay.
      for (const which of channels) {
        const label = cfg.remote[which].relay
        if (label) {
          this.remoteLabel[which] = label
          this.remote[which].relay = this.findRelay(label)
        }
      }
    }
  }

  start(): Promise<boolean> {
    if (this.stopped) return Promise.resolve(false)
    if (this.active) return Promise.resolve(true)
    this.starting ??= this.establish()
    return this.starting
  }

  private async establish(): Promise<boolean> {
    const scope = budget(this.lifetime.signal, this.deadline)
    this.setupScope = scope
    // B6 §5 step 2: phase A is only this side's own two listens; the callee may then send its accept.
    let opened = false
    try {
      opened = (await Promise.all(channels.map(which => this.open(which, scope)))).every(Boolean)
    } catch { opened = false }
    if (!opened || this.stopped) {
      scope.abort()
      scope.release()
      this.setupScope = null
      if (!this.active) await this.stop(false)
      return false
    }
    // The 60 s setup deadline keeps its start (B6 §6); it covers phase B as well.
    this.setupTimer = setTimeout(() => this.failSetup(), Math.max(0, this.deadline - Date.now()))
    this.listening = true
    // The caller already holds the callee's accept, so its ready can go out now. A pre-listen waits for attach().
    if (this.cfg.role === 'caller') this.beginSetup()
    return true
  }

  /** True while a caller pre-listen holds only its own listens and waits for attach(). */
  get awaitingRemote(): boolean { return this.remotePending === true }

  /**
   * The accept's remote material completes a caller pre-listen. The own listens and their keys stay as they were
   * opened (no listen is sent again); the remote channels and the callee's receiving relays (accept ev/eV labels) are
   * added, then phase B starts. False for a call or own-material mismatch (no effect). An unknown relay label fails the setup.
   */
  attach(cfg: VoiceCallV4Config): boolean {
    if (this.stopped || this.active || !this.remotePending || !this.listening || cfg.prelisten || cfg.v !== 4 ||
        cfg.callId !== this.cfg.callId || cfg.sessionId !== this.cfg.sessionId || cfg.self !== this.cfg.self ||
        cfg.peer !== this.cfg.peer || cfg.role !== this.cfg.role || cfg.uiKey !== this.cfg.uiKey ||
        channels.some(which => cfg.own[which].sid !== this.own[which].wire.sid ||
          cfg.own[which].key !== this.own[which].wire.key || cfg.own[which].wk !== this.own[which].wire.wk)) return false
    const parsed = channels.map(which => {
      const c = cfg.remote[which]
      const key = base64ToBytes(c.key), wk = base64ToBytes(c.wk)
      const relay = c.relay ? this.findRelay(c.relay) : null
      if (key.length !== 32 || wk.length !== 32 || !/^[0-9a-f]{32}$/.test(c.sid) || !relay) return null
      return { which, sid: c.sid, key, wk, relay, label: c.relay as string }
    })
    if (parsed.some(entry => entry === null)) { this.failSetup(); return false }
    for (const entry of parsed) {
      if (!entry) continue
      const target = this.remote[entry.which]
      target.sid = entry.sid
      target.key = entry.key
      target.wk = entry.wk
      target.relay = entry.relay
      this.remoteLabel[entry.which] = entry.label
    }
    this.remotePending = false
    this.beginSetup()
    return true
  }

  /** B6 §5 phase B: own ready probes, then peer readiness; starts once, on the first verified peer ready for callee. */
  private beginSetup(): void {
    const scope = this.setupScope
    if (this.setupStarted || this.stopped || this.active || !scope || this.remotePending) return
    this.setupStarted = true
    this.readyProbesDone = false
    if (!scope.current()) {
      this.failSetup()
      return
    }
    const onAbort = () => {
      // Defer via microtask so an explicit failSetup(cause) that aborts setupScope finishes terminate(cause) first.
      void Promise.resolve().then(() => {
        if (!this.stopped && !this.active && this.setupScope === scope) this.failSetup()
      })
    }
    scope.signal.addEventListener('abort', onAbort, { once: true })
    this.setupAbortCleanup = () => scope.signal.removeEventListener('abort', onAbort)
    void (async () => {
      const results = await Promise.all(channels.map(which => this.readyProbe(which, scope)))
      if (this.stopped || this.active || this.setupScope !== scope) return
      if (!scope.current() || !results.every(Boolean)) return this.failSetup()
      this.readyProbesDone = true
      this.tryCompleteSetup()
    })().catch(() => this.failSetup())
  }

  private tryCompleteSetup(): void {
    const scope = this.setupScope
    if (this.stopped || this.active || this.remotePending || !this.readyProbesDone || !scope) return
    if (!scope.current()) {
      this.failSetup()
      return
    }
    if (this.transportReady() && this.readySeen.size === channels.length) {
      this.completeSetup(scope)
    }
  }

  private completeSetup(scope: Budget): void {
    if (this.stopped || this.active) return
    if (this.setupTimer) { clearTimeout(this.setupTimer); this.setupTimer = null }
    this.setupAbortCleanup?.()
    this.setupAbortCleanup = null
    this.active = true
    this.watchdog = setInterval(() => {
      const now = Date.now()
      if (now - this.lastRxAt >= 25_000 && now - this.lastTxOkAt >= 25_000) this.terminate('connection_lost')
    }, 1000)
    this.setupScope = null
    scope.release()
    // The active signal reaches the page once, here only (never on a repeat, a terminal or a failed setup).
    this.emitActive?.({ eoa: this.cfg.self, callId: this.cfg.callId, sessionId: this.cfg.sessionId, generation: this.own.voice.wire.sid })
  }

  /**
   * A setup that fails after phase A ends with the setup-failure cause (PWA-internal; never connection_lost).
   * voice_temp_reused is the exception: it ends the setup at once with connection_lost.
   */
  private failSetup(cause: VoiceV4Terminal['cause'] = 'voice_accept_or_relay_failed'): void {
    if (this.stopped || this.active) return
    if (this.setupTimer) { clearTimeout(this.setupTimer); this.setupTimer = null }
    this.setupScope?.abort()
    this.setupScope?.release()
    this.setupScope = null
    this.terminate(cause)
  }

  private transportReady(): boolean {
    return this.own.voice.ready && this.own.video.ready
  }

  /** Keep this call's sid, keys, nonces and replay windows on reconnect. */
  async reconnect(cfg: VoiceCallV4Config): Promise<boolean> {
    if (this.stopped || cfg.callId !== this.cfg.callId || cfg.sessionId !== this.cfg.sessionId ||
        cfg.self !== this.cfg.self || cfg.peer !== this.cfg.peer || cfg.role !== this.cfg.role || cfg.uiKey !== this.cfg.uiKey ||
        channels.some(which => {
          const own = this.own[which].wire, remote = this.cfg.remote[which]
          return cfg.own[which].sid !== own.sid || cfg.own[which].key !== own.key || cfg.own[which].wk !== own.wk ||
            cfg.remote[which].sid !== remote.sid || cfg.remote[which].key !== remote.key || cfg.remote[which].wk !== remote.wk
        })) return false
    if (!this.active) return this.start()
    const scope = budget(this.lifetime.signal, Date.now() + 8_000)
    try {
      const opened = await Promise.all(channels.map(which => {
        const channel = this.own[which]
        if (channel.ready) return Promise.resolve(true)
        const label = channel.relay.domain
        const renewed = cfg.own[which].listens[label]
        if (renewed?.sessionId === channel.wire.sid) {
          channel.wire = { ...channel.wire, listens: { ...channel.wire.listens, [label]: renewed } }
        }
        return this.open(which, scope)
      }))
      if (!opened.every(Boolean) || !scope.current()) return false
      return (await Promise.all(channels.map(which => this.readyProbe(which, scope)))).every(Boolean)
    } finally {
      scope.abort()
      scope.release()
    }
  }

  private shuffle(nodes: readonly NodeInfo[]): NodeInfo[] {
    const result = [...nodes]
    for (let i = result.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1))
      const selected = result[i]
      result[i] = result[j]
      result[j] = selected
    }
    return result
  }

  private eligible(snapshot: RouteSnapshot, node: NodeInfo): boolean {
    return snapshot.entries.some(candidate => candidate.domain.toLowerCase() === node.domain.toLowerCase() &&
      normalizeArmoredKey(candidate.armoredPublicKey) === normalizeArmoredKey(node.armoredPublicKey))
  }

  private candidates(snapshot: RouteSnapshot, exclude: string): NodeInfo[] {
    return this.shuffle(snapshot.entries.filter(n => n.domain.toLowerCase() !== exclude.toLowerCase()))
  }

  private async refresh(scope: Budget): Promise<void> {
    const read = this.refreshNodes
    if (!read || !scope.current()) return
    if (this.refreshRequest) return this.refreshRequest
    const request = (async () => {
      try {
        const snapshot = await within(scope.signal, () => read(scope.signal, scope.deadline))
        if (!scope.current() || !snapshot || !Number.isSafeInteger(snapshot.blockNumber) ||
            snapshot.blockNumber < 0 || !/^0x[0-9a-f]{64}$/i.test(snapshot.blockHash) ||
            !Array.isArray(snapshot.nodes)) return
        const blockHash = snapshot.blockHash.toLowerCase()
        const previous = this.routeSnapshot
        if (snapshot.blockNumber < previous.blockNumber || this.retiredBlockHashes.has(blockHash) ||
            (snapshot.blockNumber === previous.blockNumber && blockHash === previous.blockHash)) return
        const avoid = new Set(this.excludedDomains)
        for (const armor of this.cfg.avoidRoutes) {
          try {
            const key = await within(scope.signal, () => readKey({ armoredKey: armor }))
            const encryptionKey = await within(scope.signal, () => key.getEncryptionKey())
            avoid.add(encryptionKey.getKeyID().toHex().toLowerCase())
          } catch { /* The existing signed mailbox label and armor exclusions still apply. */ }
        }
        if (!scope.current()) return
        const entries = pickVoiceV4Nodes(snapshot.nodes, ...this.cfg.avoidRoutes)
        const eligible = freezeEntries(entries.filter(node => !avoid.has(node.domain.toLowerCase())))
        // A new height supplies the next round. A verified fork replacement at the
        // same height revokes every in-flight round from the previous routing epoch.
        const replaced = snapshot.blockNumber === previous.blockNumber
        const obsolete = this.routeEpoch
        if (replaced) {
          this.retiredBlockHashes.add(previous.blockHash)
          this.routeEpoch = new AbortController()
        }
        this.routeSnapshot = Object.freeze({
          entries:eligible, blockNumber:snapshot.blockNumber, blockHash, revoked:this.routeEpoch.signal,
        })
        if (replaced) obsolete.abort()
      } catch { /* An unavailable or expired read leaves the last verified candidates as-is. */ }
    })()
    this.refreshRequest = request
    try { await request }
    finally { if (this.refreshRequest === request) this.refreshRequest = null }
  }

  private async post(inner: string, relay: NodeInfo, scope: Budget, snapshot: RouteSnapshot): Promise<Delivery> {
    for (const entry of this.candidates(snapshot, relay.domain)) {
      if (!scope.current()) break
      const result = await this.postViaEntry(inner, entry, relay, scope, snapshot)
      // Soft 'retry' (RETRYABLE / transport) continues to the next entry; hard 'unavailable'
      // (unrecognized refusal) stops after this POST so signalling does not fan out.
      if (result.delivery === 'retry') continue
      return result.delivery
    }
    return 'unavailable'
  }

  /**
   * Media frames pick entry via VoiceEntryPool (latency band), at most 3 tries.
   * listen / ready / end keep post() → candidates() full-table random.
   */
  private async postMedia(
    inner: string, relay: NodeInfo, scope: Budget, snapshot: RouteSnapshot, mediaFrameBudget = false,
  ): Promise<Delivery> {
    const tried = new Set<string>([relay.domain, ...this.excludedDomains])
    let outcome: Delivery = 'unavailable'
    const pendingTransportFails: Array<Pick<PostOutcome, 'httpStatus' | 'gotResponse' | 'businessError'> & { domain: string }> = []
    let frameHadSuccess = false
    const settleTransportFails = () => {
      for (const failure of pendingTransportFails) {
        this.mediaEntryPool.record(failure.domain, 0, false, failure.httpStatus, failure.gotResponse,
          failure.businessError, frameHadSuccess, Date.now())
      }
      pendingTransportFails.length = 0
    }
    for (let wave = 0; wave < 3 && scope.current(); wave++) {
      const entry = await this.mediaEntryPool.next(tried)
      if (!entry) break
      tried.add(entry.domain)
      if (!this.eligible(snapshot, entry)) {
        this.mediaEntryPool.disqualify(entry.domain)
        continue
      }
      const remaining = scope.deadline - Date.now()
      if (mediaFrameBudget && remaining < mediaAttemptMinRemaining) break
      const startedAt = Date.now()
      const attemptTimeout = mediaFrameBudget ? Math.min(mediaAttemptTimeout, remaining) : undefined
      const result = await this.postViaEntry(inner, entry, relay, scope, snapshot, attemptTimeout)
      if (result.entryIneligible) {
        this.mediaEntryPool.disqualify(entry.domain)
        continue
      }
      if (result.delivery === 'accepted') {
        frameHadSuccess = true
        this.mediaEntryPool.record(entry.domain, Date.now() - startedAt, true)
        this.mediaStats.txOk += 1
        settleTransportFails()
        return result.delivery
      }
      if (result.businessError) {
        this.mediaEntryPool.record(entry.domain, 0, false, result.httpStatus, result.gotResponse,
          result.businessError, false, Date.now())
      }
      if (result.delivery === 'refused') {
        this.mediaStats.txFail += 1
        settleTransportFails()
        return result.delivery
      }
      if (result.delivery === 'missing') {
        this.mediaStats.txFail += 1
        settleTransportFails()
        return 'missing'
      }
      if (result.delivery === 'unavailable') {
        // Hard stop: unrecognized refusal — do not burn further pool entries.
        this.mediaStats.txFail += 1
        settleTransportFails()
        return result.delivery
      }
      // Transport failures are settled only after the frame establishes whether a different
      // entry succeeded. A 200 business response is never treated as an entry failure.
      if (result.transportFailure) pendingTransportFails.push({
        domain: entry.domain, httpStatus: result.httpStatus, gotResponse: result.gotResponse,
        businessError: result.businessError,
      })
      this.mediaStats.txRetry += 1
      outcome = 'unavailable'
    }
    settleTransportFails()
    // Accepted / refused / hard unavailable already returned above; remaining waves end as missing or unavailable.
    this.mediaStats.txFail += 1
    return outcome
  }

  /**
   * Internal entry outcome. Soft `'retry'` means try another entry (RETRYABLE codes + transport).
   * Hard `'unavailable'` means stop after this POST (unrecognized refusal body).
   */
  private async postViaEntry(
    inner: string, entry: NodeInfo, relay: NodeInfo, scope: Budget, snapshot: RouteSnapshot,
    timeout = transportTimeout,
  ): Promise<PostOutcome> {
    const url = conetNodeUrl(entry.domain)
    if (!url) return { delivery: 'retry', httpStatus: null, gotResponse: false, businessError: null, transportFailure: true }
    const attempt = budget(scope.signal, Math.min(scope.deadline, Date.now() + timeout))
    let httpStatus: number | null = null
    let gotResponse = false
    try {
      const armor = await within(attempt.signal, () => wrapArmorToEntryRoute(inner, entry.armoredPublicKey))
      if (!attempt.current()) {
        return { delivery: 'retry', httpStatus, gotResponse, businessError: null, transportFailure: true }
      }
      if (!this.eligible(snapshot, entry)) {
        return { delivery: 'retry', httpStatus, gotResponse, businessError: null, transportFailure: false, entryIneligible: true }
      }
      if (!this.eligible(snapshot, relay)) return { delivery: 'retry', httpStatus, gotResponse, businessError: null, transportFailure: false }
      const response = await within(attempt.signal, () => fetch(url, {
        method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(buildPostBody(armor)),
        referrerPolicy:'no-referrer', redirect:'error', signal:attempt.signal,
      }))
      gotResponse = true
      httpStatus = response.status
      if (!attempt.current() || !response.ok || response.redirected) {
        return { delivery: 'retry', httpStatus, gotResponse, businessError: null, transportFailure: true }
      }
      const text = await within(attempt.signal, () => response.text())
      if (!attempt.current()) return { delivery: 'retry', httpStatus, gotResponse, businessError: null, transportFailure: true }
      if (!this.eligible(snapshot, relay)) return { delivery: 'retry', httpStatus, gotResponse, businessError: null, transportFailure: false }
      let body: { ok?: unknown; error?: unknown } | null
      try { body = JSON.parse(text) as { ok?: unknown; error?: unknown } | null }
      catch { return { delivery: 'retry', httpStatus, gotResponse, businessError: null, transportFailure: true } }
      if (body?.ok === true) return { delivery: 'accepted', httpStatus, gotResponse, businessError: null, transportFailure: false }
      if (httpStatus === 200 && body?.ok === false && typeof body.error === 'string' && body.error.trim().length > 0) {
        if (RETRYABLE_DELIVERY_ERRORS.has(body.error)) return { delivery: 'retry', httpStatus, gotResponse, businessError: body.error, transportFailure: false }
        if (body.error === 'voice_temp_reused') return { delivery: 'refused', httpStatus, gotResponse, businessError: body.error, transportFailure: false }
        if (body.error === 'target_voice_session_not_found') return { delivery: 'missing', httpStatus, gotResponse, businessError: body.error, transportFailure: false }
        return { delivery: 'unavailable', httpStatus, gotResponse, businessError: body.error, transportFailure: false }
      }
      return { delivery: 'retry', httpStatus, gotResponse, businessError: null, transportFailure: true }
    } catch { /* Transport failure or malformed response: soft retry. */ }
    finally {
      attempt.abort()
      attempt.release()
    }
    return { delivery: 'retry', httpStatus, gotResponse, businessError: null, transportFailure: true }
  }

  /** M-1: read-only media counters + entry-pool snapshot (no bridge / QA hooks). */
  mediaDiagnostics(): {
    rxDecryptFail: number; rxReplayDrop: number; txOk: number; txFail: number; txRetry: number
    entryPool: Array<{ domain: string; ms: number | null; samples: number }>
  } {
    return {
      ...this.mediaStats,
      entryPool: this.mediaEntryPool.snapshot(),
    }
  }

  private async open(which: Kind, scope: Budget): Promise<boolean> {
    let retry = 0
    while (scope.current()) {
      const snapshot = this.routeSnapshot
      const round = budget(scope.signal, scope.deadline, undefined, snapshot.revoked)
      try {
        if (await this.openRound(which, round, snapshot)) return true
      } finally { round.release() }
      if (snapshot.revoked.aborted) continue
      await delay(Math.min(8000, 1000 * 2 ** retry++), scope)
      await this.refresh(scope)
    }
    return false
  }

  private async openRound(which: Kind, scope: Budget, snapshot: RouteSnapshot): Promise<boolean> {
    const channel = this.own[which]
    // B6 §5 step 2: the accept announced this channel's receiving relay; the listen must open at that relay.
    const announced = channel.wire.relay?.toLowerCase()
    const pool = announced ? channel.signedRelays.filter(node => node.domain.toLowerCase() === announced) : channel.signedRelays
    const signedRelays = this.active ? [channel.relay] : this.shuffle(pool)
    for (const relay of signedRelays) {
      const command = channel.wire.listens[relay.domain]
      if (!scope.current()) return false
      if (command?.sessionId !== channel.wire.sid || Math.abs(Date.now() - command.timestamp * 1000) > 60_000) continue
      if (!this.eligible(snapshot, relay)) continue
      let inner: string
      try { inner = await within(scope.signal, () => encryptOpaqueVoiceCommand(command, relay.armoredPublicKey)) }
      catch { continue }
      for (const entry of this.candidates(snapshot, relay.domain)) {
        if (!scope.current()) return false
        if (await this.openEntry(which, relay, entry, inner, scope, snapshot)) return true
      }
    }
    return false
  }

  /** Ask the relay that may still hold this sid's listen to drop it (unsigned voice_unlisten, via entry). */
  private async unlisten(which: Kind, relay: NodeInfo, entry: NodeInfo, scope: Budget, snapshot: RouteSnapshot): Promise<boolean> {
    const url = conetNodeUrl(entry.domain)
    if (!url) return false
    const sessionId = this.own[which].wire.sid
    const attempt = budget(scope.signal, Math.min(scope.deadline, Date.now() + transportTimeout))
    try {
      const inner = await within(attempt.signal, () => encryptOpaqueVoiceCommand({ command: 'voice_unlisten', sessionId }, relay.armoredPublicKey))
      const armor = await within(attempt.signal, () => wrapArmorToEntryRoute(inner, entry.armoredPublicKey))
      if (!attempt.current() || !this.eligible(snapshot, entry) || !this.eligible(snapshot, relay)) return false
      const response = await within(attempt.signal, () => fetch(url, {
        method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(buildPostBody(armor)),
        cache:'no-store', redirect:'error', referrerPolicy:'no-referrer', signal:attempt.signal,
      }))
      if (!attempt.current() || !response.ok || response.redirected) return false
      const text = await within(attempt.signal, () => response.text())
      const body = JSON.parse(text) as { ok?: unknown; sessionId?: unknown } | null
      return body?.ok === true && body.sessionId === sessionId
    } catch { return false }
    finally {
      attempt.abort()
      attempt.release()
    }
  }

  private async openEntry(
    which: Kind, relay: NodeInfo, entry: NodeInfo, inner: string, scope: Budget, snapshot: RouteSnapshot,
  ): Promise<boolean> {
    const url = conetNodeUrl(entry.domain)
    if (!url) return false
    const channel = this.own[which]
    const stream = new AbortController()
    channel.abort.abort()
    channel.abort = stream
    channel.relay = relay
    const attempt = budget(scope.signal, Math.min(scope.deadline, Date.now() + transportTimeout), stream)
    let ready = false
    try {
      const armor = await within(attempt.signal, () => wrapArmorToEntryRoute(inner, entry.armoredPublicKey))
      if (!attempt.current() || !this.eligible(snapshot, entry) || !this.eligible(snapshot, relay)) return false
      // A listen already sent for this sid may still hold its session at the old relay (the SI answers
      // session_conflict to a re-listen), so that relay gets voice_unlisten first; no listen goes out without it.
      if (channel.listenedRelay && !await this.unlisten(which, channel.listenedRelay, entry, attempt, snapshot)) return false
      channel.listenedRelay = relay
      const response = await within(attempt.signal, () => fetch(url, {
        method:'POST', headers:{'Content-Type':'application/json', Accept:'text/event-stream'},
        body:JSON.stringify(buildPostBody(armor)), signal:attempt.signal, cache:'no-store',
        redirect:'error', referrerPolicy:'no-referrer',
      }))
      if (!attempt.current() || !response.ok || response.redirected || !response.body) return false
      const body = response.body
      const ok = await within(attempt.signal, () => new Promise<boolean>(resolve => {
        void this.readSse(which, body, stream, attempt, (done, refusal) => {
          // A listen answered voice_temp_reused ends the setup at once.
          if (refusal === 'voice_temp_reused') this.failSetup('connection_lost')
          resolve(done)
        }).catch(() => resolve(false))
      }))
      ready = ok && attempt.current() && channel.ready && channel.abort === stream
      return ready
    } catch { return false }
    finally {
      attempt.release()
      if (!ready) attempt.abort()
    }
  }

  private async readSse(
    which: Kind, body: ReadableStream<Uint8Array>, stream: AbortController, opening: Budget,
    ready: (ok: boolean, refusal?: string) => void,
  ): Promise<void> {
    const channel = this.own[which]
    const reader = body.getReader()
    const decoder = new TextDecoder()
    let buf = ''
    try {
      while (this.ownsStream(channel, stream)) {
        const { value, done } = await within(stream.signal, () => reader.read())
        if (done || !this.ownsStream(channel, stream)) break
        buf += decoder.decode(value, { stream:true })
        while (true) {
          const separator = /\r?\n\r?\n/.exec(buf)
          if (!separator || separator.index === undefined) break
          const block = buf.slice(0, separator.index)
          buf = buf.slice(separator.index + separator[0].length)
          const data = block.split(/\r?\n/).filter(s => s.startsWith('data:')).map(s => s.slice(5).trim()).join('\n')
          if (!data) continue
          try {
            const frame = JSON.parse(data) as Record<string, unknown>
            if (!channel.ready && opening.current() && frame.type === 'voice_ready' && frame.ok === true &&
                frame.listen === 3 && frame.v === 2 && frame.sessionId === channel.wire.sid) {
              channel.ready = true
              ready(true)
              this.tryCompleteSetup()
            } else if (channel.ready && frame.t === 'c' && typeof frame.d === 'string') {
              void this.receive(which, frame.d, stream)
            }
          } catch { /* Ignore malformed SSE events. */ }
        }
      }
    } catch { /* A subsequent reconnect uses the same signed channel. */ }
    finally {
      if (channel.abort === stream) channel.ready = false
      stream.abort()
      ready(false, listenRefusal(buf))
      void reader.cancel().catch(() => {})
    }
  }

  private ownsStream(own: Own, stream: AbortController): boolean {
    return !this.stopped && own.abort === stream && !stream.signal.aborted && (this.active || Date.now() < this.deadline)
  }

  private async signed(type: 'voice_channel_ready_v3' | 'voice_end_v1', which: Kind, scope: Budget): Promise<Uint8Array> {
    const target = this.remote[which]
    const base = { type, callId:this.cfg.callId, sessionId:this.cfg.sessionId, from:this.cfg.self, at:Date.now(), seq:++target.controlSeq }
    // B6 r6: a ready announces this side's own voice and video receiving relays (node domains, uppercase).
    const unsigned = type === 'voice_channel_ready_v3'
      ? { ...base, voiceRelay:this.own.voice.relay.domain.toUpperCase(), videoRelay:this.own.video.relay.domain.toUpperCase() }
      : base
    const sig = await within(scope.signal, () => this.sign(controlTextFor(unsigned)))
    if (!scope.current()) throw new Error('voice_operation_cancelled')
    const data = new TextEncoder().encode(JSON.stringify({ ...unsigned, sig }))
    return within(scope.signal, () => this.seal(which, 2, data))
  }

  private async seal(which: Kind, kind: number, data: Uint8Array): Promise<Uint8Array> {
    const target = this.remote[which]
    if (target.seq >= 0xffffffff) throw new Error('v4_seq_exhausted')
    return sealVoiceV4Chunk({ sid:target.sid, key:target.key, wk:target.wk, kind, role:this.cfg.role === 'caller' ? 0 : 1,
      seq:target.seq++, captureMs:Date.now(), frameId:0, data })
  }

  private async sendTo(
    which: Kind, literal: Uint8Array, scope: Budget, only?: NodeInfo, mediaFrameBudget = false,
  ): Promise<Delivery> {
    const snapshot = this.routeSnapshot
    const round = budget(scope.signal, scope.deadline, undefined, snapshot.revoked)
    try { return await this.sendRound(which, literal, round, snapshot, only, mediaFrameBudget) }
    finally { round.release() }
  }

  private async sendRound(
    which: Kind, literal: Uint8Array, scope: Budget, snapshot: RouteSnapshot, only?: NodeInfo,
    mediaFrameBudget = false,
  ): Promise<Delivery> {
    const target = this.remote[which]
    // Without `only`, a send goes to the announced relay and nowhere else. A missing or no longer
    // eligible relay sends nothing and returns 'unavailable'; there is no blind trial over the route snapshot.
    const candidates = only ? [only] : target.relay && this.eligible(snapshot, target.relay) ? [target.relay] : []
    // A-1: media frames (no `only`) use VoiceEntryPool; ready/end probes keep post() → candidates().
    const deliver = only
      ? (inner: string, relay: NodeInfo) => this.post(inner, relay, scope, snapshot)
      : (inner: string, relay: NodeInfo) => this.postMedia(inner, relay, scope, snapshot, mediaFrameBudget)
    let outcome: Delivery = 'unavailable'
    for (const relay of candidates) {
      if (!scope.current()) return 'unavailable'
      let result: Delivery
      try {
        const inner = await within(scope.signal, () => encryptVoiceChunkLiteral(literal, relay.armoredPublicKey))
        result = await deliver(inner, relay)
      } catch { continue }
      if (!scope.current()) return 'unavailable'
      if (result === 'accepted') {
        // The handle is never rewritten inside a call; a send only reads target.relay.
        if (!this.stopped) this.lastTxOkAt = Date.now()
        return result
      }
      // B6 §6: a failed send changes only the entry (inside post); the relay is kept, and no other node is tried.
      if (result === 'refused') return result
      if (result === 'missing') outcome = result
    }
    return outcome
  }

  private async readyProbe(which: Kind, scope: Budget): Promise<boolean> {
    // B6 §5 step 5: a ready goes only to the relay the peer announced; no announcement, no ready.
    const relay = this.remote[which].relay
    if (!relay) return false
    try {
      const literal = await this.signed('voice_channel_ready_v3', which, scope)
      for (let attempt = 0; scope.current(); attempt++) {
        const result = await this.sendTo(which, literal, scope, relay)
        if (result === 'accepted') return true
        // A refused probe ends the setup at once, without waiting for the other channel.
        if (result === 'refused') { this.failSetup('connection_lost'); return false }
        await delay(Math.min(8000, 1000 * 2 ** attempt), scope)
        await this.refresh(scope)
      }
    } catch { /* Signing and transport are both bounded by this operation. */ }
    return false
  }

  private async receive(which:Kind,b64:string,stream:AbortController):Promise<void> {
    const own=this.own[which]
    if (!this.ownsStream(own, stream)) return
    try {
      const blob=base64ToBytes(b64)
      const opened=await openVoiceV4Blob(blob,base64ToBytes(own.wire.key),own.wire.sid)
      if (opened.role!==(this.cfg.role==='caller'?1:0) || (which==='voice'&&opened.kind===1) ||
        (which==='video'&&opened.kind!==1&&opened.kind!==2)) return
      let control:unknown=null
      let verifiedControlSeq:number|null=null
      if (opened.kind===2) {
        try {control=JSON.parse(new TextDecoder().decode(opened.data))} catch {return}
        if (control && typeof control==='object' && ['voice_channel_ready_v3','voice_end_v1'].includes(String((control as {type?:unknown}).type))) {
          if (!validControl(control,this.cfg,own.lastControl)) return
          verifiedControlSeq=(control as {seq:number}).seq
        } else if (!pageControl(control,this.cfg.callId)) return
      }
      if (!this.ownsStream(own, stream) || (!this.active && verifiedControlSeq === null)) return
      if ((control as {type?:string}|null)?.type==='voice_channel_ready_v3') {
        if (!own.window.canAccept(opened.seq)) {
          this.mediaStats.rxReplayDrop += 1
          return
        }
        const startScope = this.setupScope
        const decision = await this.announce(which, stream, opened.seq, control as ReadyAnnounce)
        if (decision.kind === 'ignore') return
        if (!this.ownsStream(own, stream) || this.stopped || this.remotePending ||
            verifiedControlSeq === null || verifiedControlSeq <= own.lastControl ||
            (startScope && this.setupScope !== startScope) ||
            (decision.kind === 'adopt' && decision.seq <= this.announcedSeq) ||
            (decision.kind === 'same' && decision.seq < this.announcedSeq)) return
        if (startScope && !startScope.current()) {
          if (startScope.signal.aborted && own.window.canAccept(opened.seq)) {
            this.beginSetup()
          }
          return
        }
        if (!own.window.accept(opened.seq)) {
          // M-1: replay / out-of-window after decrypt succeeded.
          this.mediaStats.rxReplayDrop += 1
          return
        }
        own.lastControl = verifiedControlSeq
        this.lastRxAt = Date.now()
        if (decision.kind === 'adopt') {
          this.announcedSeq = decision.seq
          if (!this.remote.voice.relay) this.remote.voice.relay = decision.voice
          if (!this.remote.video.relay) this.remote.video.relay = decision.video
        }
        this.readySeen.add(which)
        // B6 §5 step 4: the callee's own ready goes out only after the peer's first verified ready.
        this.beginSetup()
        this.tryCompleteSetup()
        return
      }
      if (!own.window.accept(opened.seq)) {
        // M-1: replay / out-of-window after decrypt succeeded.
        this.mediaStats.rxReplayDrop += 1
        return
      }
      if (verifiedControlSeq!==null) own.lastControl=verifiedControlSeq
      this.lastRxAt=Date.now()
      if ((control as {type?:string}|null)?.type==='voice_end_v1') {
        this.terminate('authenticated_peer_end')
        return
      }
      const payload=await aesEncryptV1(this.uiKey,opened.data)
      if (!this.ownsStream(own, stream)) return
      this.emit({type:'voice_frame_v1',callId:this.cfg.callId,sessionId:this.remote.voice.sid,seq:opened.seq,
        timestamp:opened.captureMs,payload,
        ...(opened.kind===1?{mediaKind:'video'}:{})} as VoiceFrame)
    } catch {
      // M-1: authentication or malformed frame.
      this.mediaStats.rxDecryptFail += 1
    }
  }
  async send(frame:Record<string,unknown>):Promise<boolean> {
    if (this.stopped || !this.active || frame.callId!==this.cfg.callId || typeof frame.payload!=='string') return false
    const sendStartedAt = Date.now()
    const scope = budget(this.lifetime.signal, Date.now() + transportTimeout)
    let mediaScope: Budget | null = null
    const payload = frame.payload
    try {
      const data = await within(scope.signal, () => aesDecryptV1(this.uiKey, payload))
      const which:Kind=frame.mediaKind==='video'?'video':'voice'
      let kind=which==='video'?1:0
      if (which==='voice' && data[0]===123) {
        try {if (pageControl(JSON.parse(new TextDecoder().decode(data)),this.cfg.callId)) kind=2} catch { /* binary audio */ }
      }
      const sendScope = kind === 2 ? scope : (mediaScope = budget(scope.signal, sendStartedAt + mediaFrameTimeout))
      const literal = await within(sendScope.signal, () => this.seal(which, kind, data))
      return await this.sendTo(which, literal, sendScope, undefined, kind !== 2) === 'accepted'
    } catch { return false }
    finally {
      mediaScope?.abort()
      mediaScope?.release()
      scope.abort()
      scope.release()
    }
  }
  private findRelay(label: string): NodeInfo | null {
    const key = label.toLowerCase()
    if (this.excludedDomains.has(key)) return null
    return this.routeSnapshot.entries.find(node => node.domain.toLowerCase() === key) ?? null
  }

  /**
   * A verified ready names the sender's receiving relays by keyID. They must be the relays that sender announced
   * as public keys (offer cv/cV or accept ev/eV), already held as handles; any other value is an invalid announcement. Invalid
   * during setup fails the setup deadline (the same return-false path as a timeout); invalid after active is ignored and the
   * current relays are kept. Returns 'ignore' when the announcement must not count as a ready.
   */
  private async announce(
    which: Kind,
    stream: AbortController,
    headerSeq: number,
    ready: ReadyAnnounce,
  ): Promise<ReadyDecision> {
    const own = this.own[which]
    // A pre-listen has no remote to announce into; such an announcement does not count as a ready.
    if (this.remotePending) return { kind: 'ignore' }
    if (ready.seq < this.announcedSeq) return { kind: 'ignore' }
    const invalid = (): ReadyDecision => {
      if (!this.active) { this.setupScope?.abort(); this.setupScope?.release() }
      return { kind: 'ignore' }
    }
    const sameLabel = (a: string, b: string) => !!a && a.toLowerCase() === b.toLowerCase()
    if (!sameLabel(this.remoteLabel.voice, ready.voiceRelay) || !sameLabel(this.remoteLabel.video, ready.videoRelay)) return invalid()
    if (ready.seq === this.announcedSeq) return { kind: 'same', seq: ready.seq }
    let voice = this.remote.voice.relay ?? this.findRelay(this.remoteLabel.voice)
    let video = this.remote.video.relay ?? this.findRelay(this.remoteLabel.video)
    if (!voice || !video) {
      const expectedScope = this.setupScope
      if (expectedScope?.current()) {
        await this.refresh(expectedScope)
        if (!this.ownsStream(own, stream) || this.stopped || this.setupScope !== expectedScope || !expectedScope.current() ||
            this.remotePending || ready.seq <= own.lastControl ||
            ready.at < Date.now() - 60_000 || ready.at > Date.now() + 5_000 ||
            !own.window.canAccept(headerSeq) ||
            !sameLabel(this.remoteLabel.voice, ready.voiceRelay) || !sameLabel(this.remoteLabel.video, ready.videoRelay) ||
            ready.seq < this.announcedSeq) return { kind: 'ignore' }
        if (ready.seq === this.announcedSeq) return { kind: 'same', seq: ready.seq }
        voice = this.remote.voice.relay ?? this.findRelay(this.remoteLabel.voice)
        video = this.remote.video.relay ?? this.findRelay(this.remoteLabel.video)
      }
    }
    if (!voice || !video) return invalid()
    return { kind: 'adopt', seq: ready.seq, voice, video }
  }

  private terminate(cause: VoiceV4Terminal['cause']): void {
    if (this.stopped) return
    void this.stop(false)
    this.emitTerminal?.({ eoa: this.cfg.self, callId: this.cfg.callId, sessionId: this.cfg.sessionId,
      generation: this.own.voice.wire.sid, cause })
  }

  async stop(notify:boolean):Promise<void> {
    if (this.stopped) return
    this.stopped=true
    this.lifetime.abort()
    if (this.setupTimer) { clearTimeout(this.setupTimer); this.setupTimer = null }
    this.setupScope?.abort()
    this.setupScope?.release()
    this.setupScope = null
    if (this.watchdog) clearInterval(this.watchdog)
    for (const which of channels) this.own[which].abort.abort()
    try {
      if (notify && this.active) {
        // One signed end per channel, within one delivery budget across all relay attempts.
        const delivery = budget(new AbortController().signal, Date.now() + 8_000)
        try {
          await Promise.allSettled(channels.map(async which =>
            this.sendTo(which, await this.signed('voice_end_v1', which, delivery), delivery)))
        } finally {
          delivery.abort()
          delivery.release()
        }
      }
    } finally {
      for (const which of channels) forgetVoiceV4NonceSequence(this.remote[which].sid)
    }
  }
}
