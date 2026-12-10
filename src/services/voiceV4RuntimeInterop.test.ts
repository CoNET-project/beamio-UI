/** @jest-environment node */
import { webcrypto } from 'crypto'
import { ReadableStream, WritableStream, TransformStream } from 'stream/web'
import { EventEmitter } from 'events'
import { readFileSync } from 'fs'
import { createRequire } from 'module'
import { resolve } from 'path'
import vm from 'vm'
import ts from 'typescript'
import { Wallet } from 'ethers'
import { decrypt, readMessage, readPrivateKey, readKey } from 'openpgp'
import { VoiceV4Session } from '../../vendor/conet-chat-sdk/dist/worker/voice-v4-session.js'
import type { VoiceCallV4Config, VoiceV4RuntimeChannel, VoiceV4Terminal } from '../../vendor/conet-chat-sdk/dist/voice-v4-runtime.js'
import type { V4Channel, V4Pay } from '../../vendor/conet-chat-sdk/dist/voice-v4.js'
import type { NodeInfo, VoiceFrame } from '../../vendor/conet-chat-sdk/dist/types.js'
import { aesEncryptV1, aesDecryptV1 } from '../../vendor/conet-chat-sdk/dist/voice-channel-v2.js'
import { voicePayText } from '../../vendor/conet-chat-sdk/dist/voice-v3.js'
import { createBrowserVoiceEphemeralV4 } from './voiceEphemeralV4'
import { createOfferV4, createAcceptV4 } from './voiceV4Flow'
import { buildVoiceV4Listen } from './voiceV4Relay'
import { encryptOpaqueVoiceCommand, wrapArmorToEntryRoute } from '../../vendor/conet-chat-sdk/dist/envelope.js'
import { classifyProtectedV4 } from './voiceV4Inbox'
import { createVoiceCallController } from './voiceCallController'
import { acceptBrowserVoiceTerminal, attachBrowserVoiceController, beginBrowserVoiceCall, bindBrowserVoiceCall, switchBrowserVoiceAccount } from './browserVoiceCallLifecycle'
import { decryptForOwnTemporary } from './voiceV4Flow'
import { browserVoiceEphemeralV4 } from './voiceEphemeralV4'
import { sendMessage, sendVoiceV4Offer, getOwnMailboxRouteArmor } from './chat'
import { startWorkerVoiceListen, stopWorkerVoiceListen } from './chatWorkerBridge'

jest.mock('./chatWorkerBridge',()=>({startWorkerVoiceListen:jest.fn(),stopWorkerVoiceListen:jest.fn(),forgetWorkerVoiceCall:jest.fn()}))
jest.mock('./chat',()=>({sendMessage:jest.fn(),sendVoiceV4Offer:jest.fn(),getOwnMailboxRouteArmor:jest.fn()}))
// D556: the relay key check reads the on-chain table; this offline test answers it as a registered node.
jest.mock('./infraNodeTable',()=>({relayArmorIsInfrastructureNode:async()=>true}))
jest.mock('./callCapabilityRuntime',()=>({getCallCapabilityState:()=> 'browser'}))
jest.mock('@/utils/voiceCallSession',()=>({createVoiceSessionKey:()=>crypto.getRandomValues(new Uint8Array(32))}))

if (!(globalThis as {crypto?:unknown}).crypto) (globalThis as {crypto?:unknown}).crypto=webcrypto
Object.assign(globalThis,{ReadableStream,WritableStream,TransformStream})
const siRoot=resolve(__dirname,'../../../../../CoNET-SI')
const sourcePath=resolve(siRoot,'src/util/voiceForward.ts')
const siRequire=createRequire(resolve(siRoot,'package.json'))
const fixtures=require('../../test/voiceV4Authority.cjs').load('fixtures/test-only-pgp.json') as {keys:Array<{privateKey:string;publicKey:string}>}

function originalSi(){
  const js=ts.transpileModule(readFileSync(sourcePath,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText
  const exports:Record<string,Function>={}
  const requireForSource=(name:string):unknown=>{
    if(name==='./logger')return {logger:()=>{}}
    if(name==='./htmlResponse')return {distorySocket:()=>{},response200Html:(socket:MemorySocket,data:string)=>{socket.answer=JSON.parse(data)}}
    if(name==='./util')return {isLivenessListenSocketStale:()=>false}
    return siRequire(name)
  }
  vm.runInNewContext(js,{exports,require:requireForSource,Buffer,Uint8Array,Date,setTimeout:()=>1,clearTimeout:()=>{},console},{filename:sourcePath})
  return exports
}
class MemorySocket extends EventEmitter {
  answer:Record<string,unknown>|null=null
  destroyed=false
  channelSid?: string
  constructor(private readonly push?:(text:string)=>void){super()}
  write(text:string){this.push?.(text);return true}
  setTimeout(){}
  destroy(){if(!this.destroyed){this.destroyed=true;this.emit('close')}return this}
}

test('two V4 Worker sessions use original SI listen/chunk handlers through route-wrapped HTTP/SSE',async()=>{
  const caller=new Wallet('0x'+'11'.repeat(32)),callee=new Wallet('0x'+'22'.repeat(32))
  const callerStore=createBrowserVoiceEphemeralV4(),calleeStore=createBrowserVoiceEphemeralV4()
  const keys=await Promise.all(fixtures.keys.slice(0,3).map(async f=>{
    const pub=await readKey({armoredKey:f.publicKey})
    // The node domain is the keyID of the encryption subkey (the registry rule), which is what a relayArmor announces.
    return {domain:(await pub.getEncryptionKey()).getKeyID().toHex().toUpperCase(),publicKey:f.publicKey,privateKey:await readPrivateKey({armoredKey:f.privateKey}),si:originalSi()}
  }))
  // R3-P1: the caller announces keys[2] (voice) and keys[0] (video) as its receiving relays, the callee keys[0] and keys[1]; each
  // side announces the public key, and the Worker is handed the keyID label derived from it (the registered node domain).
  const offer=await createOfferV4(caller,callee.address,callerStore,{cv:keys[2].publicKey,cV:keys[0].publicKey})
  const accept=await createAcceptV4(callee,offer,calleeStore,{ev:keys[0].publicKey,eV:keys[1].publicKey})
  const registeredNodes=keys.map(k=>({domain:k.domain,armoredPublicKey:k.publicKey,ip_addr:'127.0.0.1',region:'test',nftNumber:0} as NodeInfo))
  const invalidNodes=['outside.example/collect?', 'ENTRY@OUTSIDE', 'ENTRY:443', 'entrée', 'ENTRY%2f', 'XN--bcher-kva']
    .map(domain => ({ ...registeredNodes[0], domain }))
  const nodes=[...invalidNodes, ...registeredNodes]
  // P1′: every side signs its own listen pay; the payer is that side's own EOA.
  const selfPay=async(role:V4Pay['role'],ch:V4Channel,signer:Wallet,expiresAt:number):Promise<V4Pay>=>{
    const f={role,temp:ch.temp,notAfter:Math.floor(expiresAt/1000),maxBytes:0,maxSeconds:0}
    return {...f,sig:await signer.signMessage(voicePayText(f.temp,f.notAfter,f.maxBytes,f.maxSeconds))}
  }
  const withListens=async(ch:V4Channel,role:V4Pay['role'],signer:Wallet,store:ReturnType<typeof createBrowserVoiceEphemeralV4>,relay:string):Promise<VoiceV4RuntimeChannel>=>{
    const listens:VoiceV4RuntimeChannel['listens']={}
    const pay=await selfPay(role,ch,signer,offer.expiresAt)
    for(const k of keys)listens[k.domain]=await buildVoiceV4Listen(ch,pay,signer.address.toLowerCase(),k.domain,store)
    return {...ch,relay,listens}
  }
  const uiA=webcrypto.getRandomValues(new Uint8Array(32)),uiB=webcrypto.getRandomValues(new Uint8Array(32))
  const b64=(v:Uint8Array)=>Buffer.from(v).toString('base64')
  const callerCfg:VoiceCallV4Config={v:4,callId:offer.callId,sessionId:offer.sessionId,setupDeadline:Date.now()+60_000,role:'caller',self:offer.from,peer:accept.from,uiKey:b64(uiA),
    own:{voice:await withListens(offer.cv,'cv',caller,callerStore,keys[2].domain),video:await withListens(offer.cV,'cV',caller,callerStore,keys[0].domain)},
    remote:{voice:{...accept.ev,relay:keys[0].domain},video:{...accept.eV,relay:keys[1].domain}},avoidRoutes:[]}
  const calleeCfg:VoiceCallV4Config={v:4,callId:offer.callId,sessionId:offer.sessionId,setupDeadline:Date.now()+60_000,role:'callee',self:accept.from,peer:offer.from,uiKey:b64(uiB),
    own:{voice:await withListens(accept.ev,'ev',callee,calleeStore,keys[0].domain),video:await withListens(accept.eV,'eV',callee,calleeStore,keys[1].domain)},
    remote:{voice:{...offer.cv,relay:keys[2].domain},video:{...offer.cV,relay:keys[0].domain}},avoidRoutes:[]}
  const testInner=await encryptOpaqueVoiceCommand(callerCfg.own.voice.listens[keys[0].domain],keys[0].publicKey)
  expect(await wrapArmorToEntryRoute(testInner,keys[1].publicKey)).toContain('BEGIN PGP MESSAGE')
  const receivedA:VoiceFrame[]=[],receivedB:VoiceFrame[]=[]
  const originalFetch=globalThis.fetch
  const sockets:MemorySocket[]=[]
  const trace:string[]=[]
  const hungEndPosts: AbortSignal[] = []
  let holdEndDelivery = false
  let redirectNext: 'sse' | 'post' | null = null
  const refusedRedirects: string[] = []
  const requests: Array<{url: string; redirect: RequestRedirect | undefined}> = []
  const jsonResponse=(body:unknown)=>({ok:true,status:200,body:null,text:async()=>JSON.stringify(body)}) as Response
  const streamResponse=(body:ReadableStream<Uint8Array>)=>({ok:true,status:200,body}) as Response
  globalThis.fetch=(async(input:RequestInfo|URL,init?:RequestInit):Promise<Response>=>{
    requests.push({url: String(input), redirect: init?.redirect})
    const domain=String(input).match(/^https:\/\/([a-f0-9]+)\.conet\.network\/post$/)?.[1]
    const entry=keys.find(k=>k.domain.toLowerCase()===domain)
    if(!entry||!init?.body)throw new Error('unapproved_test_url')
    const kind = (init.headers as Record<string,string>).Accept === 'text/event-stream' ? 'sse' : 'post'
    if (redirectNext === kind) {
      redirectNext = null
      refusedRedirects.push(kind)
      if (init.redirect !== 'error') throw new Error('redirect_mode_not_enforced')
      throw new TypeError('redirect disallowed')
    }
    trace.push(`entry:${domain}`)
    const outer=JSON.parse(String(init.body)) as {data:string}
    const decryptWith=async(armor:string,key:typeof entry.privateKey)=>{
      const result=await decrypt({message:await readMessage({armoredMessage:armor}),decryptionKeys:key,format:'binary'})
      return result.data as Uint8Array
    }
    const inner=new TextDecoder().decode(await decryptWith(outer.data,entry.privateKey))
    trace.push('outer_open')
    for(const relay of keys){
      let payload:string|Uint8Array
      try {payload=await decryptWith(inner,relay.privateKey)} catch {continue}
      trace.push(`inner_open:${relay.domain}`)
      trace.push(`payload:${typeof payload}:${payload instanceof Uint8Array?payload[0]:payload.charCodeAt(0)}`)
      if(payload instanceof Uint8Array && payload[0]!==67)payload=Buffer.from(new TextDecoder().decode(payload),'base64').toString('utf8')
      if(typeof payload==='string'){
        const command=JSON.parse(payload) as Record<string,unknown>
        if(command.command==='voice_unlisten'){
          // Real relay answer (CoNET-SI voiceForward.ts:290–297): handleVoiceUnlisten replies {ok:true, sessionId} via response200Html.
          // The ack socket stays out of `sockets`, so the listen-socket count at :287–288 is unchanged.
          const ack=new MemorySocket()
          relay.si.handleVoiceUnlisten(ack,command)
          trace.push(`unlisten_ack:${String(ack.answer?.ok)}`)
          return jsonResponse(ack.answer)
        }
        if(command.command!=='voice_listen')throw new Error('unexpected_command')
        let streamController:ReadableStreamDefaultController<Uint8Array>|null=null
        const stream=new ReadableStream<Uint8Array>({start(c){streamController=c}})
        const socket=new MemorySocket(text=>{
          const s=text.startsWith('HTTP/1.1')?text.slice(text.indexOf('\r\n\r\n')+4):text
          if(s)streamController?.enqueue(new TextEncoder().encode(s))
        })
        socket.channelSid=String(command.sessionId)
        socket.once('close',()=>{ try {streamController?.close()} catch { /* already cancelled */ } })
        sockets.push(socket)
        init.signal?.addEventListener('abort',()=>socket.destroy(),{once:true})
        await relay.si.handleVoiceListen(socket,command,new Wallet('0x'+'77'.repeat(32)),relay.domain)
        if(socket.answer){trace.push(`listen_refused:${String(socket.answer.error)}`);return jsonResponse(socket.answer)}
        trace.push('listen_ready')
        return streamResponse(stream)
      }
      if (holdEndDelivery && init.signal) {
        const signal = init.signal
        hungEndPosts.push(signal)
        return new Promise((_, reject) => {
          signal.addEventListener('abort', () => reject(new Error('relay timeout')), { once: true })
        })
      }
      const socket=new MemorySocket();sockets.push(socket)
      relay.si.handleVoiceChunk(socket,payload)
      trace.push(`chunk:${String(socket.answer?.ok)}:${String(socket.answer?.error)}`)
      return jsonResponse(socket.answer)
    }
    throw new Error('unroutable_inner')
  }) as typeof fetch
  const terminals: VoiceV4Terminal[] = []
  const stopOffRoute = jest.fn()
  const closedOffRoute = jest.fn()
  const calleeGeneration = {eoa: accept.from, callId: offer.callId, sessionId: offer.sessionId, generation: accept.ev.sid}
  const offRouteCall = beginBrowserVoiceCall(accept.from, {stop: stopOffRoute, close: closedOffRoute})!
  expect(bindBrowserVoiceCall(offRouteCall, calleeGeneration)).toBe(true)
  const a=new VoiceV4Session(callerCfg,nodes,caller.address, s=>caller.signMessage(s), f=>receivedA.push(f))
  const b=new VoiceV4Session(calleeCfg,nodes,callee.address, s=>callee.signMessage(s), f=>receivedB.push(f), event => {
    terminals.push(event)
    acceptBrowserVoiceTerminal(event)
  })
  const endOffRoute = jest.fn(async (notifyPeer: boolean) => {
    expect(stopOffRoute).toHaveBeenCalledTimes(1)
    await b.stop(notifyPeer)
    await Promise.all([accept.ev.sid, accept.eV.sid].map(sid => calleeStore.forget({sid})))
  })
  expect(attachBrowserVoiceController(offRouteCall, {end: endOffRoute})).toBe(true)
  try {
    expect(() => new VoiceV4Session(callerCfg, [registeredNodes[0], ...invalidNodes],
      caller.address, s => caller.signMessage(s), () => {})).toThrow('no_v4_relay_or_entry')
    expect(requests).toEqual([])
    const [readyA,readyB]=await Promise.all([a.start(),b.start()])
    expect({readyA,readyB,trace:trace.slice(-8)}).toMatchObject({readyA:true,readyB:true})
    // B6 §5: start() returns once the own listens are up; media waits for both sessions to be active.
    for(let i=0;i<400&&!((a as unknown as {active:boolean}).active&&(b as unknown as {active:boolean}).active);i++)await new Promise(r=>setTimeout(r,10))
    const frame=async(cfg:VoiceCallV4Config,key:Uint8Array,data:number[],mediaKind?:'video')=>({callId:cfg.callId,
      payload:await aesEncryptV1(key,new Uint8Array(data)),...(mediaKind?{mediaKind}:{})})
    expect(await a.send(await frame(callerCfg,uiA,[1,0,2]))).toBe(true)
    expect(await b.send(await frame(calleeCfg,uiB,[3,0,4]))).toBe(true)
    expect(await a.send(await frame(callerCfg,uiA,[5,0,6],'video'))).toBe(true)
    expect(await b.send(await frame(calleeCfg,uiB,[7,0,8],'video'))).toBe(true)
    for(let i=0;i<100&&(receivedA.length<2||receivedB.length<2);i++)await new Promise(r=>setTimeout(r,10))
    expect(await aesDecryptV1(uiA,receivedA[0].payload)).toEqual(new Uint8Array([3,0,4]))
    expect(await aesDecryptV1(uiB,receivedB[0].payload)).toEqual(new Uint8Array([1,0,2]))
    expect(await aesDecryptV1(uiA,receivedA[1].payload)).toEqual(new Uint8Array([7,0,8]))
    expect(await aesDecryptV1(uiB,receivedB[1].payload)).toEqual(new Uint8Array([5,0,6]))
    const audioListen = sockets.find(socket => socket.channelSid === callerCfg.own.voice.sid)
    const videoListen = sockets.find(socket => socket.channelSid === callerCfg.own.video.sid)
    expect(audioListen).toBeDefined()
    audioListen!.destroy()
    for (let i = 0; i < 50 && (a as unknown as {own:{voice:{ready:boolean}}}).own.voice.ready; i++) {
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    redirectNext = 'sse'
    expect(await a.reconnect(callerCfg)).toBe(true)
    expect(videoListen?.destroyed).toBe(false)
    redirectNext = 'post'
    expect(await a.send(await frame(callerCfg,uiA,[15,0,16]))).toBe(true)
    expect(refusedRedirects).toEqual(['sse', 'post'])
    for(let i=0;i<100&&receivedB.length<3;i++)await new Promise(r=>setTimeout(r,10))
    expect(await aesDecryptV1(uiB,receivedB[2].payload)).toEqual(new Uint8Array([15,0,16]))
    await a.stop(true)
    for (let i=0; i<100 && calleeStore.get(accept.ev.sid); i++) await new Promise(r=>setTimeout(r,10))
    expect(terminals).toEqual([{...calleeGeneration, cause:'authenticated_peer_end'}])
    expect(stopOffRoute).toHaveBeenCalledTimes(1)
    expect(closedOffRoute).toHaveBeenCalledTimes(1)
    expect(endOffRoute).toHaveBeenCalledWith(false)
    expect(calleeStore.get(accept.ev.sid)).toBeNull()
    expect(calleeStore.get(accept.eV.sid)).toBeNull()
    expect(callerStore.get(offer.cv.sid)).not.toBeNull()
    expect(await b.send(await frame(calleeCfg,uiB,[9]))).toBe(false)
    expect(receivedA).toHaveLength(2)
    expect(receivedB).toHaveLength(3)

    // Two independent PWA controller instances now exercise offer, protected accept,
    // Worker opening and bidirectional media against the same original SI handlers.
    sockets.forEach(s=>s.destroy())
    jest.mocked(getOwnMailboxRouteArmor).mockReturnValue(fixtures.keys[3].publicKey)
    const messages:string[]=[]
    jest.mocked(sendVoiceV4Offer).mockImplementation(async offer=>{messages.push(JSON.stringify(offer));return true})
    jest.mocked(sendMessage).mockImplementation(async(_peer,text)=>{messages.push(String(text));return true})
    const sessions=new Map<string,VoiceV4Session>()
    const ctlFrames:Record<string,VoiceFrame[]>={caller:[],callee:[]}
    jest.mocked(startWorkerVoiceListen).mockImplementation(async(sid,cfg)=>{
      if(!cfg || !('v' in cfg))return false
      // D546: mirrors gossip-core: a full config for a pending caller pre-listen attaches to its open session.
      const pending=sessions.get(sid)
      if(pending && pending.awaitingRemote) return pending.attach(cfg)
      for (const channel of [cfg.own.voice, cfg.own.video]) {
        // R3-P1: only the relay the channel announced gets a listen.
        expect(Object.keys(channel.listens)).toEqual([channel.relay])
      }
      const wallet=cfg.role==='caller'?caller:callee
      const session=new VoiceV4Session(cfg,nodes,wallet.address,s=>wallet.signMessage(s),f=>ctlFrames[cfg.role].push(f), acceptBrowserVoiceTerminal)
      sessions.set(sid,session)
      return session.start()
    })
    jest.mocked(stopWorkerVoiceListen).mockImplementation(async(sid,notify=true)=>{
      await sessions.get(sid)?.stop(notify)
      return true
    })
    const callerCtl=createVoiceCallController({privateKey:caller.privateKey,localCallId:caller.address,peerEoa:callee.address,
      peerPgp:fixtures.keys[3].publicKey,peerRoute:fixtures.keys[3].publicKey,allNodes:nodes as never})
    const stopLost = jest.fn()
    const closeLost = jest.fn()
    const lostLease = beginBrowserVoiceCall(accept.from, {stop: stopLost, close: closeLost})!
    const calleeCtl=createVoiceCallController({privateKey:callee.privateKey,localCallId:callee.address,peerEoa:caller.address,
      peerPgp:fixtures.keys[3].publicKey,peerRoute:fixtures.keys[3].publicKey,allNodes:nodes as never,
      bindBrowserCall: id => bindBrowserVoiceCall(lostLease, id)})
    expect(attachBrowserVoiceController(lostLease, calleeCtl)).toBe(true)
    const withoutRelays = createVoiceCallController({privateKey:caller.privateKey,localCallId:caller.address,peerEoa:callee.address,
      peerPgp:fixtures.keys[3].publicKey,peerRoute:fixtures.keys[3].publicKey,allNodes:[registeredNodes[0], ...invalidNodes] as never})
    expect(await withoutRelays.startOutgoing()).toBeNull()
    expect(sendVoiceV4Offer).not.toHaveBeenCalled()
    const out=await callerCtl.startOutgoing()
    expect(out).not.toBeNull()
    expect(sendVoiceV4Offer).toHaveBeenCalledTimes(1)
    expect(jest.mocked(sendVoiceV4Offer).mock.calls[0][4]).toEqual(registeredNodes)
    expect(sendMessage).not.toHaveBeenCalled()
    const incoming=calleeCtl.acceptIncoming(out!.signal)
    for(let i=0;i<100&&messages.length<2;i++)await new Promise(r=>setTimeout(r,10))
    expect(messages).toHaveLength(2)
    const openedText=await decryptForOwnTemporary(browserVoiceEphemeralV4,
      [(out!.signal as never as {cv:V4Channel}).cv,(out!.signal as never as {cV:V4Channel}).cV],messages[1])
    expect(openedText).toBeTruthy()
    const accepted=JSON.parse(openedText!)
    const [callerOpen,calleeOpen]=await Promise.all([callerCtl.applyAccept(accepted),incoming])
    expect(callerOpen).toMatchObject({sessionId:(out!.signal as never as {cv:V4Channel}).cv.sid})
    expect(calleeOpen).toMatchObject({sessionId:accepted.ev.sid,peerSessionId:(out!.signal as never as {cv:V4Channel}).cv.sid})
    const ctlFrame=async(key:Uint8Array,data:number[])=>({callId:out!.callId,payload:await aesEncryptV1(key,new Uint8Array(data))})
    // B6 §5: start() returns once the own listens are up; control waits for both sessions to be active.
    const activeNow=(id:string)=>(sessions.get(id) as unknown as {active?:boolean}|undefined)?.active===true
    for(let i=0;i<400&&!(activeNow(callerOpen!.sessionId)&&activeNow(calleeOpen!.sessionId));i++)await new Promise(r=>setTimeout(r,10))
    expect(await sessions.get(callerOpen!.sessionId)!.send(await ctlFrame(callerCtl.activeSessionKey!,[11,0,12]))).toBe(true)
    expect(await sessions.get(calleeOpen!.sessionId)!.send(await ctlFrame(calleeCtl.activeSessionKey!,[13,0,14]))).toBe(true)
    for(let i=0;i<100&&(!ctlFrames.caller.length||!ctlFrames.callee.length);i++)await new Promise(r=>setTimeout(r,10))
    expect(await aesDecryptV1(callerCtl.activeSessionKey!,ctlFrames.caller[0].payload)).toEqual(new Uint8Array([13,0,14]))
    expect(await aesDecryptV1(calleeCtl.activeSessionKey!,ctlFrames.callee[0].payload)).toEqual(new Uint8Array([11,0,12]))
    holdEndDelivery = true
    const callerSession = sessions.get(callerOpen!.sessionId)!
    const callListenSockets = sockets.filter(socket => !socket.destroyed && socket.answer === null)
    expect(callListenSockets).toHaveLength(4)
    const stopping = callerCtl.end(true)
    expect(callListenSockets.filter(socket => socket.destroyed)).toHaveLength(2)
    expect(await callerSession.send({callId:out!.callId,payload:'unused'})).toBe(false)
    await callerCtl.end(true)
    for (let i=0; i<100 && hungEndPosts.length<2; i++) await new Promise(r=>setTimeout(r,10))
    expect(hungEndPosts).toHaveLength(2)
    const callerChannel = (out!.signal as unknown as {cv:V4Channel}).cv
    expect(await browserVoiceEphemeralV4.get(callerChannel.sid)).toBeNull()
    expect(await classifyProtectedV4(messages[1],callee.address.toLowerCase(),caller.address.toLowerCase()))
      .toEqual({kind:'retired'})
    expect(await browserVoiceEphemeralV4.get(accepted.ev.sid)).not.toBeNull()
    await stopping
    expect(hungEndPosts.every(signal => signal.aborted)).toBe(true)
    const clock = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 26_000)
    try {
      for (let i=0; i<100 && !stopLost.mock.calls.length; i++) await new Promise(r=>setTimeout(r,20))
      expect(stopLost).toHaveBeenCalledTimes(1)
      expect(closeLost).toHaveBeenCalledWith(expect.objectContaining({cause:'connection_lost', notifyPeer:false}))
      expect(stopWorkerVoiceListen).toHaveBeenCalledWith(accepted.ev.sid, false)
      expect(browserVoiceEphemeralV4.get(accepted.ev.sid)).toBeNull()
      expect(browserVoiceEphemeralV4.get(accepted.eV.sid)).toBeNull()
      expect(hungEndPosts).toHaveLength(2)
    } finally { clock.mockRestore() }
    const allowedUrls = new Set(registeredNodes.map(node => 'https://' + node.domain.toLowerCase() + '.conet.network/post'))
    expect(requests.length).toBeGreaterThan(20)
    expect(requests.every(request => request.redirect === 'error' && allowedUrls.has(request.url))).toBe(true)
  }finally{
    switchBrowserVoiceAccount('')
    await a.stop(false);await b.stop(false)
    sockets.forEach(s=>s.destroy())
    globalThis.fetch=originalFetch
  }
},90_000)
