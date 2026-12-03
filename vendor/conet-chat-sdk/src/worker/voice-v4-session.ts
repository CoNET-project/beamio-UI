import { ethers } from 'ethers'
import type { NodeInfo, VoiceFrame } from '../types.js'
import type { VoiceCallV4Config, VoiceV4RuntimeChannel, VoiceV4Terminal } from '../voice-v4-runtime.js'
import { aesDecryptV1, aesEncryptV1, base64ToBytes } from '../voice-channel-v2.js'
import { openVoiceV4Blob, sealVoiceV4Chunk, VoiceV4ReceiveWindow, forgetVoiceV4NonceSequence } from '../voice-v4-media.js'
import { buildPostBody, encryptOpaqueVoiceCommand, encryptVoiceChunkLiteral, wrapArmorToEntryRoute } from '../envelope.js'
import { conetNodeUrl, pickVoiceV4Nodes, postWithTimeout } from '../nodes.js'

type Kind = 'voice' | 'video'
type Own = { wire: VoiceV4RuntimeChannel; relay: NodeInfo; abort: AbortController; ready: boolean; window: VoiceV4ReceiveWindow; lastControl: number }
type Remote = { sid: string; key: Uint8Array; wk: Uint8Array; relay: NodeInfo | null; seq: number; controlSeq: number }
const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
const controlText = (v: { type: string; callId: string; sessionId: string; from: string; at: number; seq: number }) =>
  ['CoNET voice_frame_v2', `type:${v.type}`, `callId:${v.callId}`, `sessionId:${v.sessionId}`, `from:${v.from}`, `at:${v.at}`, `seq:${v.seq}`].join('\n')
const validControl = (v: unknown, cfg: VoiceCallV4Config, last: number): v is {type:'voice_channel_ready_v3'|'voice_end_v1';callId:string;sessionId:string;from:string;at:number;seq:number;sig:string} => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false
  const f = v as Record<string, unknown>
  if (Object.keys(f).sort().join(',') !== 'at,callId,from,seq,sessionId,sig,type' ||
    (f.type !== 'voice_channel_ready_v3' && f.type !== 'voice_end_v1') || f.callId !== cfg.callId ||
    f.sessionId !== cfg.sessionId || f.from !== cfg.peer.toLowerCase() || !Number.isSafeInteger(f.seq) ||
    (f.seq as number) <= last || !Number.isSafeInteger(f.at) || (f.at as number) < Date.now()-60_000 ||
    (f.at as number) > Date.now()+5_000 || typeof f.sig !== 'string') return false
  try { return ethers.verifyMessage(controlText(f as never), f.sig).toLowerCase() === cfg.peer.toLowerCase() } catch { return false }
}
const pageControl = (v:unknown, callId:string):boolean => {
  if (!v || typeof v!=='object' || Array.isArray(v)) return false
  const c=v as Record<string,unknown>
  return c.callId===callId && Number.isSafeInteger(c.timestamp) &&
    ['voice_media_caps_v1','voice_video_enable_v1','voice_video_disable_v1'].includes(String(c.type))
}

/** Runs one V4 call inside the existing chat Worker. There is no network fallback to mailboxes. */
export class VoiceV4Session {
  private readonly uiKey: Uint8Array
  private readonly own: Record<Kind, Own>
  private readonly remote: Record<Kind, Remote>
  private readonly entries: NodeInfo[]
  private stopped = false
  private active = false
  private readonly deadline: number
  private readySeen = new Set<Kind>()
  private lastRxAt = Date.now()
  private lastTxOkAt = Date.now()
  private watchdog: ReturnType<typeof setInterval> | null = null

  constructor(
    readonly cfg: VoiceCallV4Config,
    nodes: NodeInfo[],
    ownAddress: string,
    private readonly sign: (text: string) => Promise<string>,
    private readonly emit: (frame: VoiceFrame) => void,
    private readonly emitTerminal?: (event: VoiceV4Terminal) => void,
  ) {
    if (cfg.v !== 4 || cfg.self !== ownAddress.toLowerCase() || cfg.peer === ownAddress.toLowerCase() ||
      !Number.isSafeInteger(cfg.setupDeadline) || cfg.setupDeadline<=Date.now() ||
      !/^[0-9a-f]{32}$/.test(cfg.sessionId) ||
      !/^[0-9a-f]{32}$/.test(cfg.callId) || cfg.uiKey.length > 80) throw new Error('bad_v4_config')
    this.uiKey = base64ToBytes(cfg.uiKey)
    this.deadline = cfg.setupDeadline
    if (this.uiKey.length !== 32) throw new Error('bad_v4_ui_key')
    const relays = pickVoiceV4Nodes(nodes, ...cfg.avoidRoutes)
    if (relays.length < 2) throw new Error('no_v4_relay_or_entry')
    const pick = (c: VoiceV4RuntimeChannel): Own => {
      const relay = relays.find(n => c.listens[n.domain] && c.listens[n.domain].sessionId === c.sid)
      if (!relay) throw new Error('no_signed_v4_relay')
      return { wire:c, relay, abort:new AbortController(), ready:false, window:new VoiceV4ReceiveWindow(), lastControl:0 }
    }
    this.own = { voice:pick(cfg.own.voice), video:pick(cfg.own.video) }
    const remote = (c: VoiceCallV4Config['remote']['voice']): Remote => {
      const key=base64ToBytes(c.key), wk=base64ToBytes(c.wk)
      if (key.length !== 32 || wk.length !== 32 || !/^[0-9a-f]{32}$/.test(c.sid)) throw new Error('bad_v4_remote')
      return { sid:c.sid,key,wk,relay:null,seq:0,controlSeq:0 }
    }
    this.remote = { voice:remote(cfg.remote.voice),video:remote(cfg.remote.video) }
    this.entries = relays
  }

  async start(): Promise<boolean> {
    this.watchdog = setInterval(() => {
      if (this.stopped || !this.active) return
      const now=Date.now()
      if (now-this.lastRxAt>=25_000 && now-this.lastTxOkAt>=25_000) this.terminate('connection_lost')
    }, 1000)
    const opened = Promise.all([this.open('voice'),this.open('video')])
    // Each side probes without waiting for the other side's ready or relay choice.
    const probing = Promise.all([this.readyProbe('voice'),this.readyProbe('video')])
    const [voice,video] = await opened
    if (!voice || !video || this.stopped) { await this.stop(false); return false }
    await probing
    while (!this.stopped && Date.now() < this.deadline) {
      if (this.readySeen.has('voice') && this.readySeen.has('video')) { this.active=true; return true }
      await wait(50)
    }
    await this.stop(false)
    return false
  }

  /** Same sid/key on reconnect: retain nonce, media/control sequence and replay windows. */
  async reconnect(cfg:VoiceCallV4Config):Promise<boolean> {
    if (this.stopped || cfg.callId!==this.cfg.callId || cfg.sessionId!==this.cfg.sessionId ||
      cfg.self!==this.cfg.self || cfg.peer!==this.cfg.peer || cfg.role!==this.cfg.role || cfg.uiKey!==this.cfg.uiKey ||
      cfg.own.voice.sid!==this.own.voice.wire.sid || cfg.own.video.sid!==this.own.video.wire.sid ||
      cfg.remote.voice.sid!==this.remote.voice.sid || cfg.remote.video.sid!==this.remote.video.sid ||
      cfg.own.voice.key!==this.own.voice.wire.key || cfg.own.video.key!==this.own.video.wire.key ||
      cfg.own.voice.wk!==this.own.voice.wire.wk || cfg.own.video.wk!==this.own.video.wire.wk ||
      cfg.remote.voice.key!==this.cfg.remote.voice.key || cfg.remote.video.key!==this.cfg.remote.video.key ||
      cfg.remote.voice.wk!==this.cfg.remote.voice.wk || cfg.remote.video.wk!==this.cfg.remote.video.wk) return false
    for (const which of ['voice','video'] as const) {
      this.own[which].wire.listens=cfg.own[which].listens
      this.own[which].abort.abort()
      this.own[which].ready=false
    }
    const [voice,video]=await Promise.all([this.open('voice'),this.open('video')])
    if (!voice || !video) return false
    await Promise.all([this.readyProbe('voice'),this.readyProbe('video')])
    return true
  }

  private candidates(exclude: string): NodeInfo[] {
    return this.entries.filter(n => n.domain !== exclude).sort(() => Math.random()-.5)
  }
  private async post(inner: string, relay: NodeInfo, endSignal?: AbortSignal): Promise<{ok:boolean;error?:string}> {
    for (const entry of this.candidates(relay.domain)) {
      if (endSignal ? endSignal.aborted : this.stopped) break
      const url = conetNodeUrl(entry.domain)
      if (!url) continue
      try {
        const armor=await wrapArmorToEntryRoute(inner,entry.armoredPublicKey)
        if (endSignal ? endSignal.aborted : this.stopped) break
        const request: RequestInit={
          method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(buildPostBody(armor)),referrerPolicy:'no-referrer',redirect:'error'
        }
        const response=endSignal
          ? await fetch(url,{...request,signal:endSignal})
          : await postWithTimeout(url,request,12_000)
        if (!response.ok || response.redirected) continue
        const body=JSON.parse((await response.text()).trim()) as {ok?:unknown;error?:unknown}
        if (body.ok === true) return {ok:true}
        if (body.ok === false && typeof body.error === 'string') return {ok:false,error:body.error}
      } catch { /* A failed or malformed response never counts as accepted. */ }
    }
    return {ok:false,error:'unavailable'}
  }

  private async open(which:Kind):Promise<boolean> {
    const channel=this.own[which]
    for (const relay of this.candidates('').filter(n=>!!channel.wire.listens[n.domain])) {
      if (this.stopped) return false
      channel.relay=relay
      channel.abort.abort()
      channel.abort=new AbortController()
      const command=channel.wire.listens[relay.domain]
      if (Math.abs(Date.now()-command.timestamp*1000)>60_000) continue
      const fetchTimer=setTimeout(()=>channel.abort.abort(),12_000)
      try {
        const inner=await encryptOpaqueVoiceCommand(command,relay.armoredPublicKey)
        const entry=this.candidates(relay.domain)[0]
        const url = conetNodeUrl(entry?.domain)
        if (!entry || !url) continue
        const armor=await wrapArmorToEntryRoute(inner,entry.armoredPublicKey)
        if (this.stopped || channel.abort.signal.aborted) continue
        const response=await fetch(url,{
          method:'POST',headers:{'Content-Type':'application/json',Accept:'text/event-stream'},
          body:JSON.stringify(buildPostBody(armor)),signal:channel.abort.signal,cache:'no-store',
          redirect:'error',referrerPolicy:'no-referrer'
        })
        clearTimeout(fetchTimer)
        if (!response.ok || response.redirected || !response.body) continue
        const reader=response.body.getReader()
        const decoder=new TextDecoder()
        let buf=''
        let settled=false
        let resolveReady:(v:boolean)=>void=()=>{}
        const ready=new Promise<boolean>(resolve=>{resolveReady=resolve})
        const timeout=setTimeout(()=>resolveReady(false),12_000)
        void (async()=>{
          try {
            while (!this.stopped && !channel.abort.signal.aborted) {
              const {value,done}=await reader.read()
              if (done) break
              buf+=decoder.decode(value,{stream:true})
              while (true) {
                const match=/\r?\n\r?\n/.exec(buf)
                if (!match || match.index===undefined) break
                const block=buf.slice(0,match.index);buf=buf.slice(match.index+match[0].length)
                const data=block.split(/\r?\n/).filter(s=>s.startsWith('data:')).map(s=>s.slice(5).trim()).join('\n')
                if (!data) continue
                try {
                  const frame=JSON.parse(data) as Record<string,unknown>
                  if (frame.type==='voice_ready' && frame.ok===true && frame.listen===3 && frame.v===2 && frame.sessionId===channel.wire.sid) {
                    channel.ready=true;settled=true;clearTimeout(timeout);resolveReady(true)
                  } else if (frame.t==='c' && typeof frame.d==='string') void this.receive(which,frame.d)
                } catch { /* malformed SSE event */ }
              }
            }
          } catch { /* reconnect uses the same sid and new signed listen */ }
          finally { clearTimeout(timeout);if (!settled) resolveReady(false);channel.ready=false;await reader.cancel().catch(()=>{}) }
        })()
        if (await ready) return true
        channel.abort.abort()
      } catch { /* next signed relay */ }
      finally { clearTimeout(fetchTimer) }
    }
    return false
  }

  private async signed(type:'voice_channel_ready_v3'|'voice_end_v1', which:Kind):Promise<Uint8Array> {
    const target=this.remote[which]
    const unsigned={type,callId:this.cfg.callId,sessionId:this.cfg.sessionId,from:this.cfg.self,at:Date.now(),seq:++target.controlSeq}
    const frame={...unsigned,sig:await this.sign(controlText(unsigned))}
    return this.seal(which,2,new TextEncoder().encode(JSON.stringify(frame)))
  }

  private async seal(which:Kind,kind:number,data:Uint8Array):Promise<Uint8Array> {
    const target=this.remote[which]
    if (target.seq>=0xffffffff) throw new Error('v4_seq_exhausted')
    return sealVoiceV4Chunk({sid:target.sid,key:target.key,wk:target.wk,kind,role:this.cfg.role==='caller'?0:1,
      seq:target.seq++,captureMs:Date.now(),frameId:0,data})
  }
  private async sendTo(which:Kind,literal:Uint8Array,probe=false,endSignal?:AbortSignal):Promise<boolean> {
    const target=this.remote[which]
    const candidates=target.relay && !probe ? [target.relay] : this.candidates('')
    for (const relay of candidates) {
      if (endSignal ? endSignal.aborted : this.stopped) break
      const inner=await encryptVoiceChunkLiteral(literal,relay.armoredPublicKey)
      const result=await this.post(inner,relay,endSignal)
      if (result.ok) {target.relay=relay;this.lastTxOkAt=Date.now();return true}
      if (result.error!=='target_voice_session_not_found' && result.error!=='unavailable') break
    }
    target.relay=null
    return false
  }
  private async readyProbe(which:Kind):Promise<void> {
    const literal=await this.signed('voice_channel_ready_v3',which)
    let attempt=0
    const until=this.active ? Date.now()+8_000 : this.deadline
    while (!this.stopped && Date.now()<until) {
      if (await this.sendTo(which,literal,true)) return
      await wait(Math.min(8000,1000*2**Math.min(attempt++,3)))
    }
  }
  private async receive(which:Kind,b64:string):Promise<void> {
    const own=this.own[which]
    if (this.stopped) return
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
      if (this.stopped || !own.window.accept(opened.seq)) return
      if (verifiedControlSeq!==null) own.lastControl=verifiedControlSeq
      this.lastRxAt=Date.now()
      if ((control as {type?:string}|null)?.type==='voice_channel_ready_v3') {this.readySeen.add(which);return}
      if ((control as {type?:string}|null)?.type==='voice_end_v1') {
        this.terminate('authenticated_peer_end')
        return
      }
      const payload=await aesEncryptV1(this.uiKey,opened.data)
      if (this.stopped) return
      this.emit({type:'voice_frame_v1',callId:this.cfg.callId,sessionId:this.remote.voice.sid,seq:opened.seq,
        timestamp:opened.captureMs,payload,
        ...(opened.kind===1?{mediaKind:'video'}:{})} as VoiceFrame)
    } catch { /* authentication or malformed frame: silent drop */ }
  }
  async send(frame:Record<string,unknown>):Promise<boolean> {
    if (this.stopped || !this.active || frame.callId!==this.cfg.callId || typeof frame.payload!=='string') return false
    try {
      const data=await aesDecryptV1(this.uiKey,frame.payload)
      const which:Kind=frame.mediaKind==='video'?'video':'voice'
      let kind=which==='video'?1:0
      if (which==='voice' && data[0]===123) {
        try {if (pageControl(JSON.parse(new TextDecoder().decode(data)),this.cfg.callId)) kind=2} catch { /* binary audio */ }
      }
      return this.sendTo(which,await this.seal(which,kind,data))
    } catch {return false}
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
    if (this.watchdog) clearInterval(this.watchdog)
    const channels=['voice','video'] as const
    for (const which of channels) this.own[which].abort.abort()
    try {
      if (notify && this.active) {
        // One signed end per channel, within one delivery budget across all relay attempts.
        const delivery=new AbortController()
        const timer=setTimeout(() => delivery.abort(),8_000)
        try {
          await Promise.allSettled(channels.map(async which =>
            this.sendTo(which,await this.signed('voice_end_v1',which),false,delivery.signal)))
        } finally {
          clearTimeout(timer)
        }
      }
    } finally {
      for (const which of channels) forgetVoiceV4NonceSequence(this.remote[which].sid)
    }
  }
}
