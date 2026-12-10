/**
 * @jest-environment node
 *
 * D556 item 1 (B6 R3-P1): the relay is announced as a PGP public key. offer cv/cV and accept ev/eV each carry a required
 * `relayArmor`; the channel digest line ends with ` relayArmorSha256:<hex>`; the old `relay` label is not a wire field.
 * Synthetic wallets and generated test-only relay keys.
 */
import { createHash, webcrypto } from 'crypto'
import { Wallet } from 'ethers'
import { generateKey, readKey } from 'openpgp'
import { createBrowserVoiceEphemeralV4 } from './voiceEphemeralV4'
import { createOfferV4, createAcceptV4 } from './voiceV4Flow'
import { verifyOfferV4, verifyAcceptV4 } from './voiceV4Verification'
import { offerV4SchemaOk, acceptV4SchemaOk } from './voiceV4Schema'
import { relayLabelOfArmor } from './voiceV4RelayKey'
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { chansDigest } = require('../../vendor/conet-chat-sdk/dist/voice-v4.js') as typeof import('../../vendor/conet-chat-sdk/src/voice-v4')

if (!(globalThis as { crypto?: unknown }).crypto) (globalThis as { crypto?: unknown }).crypto = webcrypto
const sha256Hex = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex')
const caller = new Wallet('0x' + '11'.repeat(32))
const callee = new Wallet('0x' + '22'.repeat(32))
const a = { address: caller.address, signMessage: (s: string) => caller.signMessage(s) }
const b = { address: callee.address, signMessage: (s: string) => callee.signMessage(s) }
const now = 1796256000000
let relays: string[] = []

beforeAll(async () => {
  relays = []
  for (const name of ['relay-1', 'relay-2', 'relay-3', 'relay-4']) {
    relays.push((await generateKey({ type: 'ecc', curve: 'curve25519', userIDs: [{ name }] })).publicKey)
  }
})

async function offer() {
  return createOfferV4(a, b.address, createBrowserVoiceEphemeralV4(), { cv: relays[0], cV: relays[1] }, now)
}

describe('R3-P1 offer carries the caller receiving relays as public keys', () => {
  test('cv and cV hold relayArmor, the schema accepts it and the signature verifies', async () => {
    const o = await offer()
    expect(o.cv.relayArmor).toBe(relays[0])
    expect(o.cV.relayArmor).toBe(relays[1])
    expect(offerV4SchemaOk(o)).toBe(true)
    expect(await verifyOfferV4(o, b.address, now)).toBe(true)
  })

  test('the channel digest line ends with a single space then relayArmorSha256:<hex of the armor>', async () => {
    const o = await offer()
    const line = (role: string, c: typeof o.cv) => [
      `role:${role}`, `sid:${c.sid}`, `key:${c.key}`, `wk:${c.wk}`, `temp:${c.temp.toLowerCase()}`,
      `tempPgpFpr:${c.tempPgpFpr.toLowerCase()}`, `armorSha256:${c.tempPgpArmor ? sha256Hex(c.tempPgpArmor) : ''}`,
      `relayArmorSha256:${sha256Hex(c.relayArmor as string)}`,
    ].join(' ')
    const expected = sha256Hex([line('cv', o.cv), line('cV', o.cV)].join('\n'))
    expect(chansDigest(['cv', 'cV'], [o.cv, o.cV])).toBe(expected)
  })

  test('the relay is bound by the signature: swapping the armor fails verification', async () => {
    const o = await offer()
    const swapped = { ...o, cv: { ...o.cv, relayArmor: relays[2] } }
    expect(offerV4SchemaOk(swapped)).toBe(true)
    expect(await verifyOfferV4(swapped, b.address, now)).toBe(false)
  })

  test.each([
    ['missing relayArmor on cv', (o: any) => { const { relayArmor, ...rest } = o.cv; return { ...o, cv: rest } }],
    ['missing relayArmor on cV', (o: any) => { const { relayArmor, ...rest } = o.cV; return { ...o, cV: rest } }],
    ['the retired relay label on the wire', (o: any) => ({ ...o, cv: { ...o.cv, relay: 'ABCDEF' } })],
  ])('closed set rejects: %s', async (_name, mutate) => {
    const o = await offer()
    expect(offerV4SchemaOk(mutate(o))).toBe(false)
  })

  test('non-PGP string relayArmor stays in the schema closed set (typeof string); infra check rejects it', async () => {
    const o = await offer()
    const mutated = { ...o, cv: { ...o.cv, relayArmor: 'not a key' } }
    expect(offerV4SchemaOk(mutated)).toBe(true)
    const { classifyOfferRelays } = await import('./voiceV4RelayCheck')
    const { relayArmorIsInfrastructureNode } = await import('./infraNodeTable')
    expect(await classifyOfferRelays(mutated as never, relayArmorIsInfrastructureNode)).toBe('infra_fail')
  })

  test('createOfferV4 refuses to build an offer without both relay armors', async () => {
    await expect(createOfferV4(a, b.address, createBrowserVoiceEphemeralV4(), { cv: relays[0], cV: '' }, now)).rejects.toThrow()
  })
})

describe('R3-P1 accept carries the callee receiving relays as public keys', () => {
  test('ev and eV hold relayArmor; the accept verifies against the offer', async () => {
    const o = await offer()
    const acc = await createAcceptV4(b, o, createBrowserVoiceEphemeralV4(), { ev: relays[2], eV: relays[3] }, now + 1000)
    expect(acc.ev.relayArmor).toBe(relays[2])
    expect(acc.eV.relayArmor).toBe(relays[3])
    expect(acceptV4SchemaOk(acc, o)).toBe(true)
    expect(await verifyAcceptV4(acc, o, now + 1000)).toBe(true)
  })

  test('swapping the accepted relay armor breaks the accept signature', async () => {
    const o = await offer()
    const acc = await createAcceptV4(b, o, createBrowserVoiceEphemeralV4(), { ev: relays[2], eV: relays[3] }, now + 1000)
    const swapped = { ...acc, ev: { ...acc.ev, relayArmor: relays[0] } }
    expect(acceptV4SchemaOk(swapped, o)).toBe(true)
    expect(await verifyAcceptV4(swapped, o, now + 1000)).toBe(false)
  })

  test('an accept channel without relayArmor, or with the retired label, is not in the closed set', async () => {
    const o = await offer()
    const acc = await createAcceptV4(b, o, createBrowserVoiceEphemeralV4(), { ev: relays[2], eV: relays[3] }, now + 1000)
    const { relayArmor, ...bare } = acc.ev
    expect(acceptV4SchemaOk({ ...acc, ev: bare }, o)).toBe(false)
    expect(acceptV4SchemaOk({ ...acc, ev: { ...acc.ev, relay: 'ABCDEF' } }, o)).toBe(false)
  })
})

describe('the relay keyID derived from a published relay key', () => {
  test('relayLabelOfArmor is the uppercase encryption-subkey keyID; garbage gives null', async () => {
    const key = await readKey({ armoredKey: relays[0] })
    const want = (await key.getEncryptionKey()).getKeyID().toHex().toUpperCase()
    expect(await relayLabelOfArmor(relays[0])).toBe(want)
    expect(await relayLabelOfArmor('garbage')).toBeNull()
  })
})
