/**
 * @jest-environment node
 *
 * Test-owned fault injection: mockWrapRejectedPublicKeys makes the observation
 * wrapper reject only selected entry public keys. Every other wrap delegates to
 * the real chat-sdk implementation; this does not mock product modules.
 */
const nodeUtil = require('util')
Object.assign(globalThis, { TextEncoder: nodeUtil.TextEncoder, TextDecoder: nodeUtil.TextDecoder }, require('stream/web'))
if (!(globalThis as { crypto?: { subtle?: unknown } }).crypto?.subtle) {
  (globalThis as unknown as { crypto: unknown }).crypto = require('crypto').webcrypto
}

const mockRecorder = {
  keyChecks: [] as Array<{ domain: string; hasKey: boolean }>,
  wrapAttempts: [] as string[],
  wrapResults: [] as Array<{ key: string; ok: boolean }>,
  rejectedPublicKeys: new Set<string>(),
  signCommands: [] as string[],
}
const mockEoa = '0x' + '00'.repeat(19) + 'aa'
const mockShell = { on: false }
const mockChain = { answer: null as null | (() => Promise<unknown>) }

const deepStub = () => new Proxy({}, { get: (_t, k) => (k === '__esModule' ? true : jest.fn()) })
jest.mock('@/services/chatWorkerBridge', () => deepStub())
jest.mock('@/services/chatMediaWorkerBridge', () => deepStub())
jest.mock('@/services/argon2WorkerBridge', () => deepStub())
jest.mock('@/workers/beamioTag/client', () => deepStub())
jest.mock('@/workers/appDaemon/client', () => deepStub())
jest.mock('pdfjs-dist', () => deepStub())
jest.mock('@/services/passcode/chatAccessGuard', () => ({ chatAccessRefused: () => false }))
jest.mock('@/services/nativeSigning', () => ({ signAccountMessageFor: async () => '0xsig' }))
jest.mock('@/services/gossipAckSign', () => ({ accountEoaFor: () => mockEoa }))
jest.mock('@conet.project/chat-sdk', () => {
  const actual = jest.requireActual('@conet.project/chat-sdk')
  return {
    ...actual,
    hasEntryPgpKey: (node: { domain: string; armoredPublicKey?: string } | null | undefined) => {
      const hasKey = actual.hasEntryPgpKey(node)
      mockRecorder.keyChecks.push({ domain: node?.domain ?? '', hasKey })
      return hasKey
    },
    wrapArmorToEntryRoute: async (innerArmor: string, publicKey: string) => {
      mockRecorder.wrapAttempts.push(publicKey)
      if (mockRecorder.rejectedPublicKeys.has(publicKey)) {
        mockRecorder.wrapResults.push({ key: publicKey, ok: false })
        throw new Error('test-injected entry wrap rejection')
      }
      try {
        const wrapped = await actual.wrapArmorToEntryRoute(innerArmor, publicKey)
        mockRecorder.wrapResults.push({ key: publicKey, ok: true })
        return wrapped
      } catch (error) {
        mockRecorder.wrapResults.push({ key: publicKey, ok: false })
        throw error
      }
    },
  }
})
jest.mock('./nativeIdentityPublic', () => ({
  ...jest.requireActual('./nativeIdentityPublic'),
  shellPublicEoaOrEmpty: () => (mockShell.on ? mockEoa : ''),
}))
jest.mock('@/services/mailboxProbeSigning', () => ({
  probeHasSigner: () => true,
  signMailboxProbe: async (command: string) => {
    mockRecorder.signCommands.push(command)
    return { message: JSON.stringify({ command }), signMessage: '0xsig' }
  },
}))
jest.mock('@/utils/cashTreesNativeNfc', () => {
  const actual = jest.requireActual('@/utils/cashTreesNativeNfc')
  return { ...actual, isCashTreesNativeWebView: () => mockShell.on }
})
jest.mock('ethers', () => {
  const actual = jest.requireActual('ethers')
  class Contract {
    searchKey() { return mockChain.answer!() }
  }
  return { ...actual, ethers: { ...actual.ethers, Contract } }
})

import { decrypt, generateKey, readMessage, readPrivateKey } from 'openpgp'

const TARGET_WALLET = '0xcccc000000000000000000000000000000000003'
type Pair = { publicKey: string; privateKey: string }
const keyPairs = new Map<string, Pair>()
let ownPublicKey = ''
let peerPair: Pair
const keyPair = async (name: string): Promise<Pair> => {
  const pair = await generateKey({ type: 'ecc', curve: 'curve25519', userIDs: [{ name }] })
  return { publicKey: pair.publicKey.replace(/\r/g, '').trim(), privateKey: pair.privateKey }
}

const node = (domain: string, publicKey: string) => ({
  domain,
  ip_addr: '10.0.0.1',
  region: 'test',
  armoredPublicKey: publicKey,
  nftNumber: '1',
  pgpKeyID: '',
})
const entryNodes = () => [
  node('ownbox', ownPublicKey),
  node('peerbox', peerPair.publicKey),
  node('entry-a', keyPairs.get('entry-a')!.publicKey),
  node('entry-b', keyPairs.get('entry-b')!.publicKey),
]
const businessPosts: Array<{ host: string; body: string }> = []
const healthGets: string[] = []
const store = new Map<string, string>()

beforeAll(async () => {
  const own = await keyPair('own-mailbox')
  peerPair = await keyPair('peer-mailbox')
  ownPublicKey = own.publicKey
  keyPairs.set('entry-a', await keyPair('entry-a'))
  keyPairs.set('entry-b', await keyPair('entry-b'))
})

beforeEach(() => {
  jest.resetModules()
  businessPosts.length = 0
  healthGets.length = 0
  store.clear()
  mockRecorder.keyChecks.length = 0
  mockRecorder.wrapAttempts.length = 0
  mockRecorder.wrapResults.length = 0
  mockRecorder.rejectedPublicKeys.clear()
  mockRecorder.signCommands.length = 0
  mockShell.on = false
  mockChain.answer = async () => { throw new Error('chain not set') }
  store.set('beamio.ownChatMailbox.v1', JSON.stringify({
    wallet: mockEoa,
    chainId: 'abc',
    armor: ownPublicKey,
    at: 1,
  }))
  ;(globalThis as any).localStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  }
  ;(globalThis as any).fetch = async (url: string, init?: { method?: string; body?: string }) => {
    const host = new URL(url).hostname
    if (init?.method === 'POST') businessPosts.push({ host, body: init.body ?? '' })
    else healthGets.push(host)
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ ok: true, online: true, nativeWakeable: true }),
    }
  }
})

jest.setTimeout(60_000)

const query = async (name: 'queryMailboxWalletOnline' | 'queryMailboxNativeWakeable', nodes = entryNodes()) => {
  const chat = require('./chat')
  return chat[name]({
    targetWallet: TARGET_WALLET,
    routerArmoredPublicKey: peerPair.publicKey,
    privateKeyArmor: 'KEY',
    entryNodes: nodes,
    mailboxDomains: new Set(['peerbox']),
  })
}
const publicKeyForHost = (host: string) => keyPairs.get(host.split('.')[0])!
const commandForPost = async (post: { host: string; body: string }) => {
  const outerArmor = JSON.parse(post.body).data as string
  const outerKey = await readPrivateKey({ armoredKey: publicKeyForHost(post.host).privateKey })
  const outer = await decrypt({ message: await readMessage({ armoredMessage: outerArmor }), decryptionKeys: outerKey })
  const innerKey = await readPrivateKey({ armoredKey: peerPair.privateKey })
  const inner = await decrypt({ message: await readMessage({ armoredMessage: outer.data }), decryptionKeys: innerKey })
  const envelope = JSON.parse(Buffer.from(inner.data, 'base64').toString('utf8'))
  return JSON.parse(envelope.message).command as string
}
const assertPostsAreTargetWrapped = async (expectedCommand: string) => {
  expect(businessPosts).toHaveLength(2)
  expect(businessPosts.map(post => post.host).sort()).toEqual(['entry-a.conet.network', 'entry-b.conet.network'])
  const commands = await Promise.all(businessPosts.map(commandForPost))
  expect(commands).toEqual([expectedCommand, expectedCommand])
  for (const post of businessPosts) {
    const outerArmor = JSON.parse(post.body).data as string
    const correct = await commandForPost(post)
    expect(correct).toBe(expectedCommand)
    const wrongPair = publicKeyForHost(post.host === 'entry-a.conet.network' ? 'entry-b.conet.network' : 'entry-a.conet.network')
    await expect(decrypt({
      message: await readMessage({ armoredMessage: outerArmor }),
      decryptionKeys: await readPrivateKey({ armoredKey: wrongPair.privateKey }),
    })).rejects.toThrow()
  }
}

const cases = [
  { name: 'queryMailboxWalletOnline', command: 'wallet_online_query' },
  { name: 'queryMailboxNativeWakeable', command: 'wallet_native_wake_query' },
] as const

for (const item of cases) {
  describe(item.name, () => {
    it('sends the matching command through both selected target entries', async () => {
      await expect(query(item.name)).resolves.toMatchObject({ ok: true })
      expect(mockRecorder.signCommands).toEqual([item.command])
      await assertPostsAreTargetWrapped(item.command)
    })

    it('skips an entry without a PGP key before wrapping or POST', async () => {
      const list = [...entryNodes(), node('entry-no-key', '')] as never[]
      await expect(query(item.name, list)).resolves.toMatchObject({ ok: true })
      expect(mockRecorder.keyChecks).toContainEqual({ domain: 'entry-no-key', hasKey: false })
      expect(mockRecorder.wrapAttempts).toHaveLength(2)
      expect(businessPosts.map(post => post.host).sort()).toEqual(['entry-a.conet.network', 'entry-b.conet.network'])
      expect(businessPosts.some(post => post.host === 'entry-no-key.conet.network')).toBe(false)
    })

    it('independently wraps each raw POST to its own target key without duplicates', async () => {
      await expect(query(item.name)).resolves.toMatchObject({ ok: true })
      expect(mockRecorder.wrapAttempts.slice().sort()).toEqual([
        keyPairs.get('entry-a')!.publicKey,
        keyPairs.get('entry-b')!.publicKey,
      ].sort())
      expect(mockRecorder.wrapResults.every(result => result.ok)).toBe(true)
      await assertPostsAreTargetWrapped(item.command)
      expect(new Set(businessPosts.map(post => post.host)).size).toBe(2)
      expect(businessPosts.every(post => JSON.parse(post.body).data.includes('BEGIN PGP MESSAGE'))).toBe(true)
    })

    it('does not POST a target whose wrap fails while the other target succeeds', async () => {
      mockRecorder.rejectedPublicKeys.add(keyPairs.get('entry-a')!.publicKey)
      await expect(query(item.name)).resolves.toMatchObject({ ok: true })
      expect(mockRecorder.wrapResults).toContainEqual({ key: keyPairs.get('entry-a')!.publicKey, ok: false })
      expect(businessPosts.map(post => post.host)).toEqual(['entry-b.conet.network'])
      expect(await commandForPost(businessPosts[0])).toBe(item.command)
    })

    it('returns unconfirmed and sends no business POSTs when every wrap fails', async () => {
      mockRecorder.rejectedPublicKeys.add(keyPairs.get('entry-a')!.publicKey)
      mockRecorder.rejectedPublicKeys.add(keyPairs.get('entry-b')!.publicKey)
      await expect(query(item.name)).resolves.toBeNull()
      expect(mockRecorder.wrapAttempts.length).toBeGreaterThan(0)
      expect(mockRecorder.wrapResults.filter(result => !result.ok)).toHaveLength(2)
      expect(businessPosts).toEqual([])
    })
  })
}
