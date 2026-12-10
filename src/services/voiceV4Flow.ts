/** Browser V4 signed offer/accept and protected callback material. */
import { createMessage, encrypt, readKey } from 'openpgp'
import { chansDigest, offerV4Text, acceptV4Text, payDigest, type V4Channel, type V4Pay } from '../../vendor/conet-chat-sdk/dist/voice-v4.js'
import { signVoiceAuth, voicePayText } from '../../vendor/conet-chat-sdk/dist/voice-v3.js'
import { createBrowserVoiceEphemeralV4, type Prepared } from './voiceEphemeralV4'
import { matchingVoiceV4Recipients, voiceV4RecipientIds } from './voiceV4RecipientKeys'
import { verifyOfferV4 } from './voiceV4Verification'
import { offerV4SchemaOk, acceptV4SchemaOk, type V4Offer, type V4Accept } from './voiceV4Schema'
type Store = {prepare(args:{role:'caller'|'callee';sid:string;needPgp:boolean}):Promise<{ok:true;channel:Prepared}|{ok:false;error:string}>;forget(args:{sid:string}):Promise<unknown>}
type Signer = {address:string;signMessage(text:string):Promise<string>}
const randomId = ():string => Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('')
const channel = async (signer:Signer,store:Store,role:'caller'|'callee',label:'cv'|'cV'|'ev'|'eV',callId:string,sessionId:string,expiresAt:number,relayArmor:string):Promise<V4Channel>=>{
  if(typeof relayArmor!=='string'||!relayArmor.includes('-----BEGIN PGP PUBLIC KEY BLOCK-----')) throw new Error('voice_relay_armor_missing')
  const sid=randomId()
  const prepared=await store.prepare({role,sid,needPgp:true})
  if(!prepared.ok) throw new Error(`voice_prepare_${prepared.error}`)
  const ch=prepared.channel
  try {
    const auth=await signVoiceAuth(signer,{callId,sessionId,channel:label,temp:ch.temp,tempPgpFpr:ch.tempPgpFpr,validUntil:expiresAt})
    return {...ch,auth,relayArmor}
  } catch(e) {
    await store.forget({sid})
    throw e
  }
}
/** relays: the caller's own receiving relay public keys for cv and cV (R3-P1); the infrastructure-node check is the page's, before the send. */
export async function createOfferV4(signer:Signer,to:string,store:Store,relays:{cv:string;cV:string},now=Date.now()):Promise<V4Offer>{
  const callId=randomId(),sessionId=randomId(),createdAt=now,expiresAt=now+900_000
  let cv:V4Channel|undefined,cV:V4Channel|undefined
  try {
    cv=await channel(signer,store,'caller','cv',callId,sessionId,expiresAt,relays.cv)
    cV=await channel(signer,store,'caller','cV',callId,sessionId,expiresAt,relays.cV)
    const unsigned={type:'voice_call_offer_v1' as const,proto:4 as const,callId,sessionId,from:signer.address.toLowerCase(),to:to.toLowerCase(),codec:'opus',createdAt,expiresAt,timestamp:createdAt,cv,cV}
    const sig=await signer.signMessage(offerV4Text({...unsigned,chansDigest:chansDigest(['cv','cV'],[cv,cV])}))
    const wire={...unsigned,sig}
    if(!offerV4SchemaOk(wire)) throw new Error('voice_offer_shape_invalid')
    return wire
  } catch(e){ if(cv) await store.forget({sid:cv.sid});if(cV) await store.forget({sid:cV.sid});throw e }
}
/** relays: the callee's own receiving relay public keys for ev and eV (R3-P1). */
export async function createAcceptV4(signer:Signer,offer:V4Offer,store:Store,relays:{ev:string;eV:string},now=Date.now()):Promise<V4Accept>{
  if(!await verifyOfferV4(offer,signer.address,now)) throw new Error('voice_offer_invalid')
  let ev:V4Channel|undefined,eV:V4Channel|undefined
  try {
    ev=await channel(signer,store,'callee','ev',offer.callId,offer.sessionId,offer.expiresAt,relays.ev)
    eV=await channel(signer,store,'callee','eV',offer.callId,offer.sessionId,offer.expiresAt,relays.eV)
    const pay=async(role:'cv'|'cV'|'ev'|'eV',ch:V4Channel):Promise<V4Pay>=>{
      const f={role,temp:ch.temp,notAfter:Math.floor(offer.expiresAt/1000),maxBytes:0,maxSeconds:0}
      return {...f,sig:await signer.signMessage(voicePayText(f.temp,f.notAfter,f.maxBytes,f.maxSeconds))}
    }
    const cv_pay=await pay('cv',offer.cv),cV_pay=await pay('cV',offer.cV),ev_pay=await pay('ev',ev),eV_pay=await pay('eV',eV)
    const unsigned={type:'voice_call_accept_v1' as const,proto:4 as const,callId:offer.callId,sessionId:offer.sessionId,from:signer.address.toLowerCase(),to:offer.from,createdAt:now,expiresAt:offer.expiresAt,ev,eV,cv_pay,cV_pay,ev_pay,eV_pay}
    const sig=await signer.signMessage(acceptV4Text({...unsigned,offerSig:offer.sig,chansDigest:chansDigest(['ev','eV'],[ev,eV]),payDigest:payDigest([cv_pay,cV_pay,ev_pay,eV_pay])}))
    const wire={...unsigned,sig}
    if(!acceptV4SchemaOk(wire,offer)) throw new Error('voice_accept_shape_invalid')
    return wire
  } catch(e){if(ev) await store.forget({sid:ev.sid});if(eV) await store.forget({sid:eV.sid});throw e}
}
export async function encryptForPeerTemporary(ch:V4Channel,text:string):Promise<string>{
  if(!ch.tempPgpArmor) throw new Error('voice_temporary_pgp_missing')
  const pub=await readKey({armoredKey:ch.tempPgpArmor})
  return String(await encrypt({message:await createMessage({text}),encryptionKeys:pub}))
}
/** Exactly one locally held channel must match the inner recipient key ID. */
export async function decryptForOwnTemporary(store:ReturnType<typeof createBrowserVoiceEphemeralV4>,own:[V4Channel,V4Channel],armor:string):Promise<string|null>{
  const ids = await voiceV4RecipientIds(armor)
  const matching = await matchingVoiceV4Recipients(own, ids)
  if (matching.length !== 1 || !store.has(matching[0].sid)) return null
  const result = await store.decryptInner({sid: matching[0].sid, armor})
  return result.ok ? result.plaintext : null
}
