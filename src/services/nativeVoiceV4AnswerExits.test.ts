/** @jest-environment node */
import { NativeVoiceV4Bridge } from './nativeVoiceV4Bridge'
import type { V4Offer, V4Accept } from './voiceV4Schema'
import * as recipientKeys from './voiceV4RecipientKeys'

const vector = require('../../test/voiceV4Authority.cjs').load('vectors/lifecycle/native-bridge-r4.json')
const offer = vector.outgoing.payload.offer as V4Offer
const accept = vector.acceptReady.payload.accept as V4Accept
const generation = vector.generation as string
const callee = offer.to

const readyCallee = (bridge: NativeVoiceV4Bridge) => {
  bridge.noteReady({ ...vector.nativeReady.payload, eoa: callee }, callee)
  bridge.bind(offer, callee, generation)
}
const authorize = async (bridge: NativeVoiceV4Bridge) => {
  bridge.noteUnlock({ ...vector.unlock.payload, remainingMs: 10000 }, Date.now())
  bridge.noteUiReady(callee)
  expect(bridge.bindPendingUnlock(offer, callee)).toBe(true)
  const context = bridge.answerUnlockContext(callee)!
  expect(await bridge.requestAnswerUnlock(context, { type: 'nativeIdentityCheck', reqId: 1, eoa: callee },
    async () => ({ type: 'ack', reqId: 1, generation, ok: true, result: { match: true, eoa: callee } }))).toBe('unlocked')
  expect(await bridge.resumeAnswer(callee, async () => ({ ok: true, generation, result: { phase: 'answer_authorized' } }))).toBe(true)
}
const acceptPayload = (overrides: Record<string, unknown> = {}) => ({ ...vector.acceptReady.payload, ...overrides })
const warnings = (spy: jest.SpyInstance) => spy.mock.calls.map(call => String(call[0]))

describe('answer exits on the page side', () => {
  let warn: jest.SpyInstance
  let remember: jest.SpyInstance
  beforeEach(() => {
    warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined)
    remember = jest.spyOn(recipientKeys, 'rememberVoiceV4Recipients')
  })
  afterEach(() => {
    remember.mockRestore()
    warn.mockRestore()
  })

  it('a host-bound offer signature mismatch refuses the accept, logs one fixed reason and sends nothing', async () => {
    const bridge = new NativeVoiceV4Bridge()
    readyCallee(bridge)
    await authorize(bridge)
    const send = jest.fn(async () => true)
    expect(await bridge.acceptReady(acceptPayload({ offerSigSha256: '0'.repeat(64) }), send, accept.createdAt)).toBe(false)
    expect(send).not.toHaveBeenCalled()
    expect(warnings(warn).some(line => line.includes('offer_sig_hash'))).toBe(true)
  })

  it('a verify failure closes the answer: a later valid accept of the same call is not sent', async () => {
    const bridge = new NativeVoiceV4Bridge()
    readyCallee(bridge)
    await authorize(bridge)
    const tampered = { ...accept, sig: accept.sig.slice(0, -4) + (accept.sig.endsWith('AAAA') ? 'BBBB' : 'AAAA') }
    const send = jest.fn(async () => true)
    expect(await bridge.acceptReady(acceptPayload({ accept: tampered }), send, accept.createdAt)).toBe(false)
    expect(await bridge.acceptReady(acceptPayload(), send, accept.createdAt)).toBe(false)
    expect(send).not.toHaveBeenCalled()
  })

  it('a resume that times out clears the pending answer and logs the fixed reason', async () => {
    const bridge = new NativeVoiceV4Bridge()
    readyCallee(bridge)
    bridge.noteUnlock({ ...vector.unlock.payload, remainingMs: 10000 }, Date.now())
    bridge.noteUiReady(callee)
    expect(bridge.bindPendingUnlock(offer, callee)).toBe(true)
    const context = bridge.answerUnlockContext(callee)!
    expect(await bridge.requestAnswerUnlock(context, { type: 'nativeIdentityCheck', reqId: 1, eoa: callee },
      async () => ({ type: 'ack', reqId: 1, generation, ok: true, result: { match: true, eoa: callee } }))).toBe('unlocked')
    expect(await bridge.resumeAnswer(callee, async () => ({ ok: false, error: 'timeout' }))).toBe(false)
    expect(bridge.bindPendingUnlock(offer, callee)).toBe(false)
    expect(warnings(warn).some(line => line.includes('resume_timeout'))).toBe(true)
  })

  it('four failed sends end the answer: the fifth attempt is never sent', async () => {
    const bridge = new NativeVoiceV4Bridge()
    readyCallee(bridge)
    await authorize(bridge)
    const failing = jest.fn(async () => false)
    for (let round = 0; round < 4; round++) {
      expect(await bridge.acceptReady(acceptPayload(), failing, accept.createdAt)).toBe(false)
    }
    expect(failing).toHaveBeenCalledTimes(4)
    const late = jest.fn(async () => true)
    expect(await bridge.acceptReady(acceptPayload(), late, accept.createdAt)).toBe(false)
    expect(late).not.toHaveBeenCalled()
    expect(warnings(warn).some(line => line.includes('send_failed'))).toBe(true)
  })

  it('normal path: one verified accept is sent once, a repeated AcceptReady does not send again', async () => {
    const bridge = new NativeVoiceV4Bridge()
    readyCallee(bridge)
    await authorize(bridge)
    const send = jest.fn(async () => true)
    expect(await bridge.acceptReady(acceptPayload(), send, accept.createdAt)).toBe(true)
    expect(await bridge.acceptReady(acceptPayload(), send, accept.createdAt)).toBe(true)
    expect(send).toHaveBeenCalledTimes(1)
    expect(bridge.notePhase({ ...vector.acceptReady.payload, phase: 'active' })).toBe(true)
  })

  it('three replayed unlock requests run one resume and one accept send', async () => {
    const bridge = new NativeVoiceV4Bridge()
    readyCallee(bridge)
    for (let i = 0; i < 3; i++) bridge.noteUnlock({ ...vector.unlock.payload, remainingMs: 10000 }, Date.now())
    bridge.noteUiReady(callee)
    expect(bridge.bindPendingUnlock(offer, callee)).toBe(true)
    const context = bridge.answerUnlockContext(callee)!
    await bridge.requestAnswerUnlock(context, { type: 'nativeIdentityCheck', reqId: 1, eoa: callee },
      async () => ({ type: 'ack', reqId: 1, generation, ok: true, result: { match: true, eoa: callee } }))
    const resume = jest.fn(async () => ({ ok: true, generation, result: { phase: 'answer_authorized' } }))
    for (let i = 0; i < 3; i++) await bridge.resumeAnswer(callee, resume)
    expect(resume).toHaveBeenCalledTimes(1)
    const send = jest.fn(async () => true)
    for (let i = 0; i < 3; i++) await bridge.acceptReady(acceptPayload(), send, accept.createdAt)
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('late results after the host terminal never revive the call', async () => {
    const bridge = new NativeVoiceV4Bridge()
    readyCallee(bridge)
    await authorize(bridge)
    expect(bridge.noteTerminal({ callId: offer.callId, sessionId: offer.sessionId, eoa: callee, generation, cause: 'connection_lost' })).toBe('connection_lost')
    const send = jest.fn(async () => true)
    expect(await bridge.acceptReady(acceptPayload(), send, accept.createdAt)).toBe(false)
    expect(send).not.toHaveBeenCalled()
    expect(bridge.notePhase({ ...vector.acceptReady.payload, phase: 'active' })).toBe(false)
    expect(bridge.currentOffer(offer.callId, offer.sessionId, callee, generation)).toBeNull()
  })

  it('after a failed answer, a new call with another generation can be bound and unlocked', async () => {
    const bridge = new NativeVoiceV4Bridge()
    readyCallee(bridge)
    await authorize(bridge)
    const failing = jest.fn(async () => false)
    for (let round = 0; round < 4; round++) await bridge.acceptReady(acceptPayload(), failing, accept.createdAt)
    const nextGeneration = 'e5'.repeat(16)
    bridge.noteUnlock({ ...vector.unlock.payload, generation: nextGeneration, remainingMs: 10000 }, Date.now())
    expect(bridge.bindPendingUnlock(offer, callee)).toBe(true)
    expect(bridge.currentOffer(offer.callId, offer.sessionId, callee, nextGeneration)).toEqual(offer)
  })

  it('a different accept after the answer was sent is refused without closing the call', async () => {
    const bridge = new NativeVoiceV4Bridge()
    readyCallee(bridge)
    await authorize(bridge)
    const send = jest.fn(async () => true)
    expect(await bridge.acceptReady(acceptPayload(), send, accept.createdAt)).toBe(true)
    const other = { ...accept, sig: accept.sig.slice(0, -4) + (accept.sig.endsWith('AAAA') ? 'BBBB' : 'AAAA') }
    expect(await bridge.acceptReady(acceptPayload({ accept: other }), send, accept.createdAt)).toBe(false)
    expect(warnings(warn).some(line => line.includes('accept_mismatch'))).toBe(true)
    expect(warnings(warn).some(line => line.includes('closed_'))).toBe(false)
    expect(bridge.notePhase({ ...vector.acceptReady.payload, phase: 'active' })).toBe(true)
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('a recipients failure in round one is retried: the answer is sent once in round two', async () => {
    const bridge = new NativeVoiceV4Bridge()
    readyCallee(bridge)
    await authorize(bridge)
    remember.mockResolvedValueOnce(false)
    const send = jest.fn(async () => true)
    expect(await bridge.acceptReady(acceptPayload(), send, accept.createdAt)).toBe(false)
    expect(await bridge.acceptReady(acceptPayload(), send, accept.createdAt)).toBe(true)
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('four consecutive recipients failures close the answer, and a fifth attempt sends nothing', async () => {
    const bridge = new NativeVoiceV4Bridge()
    readyCallee(bridge)
    await authorize(bridge)
    const send = jest.fn(async () => true)
    for (let round = 0; round < 4; round++) {
      remember.mockResolvedValueOnce(false)
      expect(await bridge.acceptReady(acceptPayload(), send, accept.createdAt)).toBe(false)
    }
    expect(remember).toHaveBeenCalledTimes(4)
    expect(await bridge.acceptReady(acceptPayload(), send, accept.createdAt)).toBe(false)
    expect(remember).toHaveBeenCalledTimes(4)
    expect(send).not.toHaveBeenCalled()
    expect(warnings(warn).some(line => line.includes('closed_recipients'))).toBe(true)
  })
})
