/** @jest-environment node */
import { nativeV4DialPayload, nativeV4IncomingPayload, nativeV4AcceptPayload, nativeV4HostRuntimeReady } from './nativeVoiceV4Handoff'
import { verifyOfferV4, verifyAcceptV4 } from './voiceV4Verification'
import { nativeVoiceV4Bridge } from './nativeVoiceV4Bridge'
import type { V4Offer, V4Accept } from './voiceV4Schema'

const wire = require('../../test/voiceV4Authority.cjs').load('vectors/wire/offer-accept.json')
const offer = wire.offer as V4Offer
const accept = wire.accept as V4Accept

describe('Voice V4 native handoff, r4 signed material', () => {
  it('keeps the native runtime closed until a host takeover is implemented and proven', () => {
    expect(nativeV4HostRuntimeReady()).toBe(false)
    expect(nativeV4HostRuntimeReady(offer.from)).toBe(false)
    nativeVoiceV4Bridge.noteReady({eoa:offer.from,ready:true},offer.from)
    expect(nativeV4HostRuntimeReady(offer.from)).toBe(true)
    expect(nativeV4HostRuntimeReady(offer.to)).toBe(false)
    nativeVoiceV4Bridge.clearReady()
  })
  it('sends the exact signed offer to the dialer with bound identifiers and channel sids', async () => {
    expect(await verifyOfferV4(offer, offer.to, offer.createdAt + 1000)).toBe(true)
    const payload = nativeV4DialPayload(offer, {prepareId:'p1',dialId:'d1',displayName:'Beamio'})
    expect(payload).toMatchObject({dialerProto:4,callId:offer.callId,sessionId:offer.sessionId,
      peerAddress:offer.to,offerCreatedAt:offer.createdAt,offer})
    expect(payload.offer).toEqual(offer)
    expect((payload.offer as V4Offer).cv.sid).not.toBe((payload.offer as V4Offer).cV.sid)
  })

  it('reports a V4 incoming offer and preserves all signed fields', () => {
    const payload = nativeV4IncomingPayload(offer,{displayName:'Beamio',peerAddress:offer.from})
    expect(payload).toMatchObject({proto:4,callId:offer.callId,sessionId:offer.sessionId,
      peerAddress:offer.from,to:offer.to,offer})
    expect(payload).not.toHaveProperty('callerPgp')
    expect(payload).not.toHaveProperty('callerRoute')
  })

  it('refuses identifiers or peer addresses that disagree with the signed offer', () => {
    expect(() => nativeV4DialPayload(offer,{peerAddress:offer.from})).toThrow()
    expect(() => nativeV4IncomingPayload(offer,{peerAddress:offer.to})).toThrow()
    expect(() => nativeV4DialPayload({...offer,sig:''},{peerAddress:offer.to})).toThrow()
  })

  it('hands the complete verified accept with the retained offer and refuses P1′ pay on accept', async () => {
    expect(await verifyAcceptV4(accept,offer,accept.createdAt)).toBe(true)
    const payload = nativeV4AcceptPayload(offer,accept)
    expect(payload).toEqual({proto:4,callId:offer.callId,sessionId:offer.sessionId,offer,accept})
    for (const role of ['cv','cV','ev','eV'] as const) {
      expect(payload.accept).not.toHaveProperty(`${role}_pay`)
    }
    expect(payload.accept).not.toHaveProperty('pay')
    expect(() => nativeV4AcceptPayload(offer,{...accept,cv_pay:{role:'cv'}} as never)).toThrow()
  })
}
)
