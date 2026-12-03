/** @jest-environment node */
import { webcrypto } from 'crypto'
import { runInThisContext } from 'node:vm'
import { Wallet } from 'ethers'
import { createMessage, encrypt, readKey } from 'openpgp'
import { createBrowserVoiceEphemeralV4 } from './voiceEphemeralV4'
import { createOfferV4, createAcceptV4, encryptForPeerTemporary } from './voiceV4Flow'
import { retainOutgoingV4, classifyProtectedV4, forgetOutgoingV4, publishBrowserV4Accept, pendingBrowserV4Accept, VOICE_V4_SIGNAL_AVAILABLE } from './voiceV4Inbox'
import { rememberVoiceV4Recipients, switchVoiceV4RecipientAccount } from './voiceV4RecipientKeys'
import { nativeVoiceV4Bridge } from './nativeVoiceV4Bridge'
import { requestNativeVoiceBridge } from './nativeVoiceV4Handoff'
jest.mock('./nativeVoiceV4Handoff',()=>({requestNativeVoiceBridge:jest.fn()}))
if(!(globalThis as {crypto?:unknown}).crypto)(globalThis as {crypto?:unknown}).crypto=webcrypto
Object.assign(globalThis, runInThisContext('({ DOMException, structuredClone })'))
const { IDBFactory } = require('fake-indexeddb') as typeof import('fake-indexeddb')
const caller=new Wallet('0x'+'11'.repeat(32)),callee=new Wallet('0x'+'22'.repeat(32))
const sign=(w:Wallet)=>({address:w.address,signMessage:(s:string)=>w.signMessage(s)})

function attachOriginStore(): () => void {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB')
  Object.defineProperty(globalThis, 'indexedDB', {configurable:true, value:new IDBFactory()})
  return () => {
    switchVoiceV4RecipientAccount(undefined)
    if (previous) Object.defineProperty(globalThis, 'indexedDB', previous)
    else delete (globalThis as {indexedDB?: InstanceType<typeof IDBFactory>}).indexedDB
  }
}

test('protected accept is dispatched only for the bound account, peer and retained offer',async()=>{
  const ca=createBrowserVoiceEphemeralV4(),cb=createBrowserVoiceEphemeralV4(),now=1796256000000
  const offer=await createOfferV4(sign(caller),callee.address,ca,now)
  const accept=await createAcceptV4(sign(callee),offer,cb,now+1000)
  await retainOutgoingV4(offer,ca,now)
  const armor=await encryptForPeerTemporary(offer.cv,JSON.stringify(accept))
  expect(await classifyProtectedV4(armor,callee.address.toLowerCase(),caller.address.toLowerCase(),now+1000)).toEqual({kind:'signal',signal:accept})
  const ordinaryArmor=await encryptForPeerTemporary(offer.cv,'ordinary text encrypted to the current key')
  expect(await classifyProtectedV4(ordinaryArmor,offer.to,offer.from,now+1000)).toEqual({kind:'rejected'})
  const wrongRecipient=await encryptForPeerTemporary(accept.ev,JSON.stringify(accept))
  expect(await classifyProtectedV4(wrongRecipient,offer.to,offer.from,now+1000)).toEqual({kind:'chat'})
  const wrongSession=await encryptForPeerTemporary(offer.cv,JSON.stringify({...accept,sessionId:'0'.repeat(32)}))
  expect(await classifyProtectedV4(wrongSession,offer.to,offer.from,now+1000)).toEqual({kind:'rejected'})
  const badSignature=await encryptForPeerTemporary(offer.cv,JSON.stringify({...accept,sig:offer.sig}))
  expect(await classifyProtectedV4(badSignature,offer.to,offer.from,now+1000)).toEqual({kind:'rejected'})
  expect(await classifyProtectedV4(armor,caller.address.toLowerCase(),caller.address.toLowerCase(),now+1000)).toEqual({kind:'rejected'})
  expect(await classifyProtectedV4(armor,callee.address.toLowerCase(),callee.address.toLowerCase(),now+1000)).toEqual({kind:'chat'})
  const target = new EventTarget()
  const notify = jest.fn()
  target.addEventListener(VOICE_V4_SIGNAL_AVAILABLE, notify)
  Object.assign(globalThis, { window: target })
  try {
    publishBrowserV4Accept({ ...accept, sessionId: '0'.repeat(32) })
    expect(notify).not.toHaveBeenCalled()
    publishBrowserV4Accept(accept)
    expect(notify).toHaveBeenCalledTimes(1)
    expect(pendingBrowserV4Accept(offer.callId, offer.sessionId)).toEqual(accept)
    forgetOutgoingV4(offer.callId)
    expect(pendingBrowserV4Accept(offer.callId, offer.sessionId)).toBeUndefined()
  } finally {
    delete (globalThis as {window?: unknown}).window
  }
  expect(await classifyProtectedV4(armor,callee.address.toLowerCase(),caller.address.toLowerCase(),now+1000)).toEqual({kind:'retired'})
})

test('native caller uses the matching generation to decrypt before host accept re-verification',async()=>{
  const ca=createBrowserVoiceEphemeralV4(),cb=createBrowserVoiceEphemeralV4(),now=1796256000000
  const offer=await createOfferV4(sign(caller),callee.address,ca,now)
  const accept=await createAcceptV4(sign(callee),offer,cb,now+1000)
  const generation='d'.repeat(32)
  nativeVoiceV4Bridge.noteReady({eoa:offer.from,ready:true},offer.from)
  await rememberVoiceV4Recipients(offer.from,[offer.cv,offer.cV],offer.expiresAt,now)
  nativeVoiceV4Bridge.retainOutgoing(offer,offer.from)
  nativeVoiceV4Bridge.bindCaller({callId:offer.callId,sessionId:offer.sessionId,eoa:offer.from,generation,offerSig:offer.sig},offer.from)
  ;(requestNativeVoiceBridge as jest.Mock).mockResolvedValue({ok:true,generation,result:{plaintext:JSON.stringify(accept)}})
  const armor=await encryptForPeerTemporary(offer.cv,JSON.stringify(accept))
  expect(await classifyProtectedV4(armor,offer.to,offer.from,now+1000)).toEqual({kind:'signal',signal:accept})
  expect(requestNativeVoiceBridge).toHaveBeenCalledWith('voiceV4DecryptInner',
    {callId:offer.callId,sessionId:offer.sessionId,eoa:offer.from,generation,armor},generation)
  ;(requestNativeVoiceBridge as jest.Mock).mockRejectedValueOnce(new Error('synthetic bridge failure'))
  expect(await classifyProtectedV4(armor,offer.to,offer.from,now+1000)).toEqual({kind:'rejected'})
  nativeVoiceV4Bridge.clearReady()
})


test('a real late accept stays out of chat after Forget and A→B→A until expiry', async () => {
  const ca=createBrowserVoiceEphemeralV4(),cb=createBrowserVoiceEphemeralV4(),now=Date.now()
  const offer=await createOfferV4(sign(caller),callee.address,ca,now)
  const accept=await createAcceptV4(sign(callee),offer,cb,now)
  const armor=await encryptForPeerTemporary(offer.cv,JSON.stringify(accept))
  const fixtures=require('../../test/voiceV4Authority.cjs').load('fixtures/test-only-pgp.json')
  const longTermKey=await readKey({armoredKey:fixtures.keys[0].publicKey})
  const ordinary=await encrypt({message:await createMessage({text:'ordinary encrypted chat'}),encryptionKeys:longTermKey})
  const unrelatedArmor='-----BEGIN PGP MESSAGE-----\nordinary user text\n-----END PGP MESSAGE-----'
  const detachOriginStore = attachOriginStore()
  switchVoiceV4RecipientAccount(offer.from)
  try {
    expect(await retainOutgoingV4(offer,ca)).toBe(true)
    expect(await classifyProtectedV4(armor,offer.to,offer.from,now)).toEqual({kind:'signal',signal:accept})
    expect(await classifyProtectedV4(ordinary,offer.to,offer.from,now)).toEqual({kind:'chat'})
    const decrypt=jest.spyOn(ca,'decryptInner')
    forgetOutgoingV4(offer.callId)
    await Promise.all([offer.cv,offer.cV].map(({sid})=>ca.forget({sid})))
    expect(ca.has(offer.cv.sid)).toBe(false)
    expect(ca.has(offer.cV.sid)).toBe(false)
    expect(await classifyProtectedV4(armor,offer.to,offer.from,offer.expiresAt)).toEqual({kind:'retired'})
    expect(decrypt).not.toHaveBeenCalled()
    expect(await classifyProtectedV4(ordinary,offer.to,offer.from,now)).toEqual({kind:'chat'})
    expect(await classifyProtectedV4(unrelatedArmor,offer.to,offer.from,now)).toEqual({kind:'chat'})

    switchVoiceV4RecipientAccount(offer.to)
    expect(await classifyProtectedV4(armor,offer.to,offer.to,now)).toEqual({kind:'chat'})
    switchVoiceV4RecipientAccount(offer.from)
    expect(await classifyProtectedV4(armor,offer.to,offer.from,offer.expiresAt)).toEqual({kind:'retired'})
    expect(await classifyProtectedV4(armor,offer.to,offer.from,offer.expiresAt + 1)).toEqual({kind:'chat'})
  } finally {
    detachOriginStore()
  }
})

test('expired recipient metadata no longer classifies the ciphertext', async () => {
  const ca=createBrowserVoiceEphemeralV4(),now=Date.now()
  const offer=await createOfferV4(sign(caller),callee.address,ca,now)
  await retainOutgoingV4(offer,ca)
  const armor=await encryptForPeerTemporary(offer.cV,'late callback ciphertext')
  forgetOutgoingV4(offer.callId)
  await ca.forget({sid:offer.cV.sid})
  expect(await classifyProtectedV4(armor,offer.to,offer.from,offer.expiresAt)).toEqual({kind:'retired'})
  expect(await classifyProtectedV4(armor,offer.to,offer.from,offer.expiresAt+1)).toEqual({kind:'chat'})
})


test('an account switch during trial decryption rejects the stale result but preserves the retired classification', async () => {
  const ca=createBrowserVoiceEphemeralV4(),cb=createBrowserVoiceEphemeralV4(),now=Date.now()
  const offer=await createOfferV4(sign(caller),callee.address,ca,now)
  const accept=await createAcceptV4(sign(callee),offer,cb,now)
  const armor=await encryptForPeerTemporary(offer.cv,JSON.stringify(accept))
  let announce!: () => void
  let release!: () => void
  const started = new Promise<void>(resolve => { announce = resolve })
  const blocked = new Promise<void>(resolve => { release = resolve })
  jest.spyOn(ca,'decryptInner').mockImplementationOnce(async () => {
    announce()
    await blocked
    return {ok:true,plaintext:JSON.stringify(accept)}
  })
  const detachOriginStore = attachOriginStore()
  switchVoiceV4RecipientAccount(offer.from)
  try {
    expect(await retainOutgoingV4(offer,ca,now)).toBe(true)
    const pending=classifyProtectedV4(armor,offer.to,offer.from,now)
    await started
    forgetOutgoingV4(offer.callId)
    await ca.forget({sid:offer.cv.sid})
    switchVoiceV4RecipientAccount(offer.to)
    switchVoiceV4RecipientAccount(offer.from)
    release()
    expect(await pending).toEqual({kind:'rejected'})
    expect(await classifyProtectedV4(armor,offer.to,offer.from,now)).toEqual({kind:'retired'})
  } finally {
    release()
    detachOriginStore()
  }
})
