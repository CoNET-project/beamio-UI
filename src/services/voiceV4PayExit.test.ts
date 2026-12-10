/**
 * @jest-environment node
 *
 * D556 item 2 (B6 P1′): accept carries no pay. Closed key set without cv_pay/cV_pay/ev_pay/eV_pay, canonical without the
 * payDigest line (first line still `CoNET voice_call_accept_v4`), payDigest and the pay checks of verifyAcceptV4 are gone.
 */
import { webcrypto } from 'crypto'
import { Wallet } from 'ethers'
import { createBrowserVoiceEphemeralV4 } from './voiceEphemeralV4'
import { createOfferV4, createAcceptV4 } from './voiceV4Flow'
import { verifyAcceptV4 } from './voiceV4Verification'
import { acceptV4SchemaOk } from './voiceV4Schema'
import { TEST_RELAY_ARMORS as RELAYS } from './__fixtures__/voiceRelayKeys'
// eslint-disable-next-line @typescript-eslint/no-var-requires
const v4 = require('../../vendor/conet-chat-sdk/dist/voice-v4.js') as Record<string, unknown> & typeof import('../../vendor/conet-chat-sdk/src/voice-v4')

if (!(globalThis as { crypto?: unknown }).crypto) (globalThis as { crypto?: unknown }).crypto = webcrypto
const caller = new Wallet('0x' + '11'.repeat(32))
const callee = new Wallet('0x' + '22'.repeat(32))
const a = { address: caller.address, signMessage: (s: string) => caller.signMessage(s) }
const b = { address: callee.address, signMessage: (s: string) => callee.signMessage(s) }
const now = 1796256000000

async function pair() {
  const offer = await createOfferV4(a, b.address, createBrowserVoiceEphemeralV4(), { cv: RELAYS[0], cV: RELAYS[1] }, now)
  const accept = await createAcceptV4(b, offer, createBrowserVoiceEphemeralV4(), { ev: RELAYS[2], eV: RELAYS[3] }, now + 1000)
  return { offer, accept }
}

describe('P1′ accept without pay', () => {
  test('createAcceptV4 returns the eleven-key closed set and verifies without any pay', async () => {
    const { offer, accept } = await pair()
    expect(Object.keys(accept).sort()).toEqual(['callId', 'createdAt', 'eV', 'ev', 'expiresAt', 'from', 'proto', 'sessionId', 'sig', 'to', 'type'])
    expect(acceptV4SchemaOk(accept, offer)).toBe(true)
    expect(await verifyAcceptV4(accept, offer, now + 1000)).toBe(true)
  })

  test.each(['cv_pay', 'cV_pay', 'ev_pay', 'eV_pay'])('an accept that carries %s is not in the closed set', async key => {
    const { offer, accept } = await pair()
    const pay = { role: 'ev', temp: accept.ev.temp, notAfter: Math.floor(offer.expiresAt / 1000), maxBytes: 0, maxSeconds: 0, sig: '0x' + '00'.repeat(65) }
    const withPay = { ...accept, [key]: pay }
    expect(acceptV4SchemaOk(withPay, offer)).toBe(false)
    expect(await verifyAcceptV4(withPay, offer, now + 1000)).toBe(false)
  })

  test('the accept canonical has nine lines, the first still `CoNET voice_call_accept_v4`, and no payDigest line', () => {
    const text = v4.acceptV4Text({ callId: 'C', sessionId: 'S', from: '0xDEF0000000000000000000000000000000000002', to: '0xAbC0000000000000000000000000000000000001', offerSig: '0xABCD', chansDigest: 'c'.repeat(64), createdAt: 150, expiresAt: 200 } as never)
    const lines = text.split('\n')
    expect(lines).toHaveLength(9)
    expect(lines[0]).toBe('CoNET voice_call_accept_v4')
    expect(lines.map(l => l.split(':')[0])).toEqual(['CoNET voice_call_accept_v4', 'callId', 'sessionId', 'from', 'to', 'offerSigSha256', 'chansDigest', 'createdAt', 'expiresAt'])
    expect(text).not.toContain('payDigest')
  })

  test('payDigest is deleted from the SDK module', () => {
    expect(v4.payDigest).toBeUndefined()
  })

  test('an accept signed over the retired canonical (with a payDigest line) no longer verifies', async () => {
    const { offer, accept } = await pair()
    const { chansDigest } = v4
    const text = [
      'CoNET voice_call_accept_v4', `callId:${accept.callId}`, `sessionId:${accept.sessionId}`, `from:${accept.from}`, `to:${accept.to}`,
      `offerSigSha256:${require('crypto').createHash('sha256').update(offer.sig.toLowerCase()).digest('hex')}`,
      `chansDigest:${chansDigest(['ev', 'eV'], [accept.ev, accept.eV])}`, `payDigest:${'0'.repeat(64)}`, `createdAt:${accept.createdAt}`, `expiresAt:${accept.expiresAt}`,
    ].join('\n')
    const old = { ...accept, sig: await callee.signMessage(text) }
    expect(await verifyAcceptV4(old, offer, now + 1000)).toBe(false)
  })
})
