/** Memory-only r4 native call bindings. A new WebView starts with no ready signal or call ledger. */
import { sha256, toUtf8Bytes } from 'ethers'
import { offerV4SchemaOk, type V4Offer, type V4Accept } from './voiceV4Schema'
import { parseIncomingUnlockRequest, type IncomingUnlockRequest } from './incomingUnlockRequest'
import { shouldSendShown } from './incomingUnlockRequest'
import { rememberVoiceV4Recipients } from './voiceV4RecipientKeys'
import { publishNativePwaLog } from '../utils/cashTreesNativePwaLog'

const EOA = /^0x[0-9a-f]{40}$/
const GENERATION = /^[0-9a-f]{32}$/
type Identity = { callId:string; sessionId:string; eoa:string; generation:string }
type PendingUnlock = {
  request: IncomingUnlockRequest
  deadline: number
  inFlight?: { reqId: number; type: 'nativeIdentityCheck' }
  unlocked?: boolean
  resumeSent?: boolean
}
type Call = Identity & { offer:V4Offer; verified:boolean; active:boolean; terminal:boolean; hangupSent:boolean; accept?:V4Accept; sent:boolean; sending:boolean; received:boolean; receiving:boolean; closed:boolean; failedSends:number }
type AcceptAck = {ok:boolean;generation?:string;result?:{phase?:string};error?:string}
const object = (raw:unknown):Record<string,unknown>|null => raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string,unknown> : null
const identity = (raw:unknown):Identity|null => {
  const r=object(raw)
  if(!r || typeof r.callId!=='string' || !/^[0-9a-f]{32}$/.test(r.callId) ||
    typeof r.sessionId!=='string' || !/^[0-9a-f]{32}$/.test(r.sessionId) ||
    typeof r.eoa!=='string' || !EOA.test(r.eoa) ||
    typeof r.generation!=='string' || !GENERATION.test(r.generation)) return null
  return {callId:r.callId,sessionId:r.sessionId,eoa:r.eoa,generation:r.generation}
}
const same = (a:Identity,b:Identity):boolean => a.callId===b.callId&&a.sessionId===b.sessionId&&a.eoa===b.eoa&&a.generation===b.generation
/**
 * Handles of every call that reached active on this device (J1017 / J1025 一). Never cleared when the call ends, like the chat
 * page's nativeV4ActiveAppliedRef, which this mirrors for the App: a cancel of a call that was ever active is refused, and the
 * page's end decision reads the same fact after the call has ended. Keyed by callId and sessionId only.
 */
const activatedHandles = new Set<string>()
const handleKey = (callId: unknown, sessionId: unknown): string => `${String(callId ?? '').trim().toLowerCase()}|${String(sessionId ?? '').trim().toLowerCase()}`

export class NativeVoiceV4Bridge {
  private readyAccount = ''
  private uiReadyAccount=''
  private call:Call|null = null
  private outgoing:{offer:V4Offer;eoa:string}|null=null
  private retiredGenerations=new Set<string>()
  private pendingUnlock:PendingUnlock|null=null
  private resumedGeneration=''
  private shownGeneration=''
  private lastRefusal=''

  /** One fixed reason name per refusal; repeats of the same reason in a row are not logged again. Never carries an identity. */
  private refuse(reason:string):false {
    if(this.lastRefusal!==reason){
      this.lastRefusal=reason
      publishNativePwaLog('warn',`[voice] v4 answer refused: ${reason}`)
    }
    return false
  }
  noteAnswerRefusal(reason:string):void { this.refuse(reason) }
  /** Ends this call's answer on the page side: no further accept, resume or unlock for this generation. Sends nothing. */
  closeAnswer(id:Identity,reason:string):boolean {
    const c=this.call
    if(!c||c.terminal||!same(c,id)) return false
    c.closed=true
    this.retiredGenerations.add(c.generation)
    this.pendingUnlock=null
    this.refuse(`closed_${reason}`)
    return true
  }
  noteReady(raw:unknown,currentEoa:string):boolean {
    const r=object(raw)
    if(r?.ready===false && r.eoa===currentEoa && r.eoa===this.readyAccount) { this.clearReady(); return false }
    if(!r || r.ready!==true || r.eoa!==currentEoa || typeof r.eoa!=='string' || !EOA.test(r.eoa)) return false
    if(this.readyAccount && this.readyAccount!==r.eoa) this.clearReady()
    this.readyAccount=r.eoa
    return true
  }
  readyFor(eoa:string):boolean { return EOA.test(eoa)&&this.readyAccount===eoa }
  clearReady():void { this.readyAccount=''; this.uiReadyAccount=''; this.call=null; this.outgoing=null; this.pendingUnlock=null; this.resumedGeneration=''; this.shownGeneration=''; this.retiredGenerations.clear() }
  noteUiReady(eoa:string):void { if(EOA.test(eoa))this.uiReadyAccount=eoa }
  uiReadyFor(eoa:string):boolean { return this.uiReadyAccount===eoa && this.readyFor(eoa) }
  noteUiLocked():void {
    this.uiReadyAccount=''
    if(this.pendingUnlock){
      this.pendingUnlock.unlocked=false
      this.pendingUnlock.inFlight=undefined
    }
  }

  retainOutgoing(offer:V4Offer,eoa:string):boolean {
    if(!this.readyFor(eoa)||!offerV4SchemaOk(offer)||offer.from!==eoa)return false
    this.outgoing={offer,eoa}
    return true
  }
  forgetOutgoing(callId:string):void { if(this.outgoing?.offer.callId===callId)this.outgoing=null }
  cancelCaller(callId:string):void {
    this.forgetOutgoing(callId)
    if(this.call?.callId===callId && this.call.eoa===this.call.offer.from){
      this.retiredGenerations.add(this.call.generation)
      this.call=null
    }
  }
  bindCaller(raw:unknown,currentEoa:string):boolean {
    const id=identity(raw),r=object(raw),held=this.outgoing
    if(!id||!r||!held||!this.readyFor(currentEoa)||id.eoa!==currentEoa||held.eoa!==currentEoa||
      held.offer.callId!==id.callId||held.offer.sessionId!==id.sessionId||r.offerSig!==held.offer.sig)return false
    if(!this.bind(held.offer,currentEoa,id.generation))return false
    this.outgoing=null
    return true
  }

  noteUnlock(raw:unknown,now=Date.now()):boolean {
    const r=object(raw)
    const request=r && typeof r.eoa==='string' ? parseIncomingUnlockRequest(raw,r.eoa) : null
    if(!request || this.retiredGenerations.has(request.generation) ||
      (this.readyAccount && this.readyAccount!==request.eoa)) return false
    const previous=this.pendingUnlock
    const nextDeadline=now+request.remainingMs
    if(previous && same(previous.request,request)){
      previous.request=request
      previous.deadline=Math.min(previous.deadline,nextDeadline)
      return true
    }
    if(previous){
      if(previous.request.generation===request.generation)return false
      this.retiredGenerations.add(previous.request.generation)
    }
    this.pendingUnlock={request,deadline:nextDeadline}
    this.resumedGeneration=''
    this.shownGeneration=''
    return true
  }
  pendingUnlockRequest(now=Date.now()):IncomingUnlockRequest|null {
    return this.pendingUnlock && now<this.pendingUnlock.deadline ? {...this.pendingUnlock.request} : null
  }
  takeShown(eoa:string,inputOperable:boolean,now=Date.now()):Identity|null {
    const pending=this.pendingUnlock,c=this.call
    if(!pending||!c||now>=pending.deadline||!this.readyFor(eoa)||
      !shouldSendShown(pending.request,this.shownGeneration===pending.request.generation,inputOperable,same(c,pending.request)))return null
    this.shownGeneration=pending.request.generation
    return {callId:c.callId,sessionId:c.sessionId,eoa:c.eoa,generation:c.generation}
  }
  bindPendingUnlock(offer:V4Offer,currentEoa:string,now=Date.now()):boolean {
    const pending=this.pendingUnlock
    if(!pending) return this.refuse('unlock_absent')
    if(now>=pending.deadline) return this.refuse('unlock_deadline')
    if(pending.request.eoa!==currentEoa||offer.to!==currentEoa) return this.refuse('unlock_account')
    if(offer.callId!==pending.request.callId||offer.sessionId!==pending.request.sessionId) return this.refuse('unlock_call')
    return this.bind(offer,currentEoa,pending.request.generation) || this.refuse('bind_refused')
  }
  answerUnlockContext(eoa:string,now=Date.now()):Identity|null {
    const pending=this.pendingUnlock,c=this.call
    if(!pending||!c||c.terminal||c.closed||now>=pending.deadline||!this.readyFor(eoa)||
      c.eoa!==eoa||c.offer.to!==eoa||!same(c,pending.request))return null
    return identity(pending.request)
  }
  answerUnlockConfirmed(eoa:string):boolean {
    return !!this.answerUnlockContext(eoa) && this.pendingUnlock?.unlocked===true
  }
  async requestAnswerUnlock(id:Identity,command:Record<string,unknown>,
    send:(command:Record<string,unknown>)=>Promise<unknown>):Promise<'unlocked'|'mismatch'|'locked'|'refused'> {
    const pending=this.pendingUnlock,current=this.answerUnlockContext(id.eoa)
    const {reqId,type}=command
    if(!pending||!current||!same(current,id)||pending.inFlight||command.eoa!==id.eoa||
      typeof reqId!=='number'||!Number.isSafeInteger(reqId)||reqId<=0||
      type!=='nativeIdentityCheck')return 'refused'
    const inFlight: NonNullable<PendingUnlock['inFlight']> = {reqId,type:'nativeIdentityCheck'}
    pending.inFlight=inFlight
    const call=this.call
    try {
      const ack=object(await send({...command,...current}))
      if(this.pendingUnlock!==pending||this.call!==call||pending.inFlight!==inFlight||
        !this.answerUnlockContext(id.eoa)||ack?.type!=='ack'||ack.reqId!==reqId)return 'refused'
      if(ack.ok===false&&ack.error==='locked'&&
        (ack.generation===undefined||ack.generation===id.generation))return 'locked'
      if(ack.generation!==id.generation||ack.ok!==true)return 'refused'
      const result=object(ack.result)
      if(!result||result.ok===false)return 'refused'
      if(result.match===false)return 'mismatch'
      if(result.eoa!==id.eoa||result.match!==true)return 'refused'
      pending.unlocked=true
      return 'unlocked'
    } catch {
      return 'refused'
    } finally {
      if(pending.inFlight===inFlight)pending.inFlight=undefined
    }
  }
  async resumeAnswer(eoa:string,command:(id:Identity)=>Promise<AcceptAck>,now=Date.now()):Promise<boolean> {
    const pending=this.pendingUnlock,c=this.call,id=this.answerUnlockContext(eoa,now)
    if(!pending||!c||!id||!pending.unlocked||!this.uiReadyFor(eoa))return false
    if(this.resumedGeneration===c.generation)return true
    if(pending.resumeSent)return false
    pending.resumeSent=true
    // A failed resume (not a timeout) frees the send for a later event of the same session. Only that session is reset: when the call
    // or the pending unlock has changed, the flag belongs to an object no longer held, and a timeout keeps its flag (the answer is closed).
    const freeResume=():void=>{ if(this.pendingUnlock===pending&&this.call===c&&this.resumedGeneration!==c.generation) pending.resumeSent=false }
    try {
      const ack=await command(id)
      if(ack.error==='timeout'&&this.call===c&&!c.terminal) { this.closeAnswer(id,'resume_timeout'); return false }
      if(this.call!==c||this.pendingUnlock!==pending||!pending.unlocked||!this.uiReadyFor(eoa)||
        !this.answerUnlockContext(eoa)||
        ack.ok!==true||ack.generation!==c.generation||ack.result?.phase!=='answer_authorized') {
        if(ack.error!=='timeout') freeResume()
        return false
      }
      this.resumedGeneration=c.generation
      return true
    } catch{
      freeResume()
      return this.refuse('resume_error')
    }
  }

  bind(offer:V4Offer,eoa:string,generation:string):boolean {
    if(!offerV4SchemaOk(offer)||!EOA.test(eoa)||!GENERATION.test(generation)||this.retiredGenerations.has(generation)||
      (eoa!==offer.from&&eoa!==offer.to)) return false
    const next={callId:offer.callId,sessionId:offer.sessionId,eoa,generation}
    if(this.call && same(this.call,next) && this.call.offer.sig===offer.sig) return true
    if(this.call) this.retiredGenerations.add(this.call.generation)
    this.call={...next,offer,verified:false,active:false,terminal:false,hangupSent:false,sent:false,sending:false,received:false,receiving:false,closed:false,failedSends:0}
    return true
  }
  currentOffer(callId:string,sessionId:string,eoa:string,generation:string):V4Offer|null {
    const c=this.call
    return c && !c.terminal && same(c,{callId,sessionId,eoa,generation}) ? c.offer : null
  }
  callerBinding():{offer:V4Offer;callId:string;sessionId:string;eoa:string;generation:string}|null {
    const c=this.call
    return c && !c.terminal && this.readyFor(c.eoa) && c.eoa===c.offer.from
      ? {offer:c.offer,callId:c.callId,sessionId:c.sessionId,eoa:c.eoa,generation:c.generation} : null
  }
  noteVerifiedAccept(callId:string,sessionId:string,eoa:string,generation:string):boolean {
    const c=this.call
    if(!c||c.terminal||!same(c,{callId,sessionId,eoa,generation})) return false
    c.verified=true
    return true
  }
  async acceptReady(raw:unknown,send:(accept:V4Accept,offer:V4Offer)=>Promise<boolean>,now=Date.now()):Promise<boolean> {
    const id=identity(raw), r=object(raw), c=this.call
    if(!id||!r||!c) return this.refuse('no_call')
    if(c.terminal) return this.refuse('terminal')
    if(c.closed) return this.refuse('closed')
    if(!this.readyFor(c.eoa)||!same(c,id)||c.eoa!==c.offer.to) return this.refuse('identity')
    if(this.resumedGeneration!==c.generation) return this.refuse('resume_not_done')
    if(r.offerSigSha256!==sha256(toUtf8Bytes(c.offer.sig)).slice(2)) return this.failAnswer(c,'offer_sig_hash')
    const accept=r.accept as V4Accept
    if(c.accept && c.accept.sig!==accept?.sig) return this.refuse('accept_mismatch')
    const { verifyAcceptV4 } = await import('./voiceV4Verification')
    if(!await verifyAcceptV4(accept,c.offer,now)) return this.failAnswer(c,'accept_verify')
    if(this.call!==c || c.terminal || c.closed) return this.refuse('stale_after_verify')
    if(!await rememberVoiceV4Recipients(c.eoa,[accept.ev,accept.eV],accept.expiresAt,now)) {
      c.failedSends+=1
      if(c.failedSends>=4) return this.failAnswer(c,'recipients')
      return this.refuse('recipients')
    }
    if(this.call!==c || c.terminal || c.closed) return this.refuse('stale_after_verify')
    c.accept=accept
    c.verified=true
    if(c.sent) return true
    if(c.sending) return this.refuse('in_flight')
    c.sending=true
    let sent=false
    try {
      sent=await send(accept,c.offer)
    } catch { sent=false }
    finally { c.sending=false }
    if(this.call!==c||c.terminal) return this.refuse('terminal')
    if(sent){ c.sent=true; return true }
    c.failedSends+=1
    if(c.failedSends>=4) return this.failAnswer(c,'send_failed')
    return this.refuse('send_round_failed')
  }
  private failAnswer(c:Call,reason:string):false {
    this.closeAnswer({callId:c.callId,sessionId:c.sessionId,eoa:c.eoa,generation:c.generation},reason)
    return false
  }
  async acceptReceived(accept:V4Accept,command:(args:Identity & {offer:V4Offer;accept:V4Accept})=>Promise<AcceptAck>,now=Date.now()):Promise<boolean> {
    const c=this.call
    const { verifyAcceptV4 } = await import('./voiceV4Verification')
    if(!c||c.terminal||!this.readyFor(c.eoa)||c.eoa!==c.offer.from||!await verifyAcceptV4(accept,c.offer,now)) return false
    if(c.accept && c.accept.sig!==accept.sig) return false
    if(c.received) return true
    if(c.receiving)return false
    c.receiving=true
    try {
      const ack=await command({callId:c.callId,sessionId:c.sessionId,eoa:c.eoa,generation:c.generation,offer:c.offer,accept})
      if(this.call!==c||c.terminal||ack.ok!==true||ack.generation!==c.generation||ack.result?.phase!=='verified_accept') return false
      c.verified=true
      c.accept=accept
      c.received=true
      return true
    } catch { return false }
    finally { c.receiving=false }
  }
  notePhase(raw:unknown):boolean {
    const id=identity(raw),r=object(raw),c=this.call
    if(!id||!r||!c||c.terminal||c.closed||!this.readyFor(c.eoa)||!same(c,id)||!c.verified||
      (c.eoa===c.offer.to&&!c.sent)||r.phase!=='active') return false
    c.active=true
    activatedHandles.add(handleKey(c.callId,c.sessionId))
    return true
  }
  isActive(callId:string,sessionId:string,eoa:string,generation:string):boolean {
    const c=this.call
    return !!c&&!c.terminal&&c.active&&same(c,{callId,sessionId,eoa,generation})
  }
  /**
   * Read-only. True when the four identifiers name the bound call, this account is its answering side (the offer's to),
   * the call has not ended, and the accept has been sent by this bridge (c.sent, set only after a successful send).
   * Deliberately not active: a call that never became active still counts once the accept went out.
   */
  incomingAnswerStarted(callId:string,sessionId:string,eoa:string,generation:string):boolean {
    const c=this.call
    return !!c&&!c.terminal&&c.sent&&c.eoa===c.offer.to&&c.eoa!==c.offer.from&&same(c,{callId,sessionId,eoa,generation})
  }
  activeIdentity():Identity|null {
    const c=this.call
    return c && c.active && !c.terminal ? {callId:c.callId,sessionId:c.sessionId,eoa:c.eoa,generation:c.generation} : null
  }
  takeHangup(expected?:Pick<Identity,'callId'|'sessionId'|'eoa'>):Identity|null {
    const c=this.call
    if(!c||!c.active||c.terminal||c.hangupSent) return null
    if(expected && (c.callId!==expected.callId||c.sessionId!==expected.sessionId||c.eoa!==expected.eoa)) return null
    c.hangupSent=true
    return {callId:c.callId,sessionId:c.sessionId,eoa:c.eoa,generation:c.generation}
  }
  restoreHangup(id:Identity):void {
    if(this.call && same(this.call,id) && !this.call.terminal) this.call.hangupSent=false
  }
  noteTerminal(raw:unknown):'authenticated_peer_end'|'local_hangup'|'connection_lost'|null {
    const id=identity(raw),r=object(raw),c=this.call
    if(!id||!r||!c||c.terminal||!same(c,id)||
      !['authenticated_peer_end','local_hangup','connection_lost'].includes(String(r.cause))) return null
    c.terminal=true
    this.retiredGenerations.add(c.generation)
    this.pendingUnlock=null
    return r.cause as 'authenticated_peer_end'|'local_hangup'|'connection_lost'
  }
}

export const nativeVoiceV4Bridge=new NativeVoiceV4Bridge()

/** Whether this device has ever brought the call (callId, sessionId) to active (see activatedHandles). Not reset at call end. */
export function nativeV4WasActivated(callId: string, sessionId: string): boolean {
  return activatedHandles.has(handleKey(callId, sessionId))
}

/** Installed at boot, before a chat page or the account profile has mounted. */
export function installNativeVoiceV4ReadyListener():()=>void {
  const onNative=(event:Event)=>{
    const outer=(event as CustomEvent<Record<string,unknown>>).detail
    const detail=outer?.action==='chatModuleEvent' ? object(outer.event) : outer
    if((detail?.action==='voiceV4NativeReady'||detail?.type==='voiceV4NativeReady') && typeof detail.eoa==='string')
      nativeVoiceV4Bridge.noteReady(detail,detail.eoa)
    if(detail?.action==='incomingCallUnlockRequest'||detail?.type==='incomingCallUnlockRequest') nativeVoiceV4Bridge.noteUnlock(detail)
  }
  window.addEventListener('cashtreesios',onNative)
  window.addEventListener('cashtreesandroid',onNative)
  return ()=>{
    window.removeEventListener('cashtreesios',onNative)
    window.removeEventListener('cashtreesandroid',onNative)
  }
}
