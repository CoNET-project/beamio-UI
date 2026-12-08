/** @jest-environment node */
/**
 * J1025 一：voiceV4Active 是 PWA 内部的 worker→页面事件（与 voiceV4Terminal 同形，不经壳、不入桥、不改帧）。
 * 只在 completeSetup 把会话置为 active 时发一次；终止、重复置位、建通失败都不发。
 */
import { webcrypto } from 'crypto'
import { Wallet } from 'ethers'

if (!(globalThis as { crypto?: unknown }).crypto) (globalThis as { crypto?: unknown }).crypto = webcrypto
const { VoiceV4Session } = require('../../vendor/conet-chat-sdk/dist/worker/voice-v4-session.js') as typeof import('../../vendor/conet-chat-sdk/src/worker/voice-v4-session')
const { VoiceV4ReceiveWindow } = require('../../vendor/conet-chat-sdk/dist/voice-v4-media.js') as typeof import('../../vendor/conet-chat-sdk/src/voice-v4-media')

const rand = (n: number): Uint8Array => webcrypto.getRandomValues(new Uint8Array(n))
const hex16 = (): string => Buffer.from(rand(16)).toString('hex')
const b64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64')

/** A session object shaped like VoiceV4Session after construction; only the fields completeSetup and terminate read are set. */
function makeSession(role: 'caller' | 'callee' = 'caller'): Record<string, any> {
  const me = Wallet.createRandom()
  const peer = Wallet.createRandom()
  const s = Object.create(VoiceV4Session.prototype) as Record<string, any>
  const deadline = Date.now() + 60_000
  const wire = () => ({ sid: hex16(), key: b64(rand(32)), wk: b64(rand(32)), listens: {} })
  const own = () => ({
    wire: wire(), signedRelays: [], relay: null, abort: new AbortController(),
    ready: true, window: new VoiceV4ReceiveWindow(), lastControl: 0,
  })
  const remote = () => ({ sid: hex16(), key: rand(32), wk: rand(32), relay: null, seq: 0, controlSeq: 0 })
  s.cfg = {
    v: 4, callId: hex16(), sessionId: hex16(), self: me.address.toLowerCase(), peer: peer.address.toLowerCase(),
    role, setupDeadline: deadline, uiKey: b64(rand(32)),
  }
  s.deadline = deadline
  s.lifetime = new AbortController()
  s.stopped = false
  s.active = false
  s.readySeen = new Set<string>()
  s.lastRxAt = Date.now()
  s.lastTxOkAt = Date.now()
  s.setupTimer = null
  s.watchdog = null
  s.setupScope = null
  s.announcedSeq = 0
  s.emit = jest.fn()
  s.emitTerminal = jest.fn()
  s.emitActive = jest.fn()
  s.stop = jest.fn(async () => { s.stopped = true })
  s.own = { voice: own(), video: own() }
  s.remote = { voice: remote(), video: remote() }
  return s
}

/** completeSetup releases the scope it is given; a plain object with that method is enough. */
const scopeOf = (): { release: () => void; signal: AbortSignal; deadline: number; current: () => boolean; abort: () => void } => ({
  release: () => {},
  signal: new AbortController().signal,
  deadline: Date.now() + 60_000,
  current: () => true,
  abort: () => {},
})

afterEach(() => {
  jest.clearAllTimers()
})

describe('J1025 一: voiceV4Active is emitted once, when setup completes', () => {
  it('completeSetup emits voiceV4Active once, carrying the call identity as voiceV4Terminal does', () => {
    const s = makeSession()
    s.completeSetup(scopeOf())
    clearInterval(s.watchdog)
    expect(s.emitActive).toHaveBeenCalledTimes(1)
    expect(s.emitActive).toHaveBeenCalledWith({
      eoa: s.cfg.self, callId: s.cfg.callId, sessionId: s.cfg.sessionId, generation: s.own.voice.wire.sid,
    })
  })

  it('a second completeSetup on an active session does not emit voiceV4Active again', () => {
    const s = makeSession()
    s.completeSetup(scopeOf())
    s.completeSetup(scopeOf())
    clearInterval(s.watchdog)
    expect(s.emitActive).toHaveBeenCalledTimes(1)
  })

  it('a session that ends after it became active emits its terminal and no second active', () => {
    const s = makeSession()
    s.completeSetup(scopeOf())
    s.terminate('connection_lost')
    clearInterval(s.watchdog)
    expect(s.emitActive).toHaveBeenCalledTimes(1)
    expect(s.emitTerminal).toHaveBeenCalledTimes(1)
    expect(s.emitTerminal).toHaveBeenCalledWith(expect.objectContaining({ cause: 'connection_lost' }))
  })

  it('a setup failure before active emits the setup-failure terminal and never voiceV4Active', () => {
    const s = makeSession()
    s.failSetup()
    expect(s.emitActive).not.toHaveBeenCalled()
    expect(s.emitTerminal).toHaveBeenCalledWith(expect.objectContaining({ cause: 'voice_accept_or_relay_failed' }))
  })
})
