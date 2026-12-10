/** @jest-environment node */
import { webcrypto } from 'crypto'
import { Wallet } from 'ethers'
import { createBrowserVoiceEphemeralV4 } from './voiceEphemeralV4'
import { createOfferV4, createAcceptV4, encryptForPeerTemporary, decryptForOwnTemporary } from './voiceV4Flow'
import { verifyOfferV4, verifyAcceptV4 } from './voiceV4Verification'
import { sealV4Media, openV4Media } from './voiceV4Media'
import { TEST_RELAY_ARMORS as RELAYS } from '@/services/__fixtures__/voiceRelayKeys'
if (!(globalThis as {crypto?:unknown}).crypto) (globalThis as {crypto?:unknown}).crypto=webcrypto
const caller=new Wallet('0x'+'11'.repeat(32)), callee=new Wallet('0x'+'22'.repeat(32))
const now=1796256000000
const a={address:caller.address,signMessage:(s:string)=>caller.signMessage(s)}
const b={address:callee.address,signMessage:(s:string)=>callee.signMessage(s)}
test('offer → accept → verified temporary inner callback in both directions',async()=>{
  const ca=createBrowserVoiceEphemeralV4(), cb=createBrowserVoiceEphemeralV4()
  const offer=await createOfferV4(a,b.address,ca,{cv:RELAYS[0],cV:RELAYS[1]},now)
  expect(await verifyOfferV4(offer,b.address,now)).toBe(true)
  const accept=await createAcceptV4(b,offer,cb,{ev:RELAYS[2],eV:RELAYS[3]},now+1000)
  expect(await verifyAcceptV4(accept,offer,now+1000)).toBe(true)
  const pack=async(ch:{sid:string;key:string;wk:string},role:number,payload:number)=>sealV4Media({sid:ch.sid,key:Uint8Array.from(Buffer.from(ch.key,'base64')),wk:Uint8Array.from(Buffer.from(ch.wk,'base64')),kind:0,role,seq:0,captureMs:now+1000,frameId:1,data:new Uint8Array([payload])})
  const unpack=async(ch:{key:string;wk:string},blob:Uint8Array)=>openV4Media(blob,Uint8Array.from(Buffer.from(ch.key,'base64')),Uint8Array.from(Buffer.from(ch.wk,'base64')))
  expect((await unpack(accept.ev,await pack(accept.ev,0,7))).data).toEqual(new Uint8Array([7]))
  expect((await unpack(offer.cv,await pack(offer.cv,1,8))).data).toEqual(new Uint8Array([8]))
  const toCaller=await encryptForPeerTemporary(offer.cv,'callee-to-caller')
  expect(await decryptForOwnTemporary(ca,[offer.cv,offer.cV],toCaller)).toBe('callee-to-caller')
  const toCallee=await encryptForPeerTemporary(accept.ev,'caller-to-callee')
  expect(await decryptForOwnTemporary(cb,[accept.ev,accept.eV],toCallee)).toBe('caller-to-callee')
  await ca.forget({sid:offer.cv.sid}); await ca.forget({sid:offer.cV.sid})
  await cb.forget({sid:accept.ev.sid}); await cb.forget({sid:accept.eV.sid})
  expect(await decryptForOwnTemporary(ca,[offer.cv,offer.cV],toCaller)).toBeNull()
})
