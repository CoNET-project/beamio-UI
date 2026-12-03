/** @jest-environment node */
import { webcrypto } from 'crypto'
import { Wallet } from 'ethers'
import { sealV4Media, openV4Media, VoiceV4ReceiveWindow, authenticatedV4End, authenticatedV4Control, endFrameText, V4_CONTROL_AT_PAST_MS, V4_CONTROL_AT_FUTURE_MS, CVC2_SEQ_OFFSET } from './voiceV4Media'
import { openVoiceV4Blob } from '../../vendor/conet-chat-sdk/dist/voice-v4-media.js'
const vector=require('../../test/voiceV4Authority.cjs').load('vectors/lifecycle/cvc2-header.json')
const bytes=require('../../test/voiceV4Authority.cjs').load('vectors/lifecycle/cvc2-bytes.json')
const wire=require('../../test/voiceV4Authority.cjs').load('vectors/wire/offer-accept.json')
if (!(globalThis as {crypto?:unknown}).crypto) (globalThis as {crypto?:unknown}).crypto=webcrypto
const sid='1'.repeat(32), key=Uint8Array.from({length:32},(_,i)=>i),wk=Uint8Array.from({length:32},(_,i)=>i+1)
test('all r2 literal vectors match byte for byte; SSE carries only B',async()=>{
  for(const c of bytes.cases){
    const channel=wire.offer[c.channel] || wire.accept[c.channel]
    const rawKey=Uint8Array.from(Buffer.from(channel.key,'base64'))
    const rawWk=Uint8Array.from(Buffer.from(channel.wk,'base64'))
    const sealed=await sealV4Media({sid:channel.sid,key:rawKey,wk:rawWk,kind:c.kind,role:c.direction==='caller-to-callee'?0:1,seq:c.seq,captureMs:1796256000000,frameId:7,data:Uint8Array.from(Buffer.from(c.payloadHex,'hex')),nonce:Uint8Array.from(Buffer.from(c.nonceHex,'hex'))})
    expect(Buffer.from(sealed).toString('hex')).toBe(c.literalHex)
    expect((await openV4Media(sealed,rawKey,rawWk,channel.sid)).data).toEqual(Uint8Array.from(Buffer.from(c.payloadHex,'hex')))
    expect((await openVoiceV4Blob(sealed.slice(36),rawKey,channel.sid)).data).toEqual(Uint8Array.from(Buffer.from(c.payloadHex,'hex')))
  }
  expect(bytes.sse.line).toContain('"t":"c"')
})

test('r2 mutated literal vectors all reject',async()=>{
  const channel=wire.accept.ev
  const rawKey=Uint8Array.from(Buffer.from(channel.key,'base64'))
  const rawWk=Uint8Array.from(Buffer.from(channel.wk,'base64'))
  for(const c of bytes.malformed){
    await expect(openV4Media(Uint8Array.from(Buffer.from(c.literalHex,'hex')),rawKey,rawWk,channel.sid)).rejects.toThrow()
  }
})
test('24-byte big-endian CVC2 media header follows the frozen vector and is bidirectional',async()=>{
  expect(CVC2_SEQ_OFFSET).toBe(4)
  const sent=await sealV4Media({sid,key,wk,kind:0,role:0,seq:0,captureMs:1796256000000,frameId:7,data:new Uint8Array([1,2])})
  const received=await openV4Media(sent,key,wk)
  expect(Buffer.from(received.header).toString('hex')).toBe(vector.cases[0].headerHex)
  expect(received.data).toEqual(new Uint8Array([1,2]))
  expect((sent.length-36)%256).toBe(0)
  const window=new VoiceV4ReceiveWindow()
  expect(window.accept(0)).toBe(true)
  expect(window.accept(2)).toBe(true)
  expect(window.accept(2)).toBe(false)
  expect(window.accept(1)).toBe(true)
  const other=await sealV4Media({sid:'2'.repeat(32),key,wk,kind:0,role:1,seq:0,captureMs:1796256000000,frameId:7,data:new Uint8Array([3])})
  expect((await openV4Media(other,key,wk)).data).toEqual(new Uint8Array([3]))
  expect(bytes.cases.length).toBeGreaterThanOrEqual(4)
})
test('r3 64-position replay window accepts its inclusive edge and never wraps',()=>{
  const cases=vector.replayWindow.cases as Array<{id:string;accepted:number[];candidate:number;thenCandidate?:number}>
  expect(vector.replayWindow.positions).toBe(64)
  for(const c of cases){
    const window=new VoiceV4ReceiveWindow()
    for(const seq of c.accepted) window.accept(seq)
    if(c.id==='invalid-high-no-advance'){
      // Authentication is checked before this window. The rejected high frame is not passed to accept().
      expect(window.accept(c.thenCandidate!)).toBe(true)
    }else expect(window.accept(c.candidate)).toBe(c.id==='inside-minus-one'||c.id==='inside-edge'||c.id==='near-wrap-last-valid')
  }
})
test('CVC2 rejects a changed AES block or locator before exposing media',async()=>{
  const sent=await sealV4Media({sid,key,wk,kind:0,role:0,seq:0,captureMs:1796256000000,frameId:7,data:new Uint8Array([1,2,0])})
  const changedBlock=sent.slice(); changedBlock[40]^=1
  await expect(openV4Media(changedBlock,key,wk)).rejects.toThrow('bad_cvc2_auth')
  const changedLocator=sent.slice(); changedLocator[4]^=1
  await expect(openV4Media(changedLocator,key,wk)).rejects.toThrow()
  await expect(openV4Media(sent,key,wk,'2'.repeat(32))).rejects.toThrow('bad_cvc2_sid')
})
test('production nonce is unique for one sid and key; sid cannot silently change keys',async()=>{
  const args={sid,key,wk,kind:0,role:0,seq:0,captureMs:1796256000000,frameId:7,data:new Uint8Array([1])}
  const first=await sealV4Media(args)
  const second=await sealV4Media({...args,seq:1})
  expect(Buffer.from(first.slice(36,48)).toString('hex')).not.toBe(Buffer.from(second.slice(36,48)).toString('hex'))
  await expect(sealV4Media({...args,key:Uint8Array.from({length:32},()=>9)})).rejects.toThrow('bad_cvc2_key_rebind')
})
test('authenticated end is immediate; invalid high seq does not advance',async()=>{
  const peer=new Wallet('0x'+'11'.repeat(32)), wrong=new Wallet('0x'+'22'.repeat(32))
  const now=1796256002000
  const f={type:'voice_end_v1' as const,callId:'a'.repeat(32),sessionId:'b'.repeat(32),from:peer.address.toLowerCase(),at:now,seq:1}
  const text=endFrameText(f)
  const state={lastSeq:0}
  expect(authenticatedV4End({...f,seq:999999,sig:await wrong.signMessage(endFrameText({...f,seq:999999}))},state,{callId:f.callId,sessionId:f.sessionId,peer:f.from,now,direction:'peer'})).toBe(false)
  expect(state.lastSeq).toBe(0)
  expect(authenticatedV4End({...f,sig:await peer.signMessage(text)},state,{callId:f.callId,sessionId:f.sessionId,peer:f.from,now,direction:'peer'})).toBe(true)
  expect(state.lastSeq).toBe(1)
  expect(authenticatedV4End({...f,sig:await peer.signMessage(text)},state,{callId:f.callId,sessionId:f.sessionId,peer:f.from,now,direction:'peer'})).toBe(false)
  expect(V4_CONTROL_AT_PAST_MS).toBe(60_000)
  expect(V4_CONTROL_AT_FUTURE_MS).toBe(5_000)
  for (const at of [now-V4_CONTROL_AT_PAST_MS, now+V4_CONTROL_AT_FUTURE_MS]) {
    const boundary={...f,seq:state.lastSeq+1,at}
    expect(authenticatedV4End({...boundary,sig:await peer.signMessage(endFrameText(boundary))},state,{callId:f.callId,sessionId:f.sessionId,peer:f.from,now,direction:'peer'})).toBe(true)
  }
  const stale={...f,seq:state.lastSeq+1,at:now-V4_CONTROL_AT_PAST_MS-1}
  expect(authenticatedV4End({...stale,sig:await peer.signMessage(endFrameText(stale))},state,{callId:f.callId,sessionId:f.sessionId,peer:f.from,now,direction:'peer'})).toBe(false)
  const future={...f,seq:state.lastSeq+1,at:now+V4_CONTROL_AT_FUTURE_MS+1}
  expect(authenticatedV4End({...future,sig:await peer.signMessage(endFrameText(future))},state,{callId:f.callId,sessionId:f.sessionId,peer:f.from,now,direction:'peer'})).toBe(false)
  expect(authenticatedV4End({...f,seq:state.lastSeq+1,sig:await peer.signMessage(text)},state,{callId:f.callId,sessionId:f.sessionId,peer:f.from,now,direction:'own'})).toBe(false)
  expect(state.lastSeq).toBe(3)
})
test('first ready uses independently signed control sequence and rejects replay',async()=>{
  const peer=new Wallet('0x'+'11'.repeat(32)), now=1796256002000
  const frame={type:'voice_channel_ready_v3' as const,callId:'a'.repeat(32),sessionId:'b'.repeat(32),from:peer.address.toLowerCase(),at:now,seq:1}
  const binding={callId:frame.callId,sessionId:frame.sessionId,peer:frame.from,now,direction:'peer' as const}
  const state={lastSeq:0}
  const signed={...frame,sig:await peer.signMessage(endFrameText(frame))}
  expect(authenticatedV4Control(signed,state,binding)).toBe('voice_channel_ready_v3')
  expect(authenticatedV4Control(signed,state,binding)).toBeNull()
  expect(state.lastSeq).toBe(1)
  expect(authenticatedV4Control(null as unknown as typeof signed,state,binding)).toBeNull()
  const zero={...frame,seq:0}
  expect(authenticatedV4Control({...zero,sig:await peer.signMessage(endFrameText(zero))},{lastSeq:-1},binding)).toBeNull()
})
