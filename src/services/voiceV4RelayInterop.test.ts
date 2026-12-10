/** @jest-environment node */
import { webcrypto } from 'crypto'
import { EventEmitter } from 'events'
import { readFileSync } from 'fs'
import { createRequire } from 'module'
import { resolve } from 'path'
import vm from 'vm'
import net, { type Socket } from 'net'
import http, { type IncomingMessage } from 'http'
import ts from 'typescript'
import { Wallet } from 'ethers'
import { createBrowserVoiceEphemeralV4 } from './voiceEphemeralV4'
import { createOfferV4, createAcceptV4 } from './voiceV4Flow'
import { sealV4Media } from './voiceV4Media'
import { openVoiceV4Blob } from '../../vendor/conet-chat-sdk/dist/voice-v4-media.js'
import { buildVoiceV4Listen } from './voiceV4Relay'
import { voicePayText } from '../../vendor/conet-chat-sdk/dist/voice-v3.js'
import { TEST_RELAY_ARMORS as RELAYS } from '@/services/__fixtures__/voiceRelayKeys'

if (!(globalThis as {crypto?:unknown}).crypto) (globalThis as {crypto?:unknown}).crypto=webcrypto
const siRoot=resolve(__dirname,'../../../../../CoNET-SI')
const sourcePath=resolve(siRoot,'src/util/voiceForward.ts')
const siRequire=createRequire(resolve(siRoot,'package.json'))
const fixedNow=1796256002000
class MemorySocket extends EventEmitter {
  writes:string[]=[]
  responses:Record<string,unknown>[]=[]
  destroyed=false
  write(s:string){this.writes.push(s);return true}
  setTimeout(){}
  destroy(){this.destroyed=true;this.emit('close');return this}
}
function originalSi(){
  const source=readFileSync(sourcePath,'utf8')
  const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText
  const exports:Record<string,Function>={}
  const requireForSource=(name:string):unknown=>{
    if(name==='./logger')return {logger:()=>{}}
    if(name==='./htmlResponse')return {distorySocket:()=>{},response200Html:(socket:MemorySocket|Socket,data:string)=>{
      if(socket instanceof MemorySocket)socket.responses.push(JSON.parse(data))
      else socket.end(`HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(data)}\r\nConnection: close\r\n\r\n${data}`)
    }}
    if(name==='./util')return {isLivenessListenSocketStale:()=>false}
    return siRequire(name)
  }
  vm.runInNewContext(js,{exports,require:requireForSource,Buffer,Uint8Array,Date:class extends Date{static now(){return fixedNow}},setTimeout:()=>1,clearTimeout:()=>{},console},{filename:sourcePath})
  return exports
}

// P1′: each side signs its own listen pay (payer = that side's own EOA); the accept carries none.
async function selfPay(role:'cv'|'cV'|'ev'|'eV',ch:{temp:string},signer:Wallet,expiresAt:number){
  const f={role,temp:ch.temp,notAfter:Math.floor(expiresAt/1000),maxBytes:0,maxSeconds:0}
  return {...f,sig:await signer.signMessage(voicePayText(f.temp,f.notAfter,f.maxBytes,f.maxSeconds))}
}

test('original SI functions forward both PWA peers over four v:3 listen and CVC2 SSE channels',async()=>{
  const si=originalSi()
  const caller=new Wallet('0x'+'11'.repeat(32)),callee=new Wallet('0x'+'22'.repeat(32))
  const callerStore=createBrowserVoiceEphemeralV4(),calleeStore=createBrowserVoiceEphemeralV4()
  const offer=await createOfferV4(caller,callee.address,callerStore,{cv:RELAYS[0],cV:RELAYS[1]},fixedNow-1000)
  const accept=await createAcceptV4(callee,offer,calleeStore,{ev:RELAYS[2],eV:RELAYS[3]},fixedNow)
  const relayKeyId='ABCDEF1234567890',nodeWallet=new Wallet('0x'+'77'.repeat(32))
  const channels={cv:offer.cv,cV:offer.cV,ev:accept.ev,eV:accept.eV}
  const listeners:Record<string,MemorySocket>={}
  for(const role of ['cv','cV','ev','eV'] as const){
    const ch=channels[role], signer=role.startsWith('c')?caller:callee
    const pay=await selfPay(role,ch,signer,offer.expiresAt)
    const store=role.startsWith('c')?callerStore:calleeStore
    const command=await buildVoiceV4Listen(ch,pay,signer.address.toLowerCase(),relayKeyId,store,fixedNow)
    expect(command?.v).toBe(3)
    expect(command?.pay).toEqual({...pay,payer:signer.address.toLowerCase()})
    expect(si.verifyVoiceListenV3(command,relayKeyId).ok).toBe(true)
    const socket=new MemorySocket()
    await si.handleVoiceListen(socket,command,nodeWallet,relayKeyId)
    const readyLine=socket.writes.join('').match(/data: (\{[^\r]+\})\r\n\r\n/)
    expect(readyLine).not.toBeNull()
    const ready=JSON.parse(readyLine![1])
    expect(ready).toMatchObject({type:'voice_ready',ok:true,listen:3,v:2,sessionId:ch.sid})
    listeners[role]=socket
  }
  for(const [role,origin,kind,data] of [
    ['ev','caller',0,[1,0,2]],['eV','caller',1,[3,0]],
    ['cv','callee',0,[4,0,5]],['cV','callee',1,[6,0]],
  ] as const){
    const ch=channels[role]
    const rawKey=Uint8Array.from(Buffer.from(ch.key,'base64'))
    const literal=await sealV4Media({sid:ch.sid,key:rawKey,wk:Uint8Array.from(Buffer.from(ch.wk,'base64')),kind,role:origin==='caller'?0:1,seq:0,captureMs:fixedNow,frameId:1,data:new Uint8Array(data)})
    const post=new MemorySocket()
    si.handleVoiceChunk(post,Buffer.from(literal))
    expect(post.responses.at(-1)?.ok).toBe(true)
    const frames=listeners[role].writes.join('').match(/data: (\{[^\r]+\})\r\n\r\n/g) || []
    const frame=JSON.parse(frames.at(-1)!.slice(6))
    expect(frame.t).toBe('c')
    const received=await openVoiceV4Blob(Uint8Array.from(Buffer.from(frame.d,'base64')),rawKey,ch.sid)
    expect(received.data).toEqual(new Uint8Array(data))
    expect(received.kind).toBe(kind)
    expect(received.role).toBe(origin==='caller'?0:1)
  }
})

test('loopback HTTP/SSE passes original SI four-channel PWA media in both directions',async()=>{
  const si=originalSi()
  const caller=new Wallet('0x'+'11'.repeat(32)),callee=new Wallet('0x'+'22'.repeat(32))
  const callerStore=createBrowserVoiceEphemeralV4(),calleeStore=createBrowserVoiceEphemeralV4()
  const offer=await createOfferV4(caller,callee.address,callerStore,{cv:RELAYS[0],cV:RELAYS[1]},fixedNow-1000)
  const accept=await createAcceptV4(callee,offer,calleeStore,{ev:RELAYS[2],eV:RELAYS[3]},fixedNow)
  const relayKeyId='ABCDEF1234567890',nodeWallet=new Wallet('0x'+'77'.repeat(32))
  const channels={cv:offer.cv,cV:offer.cV,ev:accept.ev,eV:accept.eV}
  const sockets=new Set<Socket>()
  const server=net.createServer(socket=>{
    sockets.add(socket);socket.on('close',()=>sockets.delete(socket))
    let request=Buffer.alloc(0)
    socket.on('data',chunk=>{
      request=Buffer.concat([request,chunk])
      const split=request.indexOf('\r\n\r\n')
      if(split<0)return
      const head=request.subarray(0,split).toString('utf8')
      const length=Number(head.match(/content-length:\s*(\d+)/i)?.[1]||0)
      if(request.length<split+4+length)return
      socket.removeAllListeners('data')
      const body=request.subarray(split+4,split+4+length)
      const respond=(data:string)=>{
        const text=Buffer.from(data)
        socket.end(`HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${text.length}\r\nConnection: close\r\n\r\n${data}`)
      }
      try{
        if(head.startsWith('POST /listen ')){
          const command=JSON.parse(body.toString('utf8'))
          // The real SI function writes HTTP/SSE bytes to this socket.
          void si.handleVoiceListen(socket,command,nodeWallet,relayKeyId)
        }else if(head.startsWith('POST /chunk ')){
          const literal=Buffer.from(body.toString('utf8'),'hex')
          // Original handler's response200Html is supplied by the VM adapter below.
          si.handleVoiceChunk(socket,literal)
        }else respond(JSON.stringify({ok:false,error:'bad_test_route'}))
      }catch{respond(JSON.stringify({ok:false,error:'test_handler_failed'}))}
    })
  })
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve))
  const address=server.address()
  if(!address||typeof address==='string')throw new Error('bad_loopback_address')
  const base=`http://127.0.0.1:${address.port}`
  const streams:Record<string,{response:IncomingMessage;iterator:AsyncIterator<Buffer>;buffer:string}>={}
  const post=(route:string,body:string):Promise<IncomingMessage>=>new Promise((resolve,reject)=>{
    const req=http.request(`${base}${route}`,{method:'POST',headers:{'Content-Type':'application/json','Content-Length':Buffer.byteLength(body)}},resolve)
    req.on('error',reject);req.end(body)
  })
  const readJson=async(response:IncomingMessage):Promise<Record<string,unknown>>=>{
    let text='';for await(const chunk of response)text+=chunk.toString('utf8')
    return JSON.parse(text)
  }
  const readWithTimeout=async(iterator:AsyncIterator<Buffer>):Promise<IteratorResult<Buffer>>=>{
    let timer:ReturnType<typeof setTimeout>|undefined
    try{return await Promise.race([
      iterator.next(),
      new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error('sse_timeout')),5000)}),
    ])}finally{if(timer)clearTimeout(timer)}
  }
  const next=async(role:string):Promise<Record<string,unknown>>=>{
    const stream=streams[role]
    for(;;){
      const cut=stream.buffer.indexOf('\r\n\r\n')
      if(cut>=0){
        const block=stream.buffer.slice(0,cut)
        stream.buffer=stream.buffer.slice(cut+4)
        const match=block.match(/data: (\{[^\r]+\})/)
        if(match)return JSON.parse(match[1])
      }
      const read=await readWithTimeout(stream.iterator)
      if(read.done)throw new Error('sse_closed')
      stream.buffer+=read.value.toString('utf8')
    }
  }
  try{
    for(const role of ['cv','cV','ev','eV'] as const){
      const ch=channels[role],signer=role.startsWith('c')?caller:callee
      const pay=await selfPay(role,ch,signer,offer.expiresAt)
      const store=role.startsWith('c')?callerStore:calleeStore
      const command=await buildVoiceV4Listen(ch,pay,signer.address.toLowerCase(),relayKeyId,store,fixedNow)
      const response=await post('/listen',JSON.stringify(command))
      expect(response.statusCode).toBe(200)
      streams[role]={response,iterator:response[Symbol.asyncIterator]() as AsyncIterator<Buffer>,buffer:''}
      expect(await next(role)).toMatchObject({type:'voice_ready',ok:true,v:2,listen:3,sessionId:ch.sid})
    }
    for(const [role,origin,kind,payload] of [
      ['ev','caller',0,[1,0,2]],['eV','caller',1,[3,0]],
      ['cv','callee',0,[4,0,5]],['cV','callee',1,[6,0]],
    ] as const){
      const ch=channels[role],rawKey=Uint8Array.from(Buffer.from(ch.key,'base64'))
      const literal=await sealV4Media({sid:ch.sid,key:rawKey,wk:Uint8Array.from(Buffer.from(ch.wk,'base64')),kind,role:origin==='caller'?0:1,seq:0,captureMs:fixedNow,frameId:1,data:new Uint8Array(payload)})
      const response=await post('/chunk',Buffer.from(literal).toString('hex'))
      expect(await readJson(response)).toMatchObject({ok:true})
      const frame=await next(role)
      expect(frame.t).toBe('c')
      const opened=await openVoiceV4Blob(Uint8Array.from(Buffer.from(String(frame.d),'base64')),rawKey,ch.sid)
      expect(opened.data).toEqual(new Uint8Array(payload))
      expect(opened.kind).toBe(kind)
      expect(opened.role).toBe(origin==='caller'?0:1)
    }
  }finally{
    Object.values(streams).forEach(s=>s.response.destroy())
    sockets.forEach(s=>s.destroy())
    await new Promise<void>(resolve=>server.close(()=>resolve()))
    for(const ch of Object.values(channels))await (ch===offer.cv||ch===offer.cV?callerStore:calleeStore).forget({sid:ch.sid})
  }
},30000)
