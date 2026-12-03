/** @jest-environment node */
import { requestNativeV4Command } from './nativeVoiceV4Handoff'
const generation='d'.repeat(32)

describe('r4 V4 command ACK binding on the iOS bridge',()=>{
  beforeEach(()=>Object.assign(globalThis,{window:new EventTarget()}))
  afterEach(()=>{delete (window as any).CashTreesIOS})
  it('waits for the matching reqId and generation, ignoring an old ACK',async()=>{
    const sent:any[]=[]
    ;(window as any).CashTreesIOS={voiceV4AcceptReceived:(args:any)=>{sent.push(args)}}
    const waiting=requestNativeV4Command('voiceV4AcceptReceived',{callId:'a'.repeat(32),sessionId:'b'.repeat(32),eoa:'0x'+'1'.repeat(40),generation})
    expect(sent).toHaveLength(1)
    const reply=(replyGeneration:string)=>{
      const event=new Event('cashtreesios')
      Object.assign(event,{detail:{type:'ack',reqId:sent[0].reqId,generation:replyGeneration,ok:true,result:{phase:'verified_accept'}}})
      window.dispatchEvent(event)
    }
    reply('e'.repeat(32))
    reply(generation)
    await expect(waiting).resolves.toEqual({ok:true,generation,result:{phase:'verified_accept'}})
  })
  it('fails closed when the host command is missing',async()=>{
    await expect(requestNativeV4Command('voiceV4ResumeAnswer',{generation})).resolves.toEqual({ok:false,error:'not_supported'})
  })
})
