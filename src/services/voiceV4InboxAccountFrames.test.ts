/** @jest-environment node */
import { webcrypto } from 'crypto'
import { runInThisContext } from 'node:vm'
import { Wallet } from 'ethers'
import { createMessage, encrypt, generateKey } from 'openpgp'
import type { PublicKey } from 'openpgp'
import { createBrowserVoiceEphemeralV4 } from './voiceEphemeralV4'
import { createOfferV4, createAcceptV4, encryptForPeerTemporary } from './voiceV4Flow'
import { classifyProtectedV4, forgetOutgoingV4, retainOutgoingV4 } from './voiceV4Inbox'
import type { ClassifyProtectedV4Options } from './voiceV4Inbox'
import { accountPgpKeyIds, switchVoiceV4RecipientAccount, voiceV4RawRecipientIds } from './voiceV4RecipientKeys'
import { TEST_RELAY_ARMORS as RELAYS } from '@/services/__fixtures__/voiceRelayKeys'
jest.mock('./nativeVoiceV4Handoff', () => ({ requestNativeVoiceBridge: jest.fn() }))
if (!(globalThis as { crypto?: unknown }).crypto) (globalThis as { crypto?: unknown }).crypto = webcrypto
Object.assign(globalThis, runInThisContext('({ DOMException, structuredClone })'))
const { IDBFactory } = require('fake-indexeddb') as typeof import('fake-indexeddb')

const caller = new Wallet('0x' + '11'.repeat(32))
const callee = new Wallet('0x' + '22'.repeat(32))
const sign = (w: Wallet) => ({ address: w.address, signMessage: (s: string) => w.signMessage(s) })
// The record store prunes against the wall clock, so the fixture time is the real current time (as in the sibling inbox tests).
const NOW = Date.now()
const LATER = NOW + 1000
const ZERO_KEY_ID = '0000000000000000'

type Keys = { account: PublicKey; accountArmor: string; other: PublicKey; old: PublicKey }
let keys: Keys
const accountOptions: ClassifyProtectedV4Options = { accountKeyIds: () => accountPgpKeyIds(keys.accountArmor) }

beforeAll(async () => {
  const pair = (name: string) => generateKey({ type: 'curve25519', userIDs: [{ name }], format: 'object' })
  const account = (await pair('account')).publicKey
  const other = (await pair('other')).publicKey
  const old = (await pair('old')).publicKey
  keys = { account, accountArmor: account.armor(), other, old }
})

function attachOriginStore(): () => void {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB')
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: new IDBFactory() })
  return () => {
    switchVoiceV4RecipientAccount(undefined)
    if (previous) Object.defineProperty(globalThis, 'indexedDB', previous)
    else delete (globalThis as { indexedDB?: InstanceType<typeof IDBFactory> }).indexedDB
  }
}

async function fixture(now = NOW) {
  const store = createBrowserVoiceEphemeralV4()
  const offer = await createOfferV4(sign(caller), callee.address, store,{cv:RELAYS[0],cV:RELAYS[1]}, now)
  return { store, offer }
}

function controlFrame(offer: { callId: string; sessionId: string; expiresAt: number }, type: string, reason?: string) {
  return {
    type, proto: 4, callId: offer.callId, sessionId: offer.sessionId,
    from: callee.address.toLowerCase(), to: caller.address.toLowerCase(),
    createdAt: LATER, expiresAt: offer.expiresAt, timestamp: LATER,
    ...(reason ? { reason } : {}),
  }
}

async function armorOf(key: PublicKey, text: string, wildcard = false): Promise<string> {
  return encrypt({ message: await createMessage({ text }), encryptionKeys: key, wildcard })
}

let detachOriginStore: (() => void) | undefined
beforeEach(() => { detachOriginStore = attachOriginStore() })
afterEach(() => {
  detachOriginStore?.()
  detachOriginStore = undefined
})

describe('temporary-key control frames that no retained key can read', () => {
  test.each([
    ['ringing', 'voice_call_ringing_v1', undefined],
    ['reject', 'voice_call_reject_v1', 'declined'],
    ['timeout', 'voice_call_timeout_v1', 'timeout'],
    ['end', 'voice_end_v1', undefined],
  ])('a %s frame addressed to a key that is not retained is rejected and is not chat', async (_label, type, reason) => {
    const { offer } = await fixture()
    switchVoiceV4RecipientAccount(offer.from)
    const armor = await encryptForPeerTemporary(offer.cv, JSON.stringify(controlFrame(offer, type, reason)))
    expect(await classifyProtectedV4(armor, offer.to, offer.from, LATER, accountOptions)).toEqual({ kind: 'rejected' })
  })

  test('the same frame keeps the chat classification when the account key set is not supplied', async () => {
    const { offer } = await fixture()
    switchVoiceV4RecipientAccount(offer.from)
    const armor = await encryptForPeerTemporary(offer.cv, JSON.stringify(controlFrame(offer, 'voice_call_ringing_v1')))
    expect(await classifyProtectedV4(armor, offer.to, offer.from, LATER)).toEqual({ kind: 'chat' })
  })

  test('a frame whose key was retained and then expired is rejected once its record has lapsed', async () => {
    const { store, offer } = await fixture()
    switchVoiceV4RecipientAccount(offer.from)
    expect(await retainOutgoingV4(offer, store, NOW)).toBe(true)
    const armor = await encryptForPeerTemporary(offer.cV, JSON.stringify(controlFrame(offer, 'voice_end_v1')))
    forgetOutgoingV4(offer.callId)
    await Promise.all([offer.cv, offer.cV].map(({ sid }) => store.forget({ sid })))
    expect(await classifyProtectedV4(armor, offer.to, offer.from, offer.expiresAt, accountOptions)).toEqual({ kind: 'retired' })
    expect(await classifyProtectedV4(armor, offer.to, offer.from, offer.expiresAt + 1, accountOptions)).toEqual({ kind: 'rejected' })
    expect(await classifyProtectedV4(armor, offer.to, offer.from, offer.expiresAt + 1)).toEqual({ kind: 'chat' })
  })
})

describe('frames that must stay chat', () => {
  test('ordinary chat text is not an armor and stays chat', async () => {
    const { offer } = await fixture()
    switchVoiceV4RecipientAccount(offer.from)
    expect(await classifyProtectedV4('ordinary chat text', offer.to, offer.from, LATER, accountOptions)).toEqual({ kind: 'chat' })
  })

  test('armor encrypted to the account subkey stays chat', async () => {
    const { offer } = await fixture()
    switchVoiceV4RecipientAccount(offer.from)
    const armor = await armorOf(keys.account, 'ordinary chat body')
    expect(await classifyProtectedV4(armor, offer.to, offer.from, LATER, accountOptions)).toEqual({ kind: 'chat' })
  })

  test('an anonymous (wildcard) recipient stays chat, to the account key or to another key', async () => {
    const { offer } = await fixture()
    switchVoiceV4RecipientAccount(offer.from)
    const toAccount = await armorOf(keys.account, 'wildcard to account', true)
    const toOther = await armorOf(keys.other, 'wildcard to other', true)
    expect((await voiceV4RawRecipientIds(toAccount))).toEqual([ZERO_KEY_ID])
    expect(await classifyProtectedV4(toAccount, offer.to, offer.from, LATER, accountOptions)).toEqual({ kind: 'chat' })
    expect(await classifyProtectedV4(toOther, offer.to, offer.from, LATER, accountOptions)).toEqual({ kind: 'chat' })
  })

  test('a multi-recipient armor that includes an account key stays chat', async () => {
    const { offer } = await fixture()
    switchVoiceV4RecipientAccount(offer.from)
    const armor = await encrypt({
      message: await createMessage({ text: 'shared body' }),
      encryptionKeys: [keys.other, keys.account],
    })
    expect(await classifyProtectedV4(armor, offer.to, offer.from, LATER, accountOptions)).toEqual({ kind: 'chat' })
  })

  test.each([
    ['the key set is absent (undefined)', async () => undefined],
    ['the cache is empty', () => accountPgpKeyIds('')],
    ['the cached material cannot be parsed', () => accountPgpKeyIds('not an armored key')],
    ['the provider throws', () => Promise.reject(new Error('synthetic provider failure'))],
  ])('when %s, an unknown temporary-key frame stays chat', async (_label, accountKeyIds) => {
    const { offer } = await fixture()
    switchVoiceV4RecipientAccount(offer.from)
    const armor = await encryptForPeerTemporary(offer.cv, JSON.stringify(controlFrame(offer, 'voice_call_ringing_v1')))
    expect(await classifyProtectedV4(armor, offer.to, offer.from, LATER, { accountKeyIds })).toEqual({ kind: 'chat' })
  })

  test('when the account is not the current recipient scope, the frame stays chat', async () => {
    const { offer } = await fixture()
    switchVoiceV4RecipientAccount(offer.from)
    const armor = await encryptForPeerTemporary(offer.cv, JSON.stringify(controlFrame(offer, 'voice_call_ringing_v1')))
    expect(await classifyProtectedV4(armor, offer.to, callee.address.toLowerCase(), LATER, accountOptions)).toEqual({ kind: 'chat' })
  })

  test('a frame to a retained temporary key keeps the protected path', async () => {
    const { store, offer } = await fixture()
    const accept = await createAcceptV4(sign(callee), offer, createBrowserVoiceEphemeralV4(),{ev:RELAYS[2],eV:RELAYS[3]}, LATER)
    switchVoiceV4RecipientAccount(offer.from)
    expect(await retainOutgoingV4(offer, store, NOW)).toBe(true)
    try {
      const ringing = controlFrame(offer, 'voice_call_ringing_v1')
      const armor = await encryptForPeerTemporary(offer.cv, JSON.stringify(ringing))
      expect(await classifyProtectedV4(armor, offer.to, offer.from, LATER, accountOptions)).toEqual({ kind: 'signal', signal: ringing })
      const acceptArmor = await encryptForPeerTemporary(offer.cv, JSON.stringify(accept))
      expect(await classifyProtectedV4(acceptArmor, offer.to, offer.from, LATER, accountOptions)).toEqual({ kind: 'signal', signal: accept })
    } finally {
      forgetOutgoingV4(offer.callId)
    }
  })
})

describe('recipient ID reader', () => {
  test('returns every ID as written, the anonymous wildcard included, and undefined for text that is not an armor', async () => {
    const armor = await armorOf(keys.account, 'id probe')
    const ids = await voiceV4RawRecipientIds(armor)
    expect(ids).toHaveLength(1)
    expect(ids![0]).toMatch(/^[0-9a-f]{16}$/)
    expect((await accountPgpKeyIds(keys.accountArmor))?.has(ids![0])).toBe(true)
    expect(await voiceV4RawRecipientIds('not an armor')).toBeUndefined()
  })
})
