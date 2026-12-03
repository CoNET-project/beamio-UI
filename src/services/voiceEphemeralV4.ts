/** Per-call, memory-only browser ephemeral keys; native hosts own their own keys. */
import { Wallet, hexlify } from 'ethers'
import { decrypt, readMessage, readPrivateKey } from 'openpgp'
import { newTemporaryPgpKey } from '../../vendor/conet-chat-sdk/dist/voice-temp-pgp.js'
import { newVoiceChannelSecrets } from '../../vendor/conet-chat-sdk/dist/voice-v3.js'
import type { BeamioShellAck } from '@/utils/beamioShellChannel'
import { requestNativeVoiceBridge } from './nativeVoiceV4Handoff'
import type { V4Channel } from '../../vendor/conet-chat-sdk/dist/voice-v4.js'

type ErrorCode = 'bad_request'|'unknown_sid'|'keygen_failed'|'decrypt_failed'|'timeout'|'not_ready'
type Failure = {ok:false;error:ErrorCode}
export type Prepared = Omit<V4Channel,'auth'>
const validSid = (sid: string) => /^[0-9a-f]{32}$/.test(sid)
const fail = (error: ErrorCode): Failure => ({ok:false,error})

export function createBrowserVoiceEphemeralV4() {
  const held = new Map<string,{privateKey:string;privateArmor:string;channel:Prepared}>()
  const preparing = new Set<string>()
  return {
    async prepare(args: {role:'caller'|'callee';sid:string;needPgp:boolean}): Promise<{ok:true;channel:Prepared}|Failure> {
      if (!['caller','callee'].includes(args.role) || !validSid(args.sid) || typeof args.needPgp !== 'boolean' || held.has(args.sid) || preparing.has(args.sid)) return fail('bad_request')
      preparing.add(args.sid)
      try {
        const secrets = newVoiceChannelSecrets()
        const wallet = new Wallet(hexlify(crypto.getRandomValues(new Uint8Array(32))))
        const pgp = args.needPgp ? await newTemporaryPgpKey() : null
        const channel: Prepared = {sid:args.sid,key:secrets.key,wk:secrets.wk,temp:wallet.address.toLowerCase(),tempPgpFpr:pgp?.fingerprint ?? '',...(pgp ? {tempPgpArmor:pgp.publicArmor} : {})}
        held.set(args.sid,{privateKey:wallet.privateKey,privateArmor:pgp?.privateArmor ?? '',channel})
        return {ok:true,channel}
      } catch { return fail('keygen_failed') }
      finally { preparing.delete(args.sid) }
    },
    async forget(args:{sid:string}): Promise<{ok:true}> {
      const h=held.get(args.sid)
      if(h){h.privateKey='';h.privateArmor='';held.delete(args.sid)}
      return {ok:true}
    },
    async tempSig(args:{sid:string;text:string}): Promise<{ok:true;sig:string}|Failure> {
      if (!validSid(args.sid) || typeof args.text !== 'string' || !args.text || new TextEncoder().encode(args.text).length > 4096) return fail('bad_request')
      const h=held.get(args.sid)
      if(!h) return fail('unknown_sid')
      return {ok:true,sig:await new Wallet(h.privateKey).signMessage(args.text)}
    },
    async decryptInner(args:{sid:string;armor:string}): Promise<{ok:true;plaintext:string}|Failure> {
      if (!validSid(args.sid) || typeof args.armor !== 'string' || !args.armor) return fail('bad_request')
      const h=held.get(args.sid)
      if(!h) return fail('unknown_sid')
      if(!h.privateArmor) return fail('decrypt_failed')
      try {
        const message=await readMessage({armoredMessage:args.armor})
        const key=await readPrivateKey({armoredKey:h.privateArmor})
        const {data}=await decrypt({message,decryptionKeys:key})
        return typeof data === 'string' ? {ok:true,plaintext:data} : fail('decrypt_failed')
      } catch { return fail('decrypt_failed') }
    },
    get(sid:string): Prepared|null { return held.get(sid)?.channel ?? null },
    has(sid:string):boolean { return held.has(sid) },
  }
}

export const browserVoiceEphemeralV4 = createBrowserVoiceEphemeralV4()

/** Shell page may bridge Prepare/Forget only. TempSig/DecryptInner are host-to-SDK calls. */
const canonical32 = (value:unknown):boolean => {
  if(typeof value!=='string'||!/^([A-Za-z0-9+/]{43}=)$/.test(value))return false
  try{return atob(value).length===32&&btoa(atob(value))===value}catch{return false}
}
export function parseVoicePrepareAck(ack:BeamioShellAck,sid:string):{ok:true;channel:Prepared}|Failure{
  if(!ack.ok)return fail(['bad_request','keygen_failed','timeout','not_ready'].includes(ack.error)?ack.error as ErrorCode:'not_ready')
  const result=ack.result
  if(!result||typeof result!=='object'||Object.keys(result).sort().join(',')!=='channel')return fail('not_ready')
  const channel=(result as {channel?:unknown}).channel
  if(!channel||typeof channel!=='object')return fail('not_ready')
  const ch=channel as Prepared
  const keys=Object.keys(ch).sort().join(',')
  if(keys!=='key,sid,temp,tempPgpFpr,wk'&&keys!=='key,sid,temp,tempPgpArmor,tempPgpFpr,wk')return fail('not_ready')
  if(ch.sid!==sid||!canonical32(ch.key)||!canonical32(ch.wk)||!/^0x[0-9a-f]{40}$/.test(ch.temp)||
    !(/^[0-9a-f]{40}$/.test(ch.tempPgpFpr)||ch.tempPgpFpr==='')||
    (ch.tempPgpFpr===''&&ch.tempPgpArmor!==undefined)||
    (ch.tempPgpFpr!==''&&typeof ch.tempPgpArmor!=='string'))return fail('not_ready')
  return {ok:true,channel:ch}
}
export async function nativeVoiceEphemeralPrepare(args:{role:'caller'|'callee';sid:string;needPgp:boolean}):Promise<{ok:true;channel:Prepared}|Failure>{
  if(!validSid(args.sid)) return fail('bad_request')
  const ack=await requestNativeVoiceBridge('voiceEphemeralPrepare',args,undefined,late=>{
    if(late.ok)void requestNativeVoiceBridge('voiceEphemeralForget',{sid:args.sid})
  })
  return parseVoicePrepareAck(ack.ok ? {ok:true,result:ack.result} : {ok:false,error:ack.error||'not_ready'},args.sid)
}
export async function nativeVoiceEphemeralForget(sid:string):Promise<{ok:true}|Failure>{
  if(!validSid(sid)) return fail('bad_request')
  const ack=await requestNativeVoiceBridge('voiceEphemeralForget',{sid})
  return ack.ok ? {ok:true} : fail(ack.error === 'timeout' ? 'timeout' : 'not_ready')
}

export const shellVoiceEphemeralV4 = {prepare:nativeVoiceEphemeralPrepare,forget:({sid}:{sid:string})=>nativeVoiceEphemeralForget(sid)}
