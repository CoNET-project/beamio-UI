/** @jest-environment node */
// The shell handoff of an incoming call accepts Voice V4 signals only (proto 4).
// Any other signal, including a proto 3 offer, is refused before a payload is built.
// The worker client uses import.meta, which this Jest config cannot parse. The handoff path never calls it.
jest.mock('@/workers/beamioTag/client', () => ({ BeamioTagWorkerClient: class {} }))

import { nativeIncomingSystemCallPayload } from './voiceCallSession'
import type { VoiceCallSignal } from './voiceCallSignal'
import type { V4Offer } from '../services/voiceV4Schema'

const wire = require('../../test/voiceV4Authority.cjs').load('vectors/wire/offer-accept.json')
const offer = wire.offer as V4Offer

const handoff = (signal: VoiceCallSignal | null | undefined) =>
  nativeIncomingSystemCallPayload({
    callId: offer.callId,
    sessionId: offer.sessionId,
    peerAddress: offer.from,
    displayName: 'Beamio',
    signal,
  })

describe('incoming call handoff to the shell accepts Voice V4 only', () => {
  it('accepts a valid V4 signal and reports it as proto 4', () => {
    const payload = handoff(offer as unknown as VoiceCallSignal)
    expect(payload).toMatchObject({ proto: 4, callId: offer.callId, sessionId: offer.sessionId, peerAddress: offer.from })
  })

  it('refuses a proto 3 signal with the V4-only error', () => {
    // SYNTHETIC proto 3 offer: the legacy v3 shape with a caller signature.
    const v3 = {
      type: 'voice_call_offer_v1',
      proto: 3,
      callId: offer.callId,
      sessionId: offer.sessionId,
      from: offer.from,
      to: offer.to,
      codec: offer.codec,
      createdAt: offer.createdAt,
      expiresAt: offer.expiresAt,
      timestamp: offer.createdAt,
      callerSignature: '0x' + '11'.repeat(65),
    } as unknown as VoiceCallSignal
    expect(() => handoff(v3)).toThrow('voice_incoming_handoff_requires_v4')
  })

  it('refuses a signal without a protocol version and a missing signal with the same error', () => {
    const noProto = { ...(offer as unknown as Record<string, unknown>), proto: undefined } as unknown as VoiceCallSignal
    expect(() => handoff(noProto)).toThrow('voice_incoming_handoff_requires_v4')
    expect(() => handoff(null)).toThrow('voice_incoming_handoff_requires_v4')
  })
})
