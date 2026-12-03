/** @jest-environment node */
import { nativeVoiceEphemeralPrepare, nativeVoiceEphemeralForget } from './voiceEphemeralV4'
import { installBeamioShellReceiver } from '@/utils/beamioShellChannel'
import { NativeVoiceV4Bridge, nativeVoiceV4Bridge } from './nativeVoiceV4Bridge'
import { createNativeVoiceV4Offer, requestNativeV4Command } from './nativeVoiceV4Handoff'
import { classifyProtectedV4 } from './voiceV4Inbox'
import type { V4Offer } from './voiceV4Schema'

const r5 = require('../../test/voiceV4Authority.cjs').load('vectors/lifecycle/native-bridge-r5.json')
const encryptedInner = require('../../test/voiceV4Authority.cjs').load('fixtures/native-accept-inner.json').armor
const offer = r5.caller.ack.result.offer as V4Offer
const accept = r5.decrypt.next.payload.accept
const generation = r5.generation
const sid = 'a'.repeat(32)
const channel = {sid,key:'A'.repeat(43)+'=',wk:'A'.repeat(43)+'=',temp:'0x'+'1'.repeat(40),tempPgpFpr:''}

describe.each(['ios','android'] as const)('%s V4 bridge injection', host => {
  let sent: any[]
  let uninstall: (()=>void)|null = null
  beforeEach(() => {
    sent=[]
    Object.assign(globalThis,{window:new EventTarget()})
    if(host==='ios') (window as any).CashTreesIOS={
      voiceEphemeralPrepare:(message:any)=>{sent.push(message);reply({type:'ack',reqId:message.reqId,ok:true,result:{channel}})},
      voiceEphemeralForget:(message:any)=>{sent.push(message);reply({type:'ack',reqId:message.reqId,ok:true,result:{}})},
      voiceV4CreateOffer:(message:any)=>{sent.push(message);reply({type:'ack',reqId:message.reqId,generation,ok:true,result:{offer}})},
      voiceV4ResumeAnswer:(message:any)=>{sent.push(message);reply({type:'ack',reqId:message.reqId,generation,ok:true,result:{phase:'answer_authorized'}})},
      voiceV4AcceptReceived:(message:any)=>{sent.push(message);reply({type:'ack',reqId:message.reqId,generation,ok:true,result:{phase:'verified_accept'}})},
      voiceV4DecryptInner:(message:any)=>{sent.push(message);reply({type:'ack',reqId:message.reqId,generation,ok:true,result:{plaintext:r5.decrypt.ack.result.plaintext}})},
    }
    else {
      const shell:any={postMessage:(raw:string)=>{const message=JSON.parse(raw);sent.push(message);shell.onmessage?.({data:JSON.stringify({type:'ack',reqId:message.reqId,generation:message.action.startsWith('voiceV4')?generation:undefined,ok:true,result:message.action==='voiceEphemeralPrepare'?{channel}:message.action==='voiceV4CreateOffer'?{offer}:message.action==='voiceV4ResumeAnswer'?{phase:'answer_authorized'}:message.action==='voiceV4AcceptReceived'?{phase:'verified_accept'}:message.action==='voiceV4DecryptInner'?{plaintext:r5.decrypt.ack.result.plaintext}:{}})})}}
      ;(window as any).BeamioShell=shell
      uninstall=installBeamioShellReceiver()
    }
  })
  afterEach(()=>{nativeVoiceV4Bridge.clearReady();uninstall?.();uninstall=null;delete (globalThis as any).window})
  const reply=(detail:any)=>{const ev=new Event('cashtreesios');Object.assign(ev,{detail});window.dispatchEvent(ev)}
  it('prepares and forgets caller and callee channels on the selected host',async()=>{
    for(const role of ['caller','callee'] as const){
      expect(await nativeVoiceEphemeralPrepare({role,sid,needPgp:true})).toEqual({ok:true,channel})
      expect(await nativeVoiceEphemeralForget(sid)).toEqual({ok:true})
    }
    expect(sent.map(row=>row.action)).toEqual(['voiceEphemeralPrepare','voiceEphemeralForget','voiceEphemeralPrepare','voiceEphemeralForget'])
    if(host==='ios') expect((window as any).BeamioShell).toBeUndefined()
  })
  it('binds a host signed caller offer and routes resume/accept commands with generation',async()=>{
    const bridge=new NativeVoiceV4Bridge()
    bridge.noteReady({eoa:offer.from,ready:true},offer.from)
    const signed=await createNativeVoiceV4Offer(offer.to,offer.from,offer.createdAt+1000,bridge)
    expect(signed).toEqual(offer)
    expect(bridge.currentOffer(offer.callId,offer.sessionId,offer.from,generation)).toEqual(offer)
    expect(await requestNativeV4Command('voiceV4ResumeAnswer',{callId:offer.callId,sessionId:offer.sessionId,eoa:offer.from,generation})).toMatchObject({ok:true,generation,result:{phase:'answer_authorized'}})
    expect(await requestNativeV4Command('voiceV4AcceptReceived',{callId:offer.callId,sessionId:offer.sessionId,eoa:offer.from,generation,offer,accept:accept})).toMatchObject({ok:true,generation,result:{phase:'verified_accept'}})
    expect(sent.map(row=>row.action)).toEqual(['voiceV4CreateOffer','voiceV4ResumeAnswer','voiceV4AcceptReceived'])
  })
  it('hands a protected caller callback through native decrypt and accept/pay re-verification',async()=>{
    nativeVoiceV4Bridge.noteReady({eoa:offer.from,ready:true},offer.from)
    expect(await createNativeVoiceV4Offer(offer.to,offer.from,offer.createdAt+1000)).toEqual(offer)
    const decoded=await classifyProtectedV4(encryptedInner,offer.to,offer.from,accept.createdAt+1000)
    expect(decoded).toEqual({kind:'signal',signal:accept})
    if(decoded.kind!=='signal' || decoded.signal.type!=='voice_call_accept_v1') throw new Error('expected a verified accept')
    expect(host==='ios' ? sent[1].armor : sent[1].args.armor).toBe(encryptedInner)
    expect(await nativeVoiceV4Bridge.acceptReceived(decoded.signal,args=>requestNativeV4Command('voiceV4AcceptReceived',args),accept.createdAt+1000)).toBe(true)
    expect(sent.map(row=>row.action)).toEqual(['voiceV4CreateOffer','voiceV4DecryptInner','voiceV4AcceptReceived'])
    nativeVoiceV4Bridge.cancelCaller(offer.callId)
    expect(await classifyProtectedV4(encryptedInner,offer.to,offer.from,accept.createdAt+1000)).toEqual({kind:'retired'})
    expect(sent).toHaveLength(3)
  })
})

test('caller generation binds only to the verified outgoing offer and current host account',()=>{
  const bridge=new NativeVoiceV4Bridge()
  bridge.noteReady({eoa:offer.from,ready:true},offer.from)
  bridge.retainOutgoing(offer,offer.from)
  expect(bridge.bindCaller({callId:offer.callId,sessionId:offer.sessionId,eoa:offer.from,generation,offerSig:offer.sig},offer.from)).toBe(true)
  expect(bridge.currentOffer(offer.callId,offer.sessionId,offer.from,generation)).toEqual(offer)
  expect(bridge.bindCaller({callId:offer.callId,sessionId:offer.sessionId,eoa:offer.from,generation:'e'.repeat(32),offerSig:'bad'},offer.from)).toBe(false)
})

test('callee resumes only the current unlocked answer intent and matching generation ACK',async()=>{
  const bridge=new NativeVoiceV4Bridge()
  const now=Date.now()
  bridge.noteReady({eoa:offer.to,ready:true},offer.to)
  bridge.noteUnlock({callId:offer.callId,sessionId:offer.sessionId,eoa:offer.to,generation,remainingMs:10000,phase:'input'},now)
  expect(bridge.bindPendingUnlock(offer,offer.to,now+1)).toBe(true)
  const resume=jest.fn(async()=>({ok:true,generation,result:{phase:'answer_authorized'}}))
  expect(await bridge.resumeAnswer(offer.to,resume,now+2)).toBe(false)
  expect(resume).not.toHaveBeenCalled()
  bridge.noteUiReady(offer.to)
  expect(await bridge.resumeAnswer(offer.to,resume,now+2)).toBe(false)
  const context=bridge.answerUnlockContext(offer.to)!
  expect(await bridge.requestAnswerUnlock(context,{type:'nativeIdentityCheck',reqId:1,eoa:offer.to},
    async()=>({type:'ack',reqId:1,generation,ok:true,result:{match:true,eoa:offer.to}}))).toBe('unlocked')
  expect(await bridge.resumeAnswer(offer.to,resume,now+2)).toBe(true)
  expect(await bridge.resumeAnswer(offer.to,resume,now+3)).toBe(true)
  expect(resume).toHaveBeenCalledTimes(1)
  expect(resume).toHaveBeenCalledWith({callId:offer.callId,sessionId:offer.sessionId,eoa:offer.to,generation})
  expect(await bridge.resumeAnswer(offer.from,resume,now+4)).toBe(false)
})
