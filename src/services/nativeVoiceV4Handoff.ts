import { rememberVoiceV4Recipients } from './voiceV4RecipientKeys'
/** Session-sensitive signed V4 wire material for the trusted PWA/native bridge. */
import { acceptV4SchemaOk, offerV4SchemaOk, type V4Accept, type V4Offer } from './voiceV4Schema'
import { nativeVoiceV4Bridge, type NativeVoiceV4Bridge } from './nativeVoiceV4Bridge'
import { hasBeamioShell, requestBeamioShell } from '@/utils/beamioShellChannel'

const address = (value: string): string => value.trim().toLowerCase()

/** Only a fresh, account-bound host runtime signal can open the native path. */
export function nativeV4HostRuntimeReady(eoa = ''): boolean { return nativeVoiceV4Bridge.readyFor(eoa.toLowerCase()) }

let v4ReqId=820_000_000
type V4Command='voiceV4AcceptReceived'|'voiceV4ResumeAnswer'
export type V4CommandAck={ok:boolean;generation?:string;result?:{phase?:string;channel?:unknown;plaintext?:unknown;offer?:unknown};error?:string}

/** Same host selection as the existing system-call bridge: Android's BeamioShell first, iOS CashTreesIOS. */
export async function requestNativeVoiceBridge(action:V4Command|'voiceEphemeralPrepare'|'voiceEphemeralForget'|'voiceV4DecryptInner'|'voiceV4CreateOffer'|'incomingCallUnlockShown',args:Record<string,unknown>,generation?:string,onLateAck?:(ack:V4CommandAck)=>void):Promise<V4CommandAck> {
  if(generation && !/^[0-9a-f]{32}$/.test(generation)) return {ok:false,error:'bad_generation'}
  if(hasBeamioShell()) {
    const ack=await requestBeamioShell(action,args,10_000,onLateAck ? late=>onLateAck(late.ok
      ? {ok:true,generation:late.generation,result:late.result as V4CommandAck['result']}
      : {ok:false,generation:late.generation,error:late.error}) : undefined,generation)
    return ack.ok ? {ok:true,generation:ack.generation,result:ack.result as V4CommandAck['result']}
      : {ok:false,error:ack.error,generation:ack.generation}
  }
  if(typeof window==='undefined') return {ok:false,error:'not_supported'}
  const host=(window as unknown as {CashTreesIOS?:Record<string,unknown>}).CashTreesIOS
  const fn=host?.[action]
  if(typeof fn!=='function') return {ok:false,error:'not_supported'}
  const reqId=++v4ReqId
  return new Promise(resolve=>{
    let done=false
    const finish=(result:V4CommandAck)=>{
      if(done)return
      done=true
      clearTimeout(timer)
      if(result.error!=='timeout')window.removeEventListener('cashtreesios',onAck)
      resolve(result)
    }
    const onAck=(event:Event)=>{
      const raw=(event as CustomEvent<Record<string,unknown>>).detail
      if(raw?.type!=='ack'||raw.reqId!==reqId||(generation && raw.generation!==generation))return
      const ack=raw.ok===true ? {ok:true,generation:typeof raw.generation==='string'?raw.generation:undefined,result:raw.result as V4CommandAck['result']}
        : {ok:false,generation:typeof raw.generation==='string'?raw.generation:undefined,error:typeof raw.error==='string'&&raw.error?raw.error:'bad_ack'}
      if(done){window.removeEventListener('cashtreesios',onAck);onLateAck?.(ack)}
      else finish(ack)
    }
    const timer=setTimeout(()=>{
      finish({ok:false,error:'timeout'})
      if(onLateAck)setTimeout(()=>window.removeEventListener('cashtreesios',onAck),60_000)
      else window.removeEventListener('cashtreesios',onAck)
    },10_000)
    window.addEventListener('cashtreesios',onAck)
    try { (fn as (message:Record<string,unknown>)=>void)({action,reqId,...args}) }
    catch { finish({ok:false,error:'bridge_missing'}) }
  })
}

/** The host signs and retains the offer; the page independently checks its complete wire shape and signature. */
export async function createNativeVoiceV4Offer(to:string,eoa:string,now=Date.now(),bridge:NativeVoiceV4Bridge=nativeVoiceV4Bridge):Promise<V4Offer|null> {
  if(!bridge.readyFor(eoa)||!/^0x[0-9a-f]{40}$/.test(to))return null
  const ack=await requestNativeVoiceBridge('voiceV4CreateOffer',{to,eoa})
  const offer=ack.result?.offer
  if(!ack.ok||typeof ack.generation!=='string'||!/^[0-9a-f]{32}$/.test(ack.generation)||
    !offerV4SchemaOk(offer)||offer.from!==eoa||offer.to!==to)return null
  const {verifyOfferV4}=await import('./voiceV4Verification')
  if(!await verifyOfferV4(offer,to,now)||
    !await rememberVoiceV4Recipients(eoa,[offer.cv,offer.cV],offer.expiresAt,now))return null
  if(!bridge.retainOutgoing(offer,eoa)||!bridge.bindCaller({callId:offer.callId,sessionId:offer.sessionId,eoa,generation:ack.generation,offerSig:offer.sig},eoa))return null
  return offer
}

/** The V4 ACK must match both this WebView's request ID and its host generation. */
export async function requestNativeV4Command(action:V4Command,args:Record<string,unknown>):Promise<V4CommandAck> {
  const generation=args.generation
  if(typeof generation!=='string'||!/^[0-9a-f]{32}$/.test(generation)) return {ok:false,error:'bad_generation'}
  return requestNativeVoiceBridge(action,args,generation)
}

export function nativeV4DialPayload(offer: V4Offer, options: {
  prepareId?: string; dialId?: string; displayName?: string; peerAddress?: string
}): Record<string, unknown> {
  if (!offerV4SchemaOk(offer) || (options.peerAddress && address(options.peerAddress) !== offer.to))
    throw new Error('voice_v4_dial_handoff_invalid')
  return {
    prepareId: options.prepareId || '', dialId: options.dialId || '',
    callId: offer.callId, sessionId: offer.sessionId, peerAddress: offer.to,
    displayName: options.displayName || '', dialerProto: 4,
    offerCreatedAt: offer.createdAt, offer,
  }
}

export function nativeV4IncomingPayload(offer: V4Offer, options: {
  displayName: string; peerAddress?: string; claimedTag?: string;
  claimedAddress?: string; identityWarning?: string
}): Record<string, unknown> {
  if (!offerV4SchemaOk(offer) || (options.peerAddress && address(options.peerAddress) !== offer.from))
    throw new Error('voice_v4_incoming_handoff_invalid')
  return {
    callId: offer.callId, sessionId: offer.sessionId, peerAddress: offer.from,
    displayName: options.displayName, claimedTag: options.claimedTag || '',
    claimedAddress: options.claimedAddress || '', identityWarning: options.identityWarning || '',
    to: offer.to, proto: 4, offer,
  }
}

/** Host retains the original signed offer while verifying accept (P1′: no pay on accept). */
export function nativeV4AcceptPayload(offer: V4Offer, accept: V4Accept): {
  proto: 4; callId: string; sessionId: string; offer: V4Offer; accept: V4Accept
} {
  if (!offerV4SchemaOk(offer) || !acceptV4SchemaOk(accept, offer))
    throw new Error('voice_v4_accept_handoff_invalid')
  return { proto: 4, callId: offer.callId, sessionId: offer.sessionId, offer, accept }
}
