/** @jest-environment node */
import { webcrypto } from 'crypto'
import { runInThisContext } from 'node:vm'
import { Wallet, getAddress } from 'ethers'
import { createMessage, encrypt, readKey } from 'openpgp'
import { createBrowserVoiceEphemeralV4 } from './voiceEphemeralV4'
import { createOfferV4, createAcceptV4, encryptForPeerTemporary } from './voiceV4Flow'
import { retainOutgoingV4, retainIncomingV4, retainedV4OfferForCall, classifyProtectedV4, forgetOutgoingV4, publishBrowserV4Accept, pendingBrowserV4Accept, VOICE_V4_SIGNAL_AVAILABLE } from './voiceV4Inbox'
import { makeF7EndSignal, makePreconnectCancelSignal, verifiedAfterConnectEndFromLine, verifiedPreconnectCancelFromLine, type VoiceCallSignal } from '@/utils/voiceCallSession'
import { rememberVoiceV4Recipients, switchVoiceV4RecipientAccount } from './voiceV4RecipientKeys'
import { nativeVoiceV4Bridge } from './nativeVoiceV4Bridge'
import { requestNativeVoiceBridge } from './nativeVoiceV4Handoff'
import { TEST_RELAY_ARMORS as RELAYS } from '@/services/__fixtures__/voiceRelayKeys'
jest.mock('./nativeVoiceV4Handoff',()=>({requestNativeVoiceBridge:jest.fn()}))
jest.mock('@/services/beamioTagWorkerBridge', () => ({}), { virtual: true })
jest.mock('@/utils/cashTreesNativePwaLog', () => ({ publishNativePwaLog: () => {} }))
jest.mock('@/utils/cashTreesNativeNfc', () => ({ dispatchNativeSystemCallAction: jest.fn() }))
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
  const offer=await createOfferV4(sign(caller),callee.address,ca,{cv:RELAYS[0],cV:RELAYS[1]},now)
  const accept=await createAcceptV4(sign(callee),offer,cb,{ev:RELAYS[2],eV:RELAYS[3]},now+1000)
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
  const offer=await createOfferV4(sign(caller),callee.address,ca,{cv:RELAYS[0],cV:RELAYS[1]},now)
  const accept=await createAcceptV4(sign(callee),offer,cb,{ev:RELAYS[2],eV:RELAYS[3]},now+1000)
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
  const offer=await createOfferV4(sign(caller),callee.address,ca,{cv:RELAYS[0],cV:RELAYS[1]},now)
  const accept=await createAcceptV4(sign(callee),offer,cb,{ev:RELAYS[2],eV:RELAYS[3]},now)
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
  const offer=await createOfferV4(sign(caller),callee.address,ca,{cv:RELAYS[0],cV:RELAYS[1]},now)
  await retainOutgoingV4(offer,ca)
  const armor=await encryptForPeerTemporary(offer.cV,'late callback ciphertext')
  forgetOutgoingV4(offer.callId)
  await ca.forget({sid:offer.cV.sid})
  expect(await classifyProtectedV4(armor,offer.to,offer.from,offer.expiresAt)).toEqual({kind:'retired'})
  expect(await classifyProtectedV4(armor,offer.to,offer.from,offer.expiresAt+1)).toEqual({kind:'chat'})
})


test('an account switch during trial decryption rejects the stale result but preserves the retired classification', async () => {
  const ca=createBrowserVoiceEphemeralV4(),cb=createBrowserVoiceEphemeralV4(),now=Date.now()
  const offer=await createOfferV4(sign(caller),callee.address,ca,{cv:RELAYS[0],cV:RELAYS[1]},now)
  const accept=await createAcceptV4(sign(callee),offer,cb,{ev:RELAYS[2],eV:RELAYS[3]},now)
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

/** 5A control frames: created ≤ now+300s; ringing/reject/timeout only while unanswered. */
function controlFrame(
  offer: { callId: string; sessionId: string; from: string; to: string; expiresAt: number },
  type: 'voice_call_ringing_v1' | 'voice_call_reject_v1' | 'voice_call_timeout_v1' | 'voice_end_v1',
  createdAt: number,
  extra: Record<string, unknown> = {},
) {
  const base = {
    type,
    proto: 4 as const,
    callId: offer.callId,
    sessionId: offer.sessionId,
    from: offer.to.toLowerCase(),
    to: offer.from.toLowerCase(),
    createdAt,
    expiresAt: offer.expiresAt,
    timestamp: createdAt,
    ...extra,
  }
  if (type === 'voice_call_reject_v1') return { ...base, reason: 'declined' as const }
  if (type === 'voice_call_timeout_v1') return { ...base, reason: 'timeout' as const }
  return base
}

test('5A: control createdAt within +300s is admitted; beyond window is rejected', async () => {
  const ca = createBrowserVoiceEphemeralV4(), now = 1796256000000
  const offer = await createOfferV4(sign(caller), callee.address, ca,{cv:RELAYS[0],cV:RELAYS[1]}, now)
  await retainOutgoingV4(offer, ca, now)
  const ok = controlFrame(offer, 'voice_call_ringing_v1', now + 299_000)
  const late = controlFrame(offer, 'voice_call_ringing_v1', now + 300_001)
  const okArmor = await encryptForPeerTemporary(offer.cv, JSON.stringify(ok))
  const lateArmor = await encryptForPeerTemporary(offer.cv, JSON.stringify(late))
  expect(await classifyProtectedV4(okArmor, offer.to, offer.from, now)).toEqual({ kind: 'signal', signal: ok })
  expect(await classifyProtectedV4(lateArmor, offer.to, offer.from, now)).toEqual({ kind: 'rejected' })
  forgetOutgoingV4(offer.callId)
})

test('5A: ringing/reject/timeout rejected after answered; voice_end still signals', async () => {
  const ca = createBrowserVoiceEphemeralV4(), now = 1796256000000
  const offer = await createOfferV4(sign(caller), callee.address, ca,{cv:RELAYS[0],cV:RELAYS[1]}, now)
  await retainOutgoingV4(offer, ca, now)
  const answered = () => true
  for (const type of ['voice_call_ringing_v1', 'voice_call_reject_v1', 'voice_call_timeout_v1'] as const) {
    const frame = controlFrame(offer, type, now + 1_000)
    const armor = await encryptForPeerTemporary(offer.cv, JSON.stringify(frame))
    expect(await classifyProtectedV4(armor, offer.to, offer.from, now + 1_000, { isCallAnswered: answered }))
      .toEqual({ kind: 'rejected' })
    expect(await classifyProtectedV4(armor, offer.to, offer.from, now + 1_000))
      .toEqual({ kind: 'signal', signal: frame })
  }
  const end = controlFrame(offer, 'voice_end_v1', now + 1_000)
  const endArmor = await encryptForPeerTemporary(offer.cv, JSON.stringify(end))
  expect(await classifyProtectedV4(endArmor, offer.to, offer.from, now + 1_000, { isCallAnswered: answered }))
    .toEqual({ kind: 'signal', signal: end })
  forgetOutgoingV4(offer.callId)
})

/** Outer recovered address in EIP-55 checksum form (ethers.verifyMessage output) against the lowercase inner `from`. */
test('5A: checksum outer signer is compared lowercase; accept and control frames are admitted', async () => {
  const ca = createBrowserVoiceEphemeralV4(), cb = createBrowserVoiceEphemeralV4(), now = 1796256000000
  const offer = await createOfferV4(sign(caller), callee.address, ca,{cv:RELAYS[0],cV:RELAYS[1]}, now)
  const accept = await createAcceptV4(sign(callee), offer, cb,{ev:RELAYS[2],eV:RELAYS[3]}, now + 1000)
  await retainOutgoingV4(offer, ca, now)
  const checksumPeer = getAddress(callee.address)
  expect(checksumPeer).not.toBe(callee.address.toLowerCase())
  const acceptArmor = await encryptForPeerTemporary(offer.cv, JSON.stringify(accept))
  expect(await classifyProtectedV4(acceptArmor, checksumPeer, caller.address.toLowerCase(), now + 1000))
    .toEqual({ kind: 'signal', signal: accept })
  const ringing = controlFrame(offer, 'voice_call_ringing_v1', now + 1_000)
  const ringArmor = await encryptForPeerTemporary(offer.cv, JSON.stringify(ringing))
  expect(await classifyProtectedV4(ringArmor, checksumPeer, offer.from, now + 1_000))
    .toEqual({ kind: 'signal', signal: ringing })
  forgetOutgoingV4(offer.callId)
})

test('5A: a different recovered address is refused, checksum or lowercase', async () => {
  const ca = createBrowserVoiceEphemeralV4(), now = 1796256000000
  const offer = await createOfferV4(sign(caller), callee.address, ca,{cv:RELAYS[0],cV:RELAYS[1]}, now)
  await retainOutgoingV4(offer, ca, now)
  const stranger = new Wallet('0x' + '33'.repeat(32)).address
  expect(stranger).not.toBe(callee.address)
  const ringing = controlFrame(offer, 'voice_call_ringing_v1', now + 1_000)
  const ringArmor = await encryptForPeerTemporary(offer.cv, JSON.stringify(ringing))
  expect(await classifyProtectedV4(ringArmor, getAddress(stranger), offer.from, now + 1_000)).toEqual({ kind: 'rejected' })
  expect(await classifyProtectedV4(ringArmor, stranger.toLowerCase(), offer.from, now + 1_000)).toEqual({ kind: 'rejected' })
  forgetOutgoingV4(offer.callId)
})

test('J1017 / J1025 四: the callee keeps its accepted offer after the page forgets it; the caller cancel verifies, active refuses', async () => {
  const ca = createBrowserVoiceEphemeralV4(), cb = createBrowserVoiceEphemeralV4(), now = Date.now()
  const offer = await createOfferV4(sign(caller), callee.address, ca,{cv:RELAYS[0],cV:RELAYS[1]}, now)
  const accept = await createAcceptV4(sign(callee), offer, cb, {ev:RELAYS[2],eV:RELAYS[3]}, now + 1_000)
  const detachOriginStore = attachOriginStore()
  try {
    // chat.tsx forgets the incoming offer at accept (the incoming store is empty here); only the retained copy remains.
    switchVoiceV4RecipientAccount(accept.from)
    expect(await retainIncomingV4(offer, accept, cb)).toBe(true)
    expect(retainedV4OfferForCall(offer.callId, offer.sessionId)).toEqual(offer)
    expect(retainedV4OfferForCall(offer.callId, 'f'.repeat(32))).toBeNull()
    expect(retainedV4OfferForCall('e'.repeat(32), offer.sessionId)).toBeNull()
    const text = JSON.stringify(makePreconnectCancelSignal({
      callId: offer.callId, sessionId: offer.sessionId, from: caller.address, to: callee.address, expiresAt: Date.now() + 900_000,
    }))
    const raw = JSON.stringify({ timestamp: Date.now(), text, from: caller.address, signMessage: await caller.signMessage(text) })
    const offerFor = (callId: string, sessionId: string) => retainedV4OfferForCall(callId, sessionId) as unknown as VoiceCallSignal | null
    expect(verifiedPreconnectCancelFromLine(raw, { localAddress: callee.address, isActive: () => false, offerFor })).not.toBeNull()
    expect(verifiedPreconnectCancelFromLine(raw, { localAddress: callee.address, isActive: () => true, offerFor })).toBeNull()
  } finally {
    forgetOutgoingV4(offer.callId)
    detachOriginStore()
  }
})

test('D556 item 6: retainedV4OfferForCall keeps active offer past 20 min (> 15 min offer.expiresAt) so late F7 terminates call', async () => {
  const ca = createBrowserVoiceEphemeralV4(), cb = createBrowserVoiceEphemeralV4(), t0 = Date.now()
  const offer = await createOfferV4(sign(caller), callee.address, ca, { cv: RELAYS[0], cV: RELAYS[1] }, t0)
  const accept = await createAcceptV4(sign(callee), offer, cb, { ev: RELAYS[2], eV: RELAYS[3] }, t0 + 1_000)
  const detachOriginStore = attachOriginStore()
  try {
    switchVoiceV4RecipientAccount(accept.from)
    expect(await retainIncomingV4(offer, accept, cb)).toBe(true)
    const t21m = t0 + 21 * 60_000 // > 15 min offer.expiresAt (recipient keys already lapsed)
    const f7 = makeF7EndSignal({ callId: offer.callId, sessionId: offer.sessionId, from: caller.address, to: callee.address }, t21m)
    const text = JSON.stringify(f7)
    const raw = JSON.stringify({ timestamp: t21m, text, from: caller.address, signMessage: await caller.signMessage(text) })
    const offerFor = (callId: string, sessionId: string) => retainedV4OfferForCall(callId, sessionId) as unknown as VoiceCallSignal | null
    expect(verifiedAfterConnectEndFromLine(raw, { localAddress: callee.address, isActive: () => true, offerFor, nowMs: t21m + 5_000 })).not.toBeNull()
  } finally {
    forgetOutgoingV4(offer.callId)
    detachOriginStore()
  }
})
