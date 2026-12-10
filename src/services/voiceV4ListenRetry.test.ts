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
import type { VoiceCallV4Config, VoiceV4RuntimeChannel } from '../../vendor/conet-chat-sdk/dist/voice-v4-runtime.js'
import type { V4Channel, V4Pay } from '../../vendor/conet-chat-sdk/dist/voice-v4.js'
import type { NodeInfo } from '../../vendor/conet-chat-sdk/dist/types.js'
import { encryptOpaqueVoiceCommand } from '../../vendor/conet-chat-sdk/dist/envelope.js'
import { createBrowserVoiceEphemeralV4 } from './voiceEphemeralV4'
import { createOfferV4, createAcceptV4 } from './voiceV4Flow'
import { voicePayText } from '../../vendor/conet-chat-sdk/dist/voice-v3.js'
import { buildVoiceV4Listen } from './voiceV4Relay'

jest.mock('./chatWorkerBridge',()=>({startWorkerVoiceListen:jest.fn(),stopWorkerVoiceListen:jest.fn(),forgetWorkerVoiceCall:jest.fn()}))
jest.mock('./chat',()=>({sendMessage:jest.fn(),sendVoiceV4Offer:jest.fn(),getOwnMailboxRouteArmor:jest.fn()}))
jest.mock('./callCapabilityRuntime',()=>({getCallCapabilityState:()=> 'browser'}))
jest.mock('@/utils/voiceCallSession',()=>({createVoiceSessionKey:()=>crypto.getRandomValues(new Uint8Array(32))}))

if (!(globalThis as {crypto?:unknown}).crypto) (globalThis as {crypto?:unknown}).crypto=webcrypto
Object.assign(globalThis,{ReadableStream,WritableStream,TransformStream})

// The real CoNET-SI voiceForward.ts runs in a VM, so the relay answers (session_conflict, pool_full, unlisten) are the SI's own.
const siRoot=resolve(__dirname,'../../../../../CoNET-SI')
const sourcePath=resolve(siRoot,'src/util/voiceForward.ts')
const siRequire=createRequire(resolve(siRoot,'package.json'))
const fixtures=require('../../test/voiceV4Authority.cjs').load('fixtures/test-only-pgp.json') as {keys:Array<{privateKey:string;publicKey:string}>}

type PrivateKey = Awaited<ReturnType<typeof readPrivateKey>>
type SiExports = {
  handleVoiceListen: (socket: MemorySocket, command: Record<string, unknown>, wallet: Wallet, relayKeyId: string) => Promise<void>
  handleVoiceUnlisten: (socket: MemorySocket, command: Record<string, unknown>) => void
}
type Scope = ReturnType<typeof scopeFor>
type Internals = {
  own: Record<'voice' | 'video', { ready: boolean }>
  setupTimer: ReturnType<typeof setTimeout> | null
  routeSnapshot: unknown
  open(which: 'voice' | 'video', scope: Scope): Promise<boolean>
  post(inner: string, relay: NodeInfo, scope: Scope, snapshot: unknown): Promise<string>
  unlisten(which: 'voice' | 'video', relay: NodeInfo, entry: NodeInfo, scope: Scope, snapshot: unknown): Promise<boolean>
}

let siJs: string | null = null
function originalSi(): SiExports {
  siJs ??= ts.transpileModule(readFileSync(sourcePath,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText
  const exports:Record<string,unknown>={}
  const requireForSource=(name:string):unknown=>{
    if(name==='./logger')return {logger:()=>{}}
    if(name==='./htmlResponse')return {distorySocket:()=>{},response200Html:(socket:MemorySocket,data:string)=>{socket.answer=JSON.parse(data)}}
    if(name==='./util')return {isLivenessListenSocketStale:()=>false}
    return siRequire(name)
  }
  vm.runInNewContext(siJs,{exports,require:requireForSource,Buffer,Uint8Array,Date,setTimeout:()=>1,clearTimeout:()=>{},console},{filename:sourcePath})
  return exports as unknown as SiExports
}

class MemorySocket extends EventEmitter {
  answer:Record<string,unknown>|null=null
  destroyed=false
  constructor(private readonly push?:(text:string)=>void){super()}
  write(text:string){this.push?.(text);return true}
  setTimeout(){}
  destroy(){if(!this.destroyed){this.destroyed=true;this.emit('close')}return this}
}

type Fixture = {
  callee: Wallet
  calleeCfg: VoiceCallV4Config
  nodes: NodeInfo[]
  keys: Array<{domain:string;publicKey:string;privateKey:PrivateKey}>
}

/** Built per test: the listen commands carry a timestamp that the relay accepts for 60 s only. */
async function buildFixture(): Promise<Fixture> {
  const caller=new Wallet('0x'+'11'.repeat(32)),callee=new Wallet('0x'+'22'.repeat(32))
  const callerStore=createBrowserVoiceEphemeralV4(),calleeStore=createBrowserVoiceEphemeralV4()
  const keys=await Promise.all(fixtures.keys.slice(0,3).map(async f=>{
    const pub=await readKey({armoredKey:f.publicKey})
    return {domain:pub.getKeyIDs()[0].toHex().toUpperCase(),publicKey:f.publicKey,privateKey:await readPrivateKey({armoredKey:f.privateKey})}
  }))
  // R3-P1: the offer announces the caller's relays (keys[2], keys[0]) and the accept the callee's (keys[0], keys[1]) as public keys;
  // the callee's own voice is pinned to keys[0].
  const offer=await createOfferV4(caller,callee.address,callerStore,{cv:keys[2].publicKey,cV:keys[0].publicKey})
  const accept=await createAcceptV4(callee,offer,calleeStore,{ev:keys[0].publicKey,eV:keys[1].publicKey})
  const nodes=keys.map(k=>({domain:k.domain,armoredPublicKey:k.publicKey,ip_addr:'127.0.0.1',region:'test',nftNumber:0} as NodeInfo))
  // P1′: the callee signs its own listen pay.
  const withListens=async(ch:V4Channel,role:V4Pay['role'],relay:string):Promise<VoiceV4RuntimeChannel>=>{
    const listens:VoiceV4RuntimeChannel['listens']={}
    const f={role,temp:ch.temp,notAfter:Math.floor(offer.expiresAt/1000),maxBytes:0,maxSeconds:0}
    const pay:V4Pay={...f,sig:await callee.signMessage(voicePayText(f.temp,f.notAfter,f.maxBytes,f.maxSeconds))}
    for(const k of keys)listens[k.domain]=await buildVoiceV4Listen(ch,pay,accept.from,k.domain,calleeStore)
    return {...ch,relay,listens}
  }
  const uiKey=Buffer.from(webcrypto.getRandomValues(new Uint8Array(32))).toString('base64')
  const calleeCfg:VoiceCallV4Config={v:4,callId:offer.callId,sessionId:offer.sessionId,setupDeadline:Date.now()+60_000,role:'callee',self:accept.from,peer:offer.from,uiKey,
    own:{voice:await withListens(accept.ev,'ev',keys[0].domain),video:await withListens(accept.eV,'eV',keys[1].domain)},
    remote:{voice:{...offer.cv,relay:keys[2].domain},video:{...offer.cV,relay:keys[0].domain}},avoidRoutes:[]}
  return {callee,calleeCfg,nodes,keys}
}

async function decryptWith(armor:string,key:PrivateKey):Promise<Uint8Array>{
  const result=await decrypt({message:await readMessage({armoredMessage:armor}),decryptionKeys:key,format:'binary'})
  return result.data as Uint8Array
}

const jsonResponse=(body:unknown)=>({ok:true,status:200,redirected:false,body:null,text:async()=>JSON.stringify(body)}) as unknown as Response
const listenErrorResponse=(body:unknown)=>{
  const text=JSON.stringify(body)
  const stream=new ReadableStream<Uint8Array>({start(c){c.enqueue(new TextEncoder().encode(text));c.close()}})
  return {ok:true,status:200,redirected:false,body:stream,text:async()=>text} as unknown as Response
}
const streamResponse=(body:ReadableStream<Uint8Array>)=>({ok:true,status:200,redirected:false,body}) as unknown as Response

function scopeFor(ms:number){
  const controller=new AbortController()
  const deadline=Date.now()+ms
  return {signal:controller.signal,deadline,current:()=>!controller.signal.aborted&&Date.now()<deadline,release:()=>{},abort:()=>controller.abort()}
}

async function waitUntil(check:()=>boolean,ms=1000){
  const until=Date.now()+ms
  while(!check()&&Date.now()<until)await new Promise(r=>setTimeout(r,10))
}

const internals=(session:VoiceV4Session)=>session as unknown as Internals

type RelayHarness={
  /** Every relay answer in order: unlisten_ok, unlisten_silent, unlisten_failed, listen_ready, listen_refused:<code>. */
  trace:string[]
  /** The next N voice_unlisten commands are acknowledged but not applied, so the relay keeps its session. */
  silentUnlistens:number
  unlistenFails:boolean
  /** Listen answers forced to an error code without reaching the SI (for codes the SI reaches only under load). */
  injectedListenErrors:string[]
  dropListen:(sid:string)=>void
  restore:()=>void
}

function installRelays(keys:Fixture['keys']):RelayHarness{
  const relays=keys.map(k=>({domain:k.domain,privateKey:k.privateKey,si:originalSi()}))
  const streams:Array<{sid:string;close:()=>void}>=[]
  const h:RelayHarness={trace:[],silentUnlistens:0,unlistenFails:false,injectedListenErrors:[],
    dropListen:(sid)=>{for(const s of streams.filter(x=>x.sid===sid))s.close()},
    restore:()=>{globalThis.fetch=originalFetch}}
  const originalFetch=globalThis.fetch
  globalThis.fetch=(async(input:RequestInfo|URL,init?:RequestInit):Promise<Response>=>{
    const domain=String(input).match(/^https:\/\/([a-f0-9]+)\.conet\.network\/post$/)?.[1]
    const entry=keys.find(k=>k.domain.toLowerCase()===domain)
    if(!entry||!init?.body)throw new Error('unapproved_test_url')
    const outer=JSON.parse(String(init.body)) as {data:string}
    const inner=new TextDecoder().decode(await decryptWith(outer.data,entry.privateKey))
    for(const relay of relays){
      let payload:Uint8Array
      try {payload=await decryptWith(inner,relay.privateKey)} catch {continue}
      const command=JSON.parse(Buffer.from(new TextDecoder().decode(payload),'base64').toString('utf8')) as Record<string,unknown>
      if(command.command==='voice_unlisten'){
        const sessionId=String(command.sessionId)
        if(h.unlistenFails){h.trace.push('unlisten_failed');return jsonResponse({ok:false,error:'unlisten_refused'})}
        if(h.silentUnlistens>0){h.silentUnlistens--;h.trace.push('unlisten_silent');return jsonResponse({ok:true,sessionId})}
        const socket=new MemorySocket()
        relay.si.handleVoiceUnlisten(socket,command)
        h.trace.push('unlisten_ok')
        return jsonResponse(socket.answer)
      }
      if(command.command!=='voice_listen')throw new Error('unexpected_command')
      const injected=h.injectedListenErrors.shift()
      if(injected){h.trace.push(`listen_refused:${injected}`);return listenErrorResponse({ok:false,error:injected})}
      let controller:ReadableStreamDefaultController<Uint8Array>|null=null
      const stream=new ReadableStream<Uint8Array>({start(c){controller=c}})
      // Like the production relay, a dropped client does not close the SI socket here: the session stays until unlisten.
      const socket=new MemorySocket(text=>{
        const s=text.startsWith('HTTP/1.1')?text.slice(text.indexOf('\r\n\r\n')+4):text
        if(s)controller?.enqueue(new TextEncoder().encode(s))
      })
      await relay.si.handleVoiceListen(socket,command,new Wallet('0x'+'77'.repeat(32)),relay.domain)
      if(socket.answer){h.trace.push(`listen_refused:${String(socket.answer.error)}`);return listenErrorResponse(socket.answer)}
      h.trace.push('listen_ready')
      streams.push({sid:String(command.sessionId),close:()=>controller?.close()})
      return streamResponse(stream)
    }
    throw new Error('unroutable_inner')
  }) as typeof fetch
  return h
}

describe('voice V4 listen retry',()=>{
  test('a re-listen after a dropped voice SSE sends voice_unlisten to the old relay before listening',async()=>{
    const f=await buildFixture()
    const relay=installRelays(f.keys)
    const session=new VoiceV4Session(f.calleeCfg,f.nodes,f.callee.address,s=>f.callee.signMessage(s),()=>{})
    const s=internals(session)
    try {
      expect(await session.start()).toBe(true)
      expect(relay.trace).toEqual(['listen_ready','listen_ready'])
      relay.dropListen(f.calleeCfg.own.voice.sid)
      await waitUntil(()=>!s.own.voice.ready)
      expect(s.own.voice.ready).toBe(false)
      const mark=relay.trace.length
      expect(await s.open('voice',scopeFor(3000))).toBe(true)
      expect(relay.trace.slice(mark)).toEqual(['unlisten_ok','listen_ready'])
      expect(s.own.voice.ready).toBe(true)
    } finally {
      if(s.setupTimer)clearTimeout(s.setupTimer)
      await session.stop(false)
      relay.restore()
    }
  })

  test('no listen goes out while the voice_unlisten to the old relay keeps failing',async()=>{
    const f=await buildFixture()
    const relay=installRelays(f.keys)
    const session=new VoiceV4Session(f.calleeCfg,f.nodes,f.callee.address,s=>f.callee.signMessage(s),()=>{})
    const s=internals(session)
    try {
      expect(await session.start()).toBe(true)
      relay.dropListen(f.calleeCfg.own.voice.sid)
      await waitUntil(()=>!s.own.voice.ready)
      relay.unlistenFails=true
      const mark=relay.trace.length
      expect(await s.open('voice',scopeFor(1500))).toBe(false)
      const after=relay.trace.slice(mark)
      expect(after.length).toBeGreaterThan(0)
      expect(after.every(event=>event==='unlisten_failed')).toBe(true)
    } finally {
      if(s.setupTimer)clearTimeout(s.setupTimer)
      await session.stop(false)
      relay.restore()
    }
  })

  test('a listen answered session_conflict is retried only after voice_unlisten',async()=>{
    const f=await buildFixture()
    const relay=installRelays(f.keys)
    const session=new VoiceV4Session(f.calleeCfg,f.nodes,f.callee.address,s=>f.callee.signMessage(s),()=>{})
    const s=internals(session)
    try {
      expect(await session.start()).toBe(true)
      relay.dropListen(f.calleeCfg.own.voice.sid)
      await waitUntil(()=>!s.own.voice.ready)
      relay.silentUnlistens=1
      const mark=relay.trace.length
      expect(await s.open('voice',scopeFor(6000))).toBe(true)
      expect(relay.trace.slice(mark)).toEqual(['unlisten_silent','listen_refused:session_conflict','unlisten_ok','listen_ready'])
    } finally {
      if(s.setupTimer)clearTimeout(s.setupTimer)
      await session.stop(false)
      relay.restore()
    }
  })

  test('a listen answered pool_full is retried after backoff, each retry preceded by voice_unlisten',async()=>{
    const f=await buildFixture()
    const relay=installRelays(f.keys)
    const session=new VoiceV4Session(f.calleeCfg,f.nodes,f.callee.address,s=>f.callee.signMessage(s),()=>{})
    const s=internals(session)
    try {
      expect(await session.start()).toBe(true)
      relay.dropListen(f.calleeCfg.own.voice.sid)
      await waitUntil(()=>!s.own.voice.ready)
      // Both entries of the announced relay answer pool_full in the first round; the second round succeeds after the backoff.
      relay.injectedListenErrors.push('pool_full','pool_full')
      const mark=relay.trace.length
      expect(await s.open('voice',scopeFor(6000))).toBe(true)
      expect(relay.trace.slice(mark)).toEqual([
        'unlisten_ok','listen_refused:pool_full','unlisten_ok','listen_refused:pool_full','unlisten_ok','listen_ready',
      ])
    } finally {
      if(s.setupTimer)clearTimeout(s.setupTimer)
      await session.stop(false)
      relay.restore()
    }
  })
})

/**
 * The unlisten count is pinned per retry and per send.
 * With nodes [keys[0], keys[1]] the announced relay keys[0] has the single entry keys[1], so the second round is a same-entry retry.
 */
describe('voice V4 unlisten count per retry and per send',()=>{
  test('same-entry retry: each re-listen is preceded by exactly one voice_unlisten',async()=>{
    const f=await buildFixture()
    const relay=installRelays(f.keys)
    const session=new VoiceV4Session(f.calleeCfg,f.nodes.slice(0,2),f.callee.address,s=>f.callee.signMessage(s),()=>{})
    const s=internals(session)
    try {
      expect(await session.start()).toBe(true)
      relay.dropListen(f.calleeCfg.own.voice.sid)
      await waitUntil(()=>!s.own.voice.ready)
      relay.injectedListenErrors.push('pool_full')
      const mark=relay.trace.length
      expect(await s.open('voice',scopeFor(6000))).toBe(true)
      expect(relay.trace.slice(mark)).toEqual(['unlisten_ok','listen_refused:pool_full','unlisten_ok','listen_ready'])
    } finally {
      if(s.setupTimer)clearTimeout(s.setupTimer)
      await session.stop(false)
      relay.restore()
    }
  })

  test('send answered session_conflict moves to the next entry with no voice_unlisten',async()=>{
    const f=await buildFixture()
    const session=new VoiceV4Session(f.calleeCfg,f.nodes,f.callee.address,s=>f.callee.signMessage(s),()=>{})
    const s=internals(session)
    const unlisten=jest.spyOn(s,'unlisten')
    const sent:string[]=[]
    const originalFetch=globalThis.fetch
    globalThis.fetch=(async(input:RequestInfo|URL)=>{
      sent.push(String(input))
      return jsonResponse(sent.length===1?{ok:false,error:'session_conflict'}:{ok:true})
    }) as typeof fetch
    try {
      const inner=await encryptOpaqueVoiceCommand({command:'voice_unlisten',sessionId:f.calleeCfg.own.voice.sid},f.keys[0].publicKey)
      expect(await s.post(inner,f.nodes[0],scopeFor(5000),s.routeSnapshot)).toBe('accepted')
      expect(sent).toHaveLength(2)
      expect(unlisten).not.toHaveBeenCalled()
    } finally {
      globalThis.fetch=originalFetch
    }
  })
})

describe('voice V4 listen refusal voice_temp_reused ends the setup at once',()=>{
  test('voice_temp_reused answered to a listen ends the setup with connection_lost, not at the 60 s deadline',async()=>{
    const f=await buildFixture()
    const relay=installRelays(f.keys)
    relay.injectedListenErrors.push('voice_temp_reused')
    const terminals:Array<{cause:string}>=[]
    const cfg={...f.calleeCfg,setupDeadline:Date.now()+8000}
    const session=new VoiceV4Session(cfg,f.nodes,f.callee.address,s=>f.callee.signMessage(s),()=>{},ev=>{terminals.push(ev)})
    const s=internals(session)
    const t0=Date.now()
    try {
      const started=session.start()
      await waitUntil(()=>terminals.length>0,3000)
      expect(terminals.map(t=>t.cause)).toEqual(['connection_lost'])
      expect(Date.now()-t0).toBeLessThan(3000)
      expect(await started).toBe(false)
    } finally {
      if(s.setupTimer)clearTimeout(s.setupTimer)
      await session.stop(false)
      relay.restore()
    }
  })
})

describe('voice V4 unrecognized send refusal waits for the deadline',()=>{
  test('a send answered an unrecognized code is unavailable after one POST, never an immediate refusal',async()=>{
    const f=await buildFixture()
    const session=new VoiceV4Session(f.calleeCfg,f.nodes,f.callee.address,s=>f.callee.signMessage(s),()=>{})
    const s=internals(session)
    const sent:string[]=[]
    const originalFetch=globalThis.fetch
    globalThis.fetch=(async(input:RequestInfo|URL)=>{
      sent.push(String(input))
      return jsonResponse({ok:false,error:'not_a_known_code'})
    }) as typeof fetch
    try {
      const inner=await encryptOpaqueVoiceCommand({command:'voice_unlisten',sessionId:f.calleeCfg.own.voice.sid},f.keys[0].publicKey)
      expect(await s.post(inner,f.nodes[0],scopeFor(5000),s.routeSnapshot)).toBe('unavailable')
      expect(sent).toHaveLength(1)
    } finally {
      globalThis.fetch=originalFetch
    }
  })
})

/** On the send path only voice_temp_reused is an explicit refusal; the others retry at the next entry. */
const SEND_CASES:Array<[string,'accepted'|'refused'|'missing',number]>=[
  ['no_route','accepted',2],
  ['target_voice_session_closed','accepted',2],
  ['session_conflict','accepted',2],
  ['pool_full','accepted',2],
  ['unavailable','accepted',2],
  ['voice_temp_reused','refused',1],
  ['target_voice_session_not_found','missing',1],
]

describe('voice V4 send delivery classification',()=>{
  test.each(SEND_CASES)('send answered %s gives %s after %i POST(s)',async(code,result,posts)=>{
    const f=await buildFixture()
    const session=new VoiceV4Session(f.calleeCfg,f.nodes,f.callee.address,s=>f.callee.signMessage(s),()=>{})
    const s=internals(session)
    const sent:string[]=[]
    const originalFetch=globalThis.fetch
    globalThis.fetch=(async(input:RequestInfo|URL)=>{
      sent.push(String(input))
      return jsonResponse(sent.length===1?{ok:false,error:code}:{ok:true})
    }) as typeof fetch
    try {
      const inner=await encryptOpaqueVoiceCommand({command:'voice_unlisten',sessionId:f.calleeCfg.own.voice.sid},f.keys[0].publicKey)
      expect(await s.post(inner,f.nodes[0],scopeFor(5000),s.routeSnapshot)).toBe(result)
      expect(sent).toHaveLength(posts)
    } finally {
      globalThis.fetch=originalFetch
    }
  })
})
