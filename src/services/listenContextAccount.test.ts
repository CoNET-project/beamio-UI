/**
 * @jest-environment node
 */
// What the page keeps of a listen belongs to the account it was planned for. The real initChat of chat.ts and the real shell start plan a
// listen for one account; then the page's account changes. The native identity, node list, listen start, chain read and the native post
// are doubles; keys are generated here.
const nodeUtil = require('util')
Object.assign(globalThis, { TextEncoder: nodeUtil.TextEncoder, TextDecoder: nodeUtil.TextDecoder }, require('stream/web'))
if (!(globalThis as { crypto?: { subtle?: unknown } }).crypto?.subtle) (globalThis as unknown as { crypto: unknown }).crypto = require('crypto').webcrypto

const A_PRIVATE_KEY = '0x' + 'a1'.repeat(32)
const B_PRIVATE_KEY = '0x' + 'b2'.repeat(32)
const ActualWallet = jest.requireActual('ethers').ethers.Wallet
const A = new ActualWallet(A_PRIVATE_KEY).address
const B = new ActualWallet(B_PRIVATE_KEY).address
const mockState = { eoa: '', routes: {} as Record<string, string>, nodes: [] as unknown[], excluded: [] as string[][], chain: null as null | (() => Promise<unknown>), reads: [] as string[], listens: 0, shell: true }

const deepStub = () => new Proxy({}, { get: (_t, k) => (k === '__esModule' ? true : jest.fn()) })
jest.mock('@/workers/appDaemon/client', () => deepStub())
jest.mock('@/workers/beamioTag/client', () => deepStub())
jest.mock('@/services/chatMediaWorkerBridge', () => deepStub())
jest.mock('@/services/argon2WorkerBridge', () => deepStub())
jest.mock('pdfjs-dist', () => deepStub())
jest.mock('@/services/passcode/chatAccessGuard', () => ({ chatAccessRefused: () => false }))
jest.mock('@/services/chatWorkerBridge', () => {
	const stubs: Record<string, unknown> = {
		boundAccountOfActiveClient: () => null,
		startWorkerGossipListen: async () => { mockState.listens += 1; return true },
	}
	return new Proxy(stubs, { get: (t, k) => (k === '__esModule' ? true : (t[k as string] ??= jest.fn())) })
})
jest.mock('@/services/shellChatCapability', () => ({ ensureShellChatState: async () => 'native_chat', isShellContext: () => mockState.shell, onShellChatCapabilityResolved: () => () => undefined, shellChatBlockedNow: () => false }))
jest.mock('./nativeIdentityPublic', () => ({
	...jest.requireActual('./nativeIdentityPublic'),
	readNativeIdentityPublic: async () => ({ kind: 'ok', eoa: mockState.eoa, accountKey: `${mockState.eoa}:default`, pgpReady: true, pgpPublicKeyArmored: 'synthetic', ownRouteArmoredPublicKey: mockState.routes[mockState.eoa] }),
	shellPublicEoaOrEmpty: () => mockState.eoa,
}))
jest.mock('./coNETNodeRead', () => ({ ...jest.requireActual('./coNETNodeRead'), loadCoNETNodesOutcome: async () => ({ ok: true, nodes: mockState.nodes }), readNodeListForInit: async () => mockState.nodes }))
jest.mock('@/services/nativeSigning', () => ({ signAccountMessageFor: async () => '0xsig' }))
jest.mock('@/services/gossipAckSign', () => ({ ...jest.requireActual('@/services/gossipAckSign'), accountEoaFor: () => mockState.eoa }))
jest.mock('@conet.project/chat-sdk', () => ({ ...jest.requireActual('@conet.project/chat-sdk'), hasEntryPgpKey: () => true, wrapArmorToEntryRoute: async (a: string) => a, wrapArmorToMailboxWork: async (a: string) => a }))
jest.mock('@/services/mailboxProbeSigning', () => ({ probeHasSigner: () => true, signMailboxProbe: async () => ({ message: '{}', signMessage: '0xsig' }) }))
jest.mock('@/utils/cashTreesNativeNfc', () => ({
	...jest.requireActual('@/utils/cashTreesNativeNfc'),
	isCashTreesNativeWebView: () => mockState.shell,
	setNativeVoiceRelayNodes: () => undefined,
	postNativePgpCiphertext: async (_a: string, excludeIps: string[]) => { mockState.excluded.push([...excludeIps].sort()); return { ok: true, status: 200, body: JSON.stringify({ ok: true, online: true, nativeWakeable: true }) } },
}))
jest.mock('ethers', () => {
	const actual = jest.requireActual('ethers')
	class Contract {
		searchKey(wallet: string) { mockState.reads.push(String(wallet).toLowerCase()); return mockState.chain!() }
	}
	return { ...actual, ethers: { ...actual.ethers, Contract } }
})

import { generateKey } from 'openpgp'
import * as fs from 'fs'
import * as path from 'path'

const key = async (name: string) => (await generateKey({ type: 'ecc', curve: 'curve25519', userIDs: [{ name }] })).publicKey.replace(/\r/g, '').trim()
let peerRoute = ''
const node = (domain: string, ip: string, armoredPublicKey: string) => ({ domain, ip_addr: ip, region: 'x', armoredPublicKey, nftNumber: '1', pgpKeyID: '' })
const noop = () => undefined
const setPageAccount = (eoa: string) => {
	mockState.eoa = eoa
	const privateKeyArmor = eoa === A ? A_PRIVATE_KEY : B_PRIVATE_KEY
	const { setCoNET_Data } = require('@/utils/globals') as typeof import('@/utils/globals')
	setCoNET_Data({ profiles: [{ keyID: eoa, privateKeyArmor, publicKeyArmor: mockState.routes[eoa], chats: [] }] } as any)
}
jest.setTimeout(60_000)

beforeAll(async () => {
	mockState.routes = { [A]: await key('a'), [B]: await key('b') }
	peerRoute = await key('peer')
	mockState.nodes = [node('boxa', '10.0.0.1', mockState.routes[A]), node('boxb', '10.0.0.2', mockState.routes[B]), node('peerbox', '10.0.0.3', peerRoute), node('e1', '10.0.1.1', 'k1'), node('e2', '10.0.1.2', 'k2')]
	const store = new Map<string, string>()
	;(globalThis as any).localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) }
	;(globalThis as any).fetch = async () => ({ ok: true, status: 200, text: async () => '' })
})

it('after the account changes, the earlier account\'s listen counts for nothing until the page returns to it', async () => {
	const chat = require('./chat') as typeof import('./chat')
	const query = () => chat.queryMailboxWalletOnline({ targetWallet: '0xcccc000000000000000000000000000000000003', routerArmoredPublicKey: peerRoute, privateKeyArmor: '', entryNodes: mockState.nodes as never[], mailboxDomains: new Set(['peerbox']) })

	mockState.eoa = A
	mockState.chain = async () => { throw new Error('not expected') }
	mockState.shell = true
	await chat.initChat(noop, noop, noop, false, noop)
	expect(mockState.listens).toBe(1)
	expect([...chat.getGossipDeliveryAckContext()!.mailboxDomains]).toEqual(['boxa'])
	await expect(query()).resolves.toMatchObject({ ok: true })
	expect(mockState.excluded).toEqual([['10.0.0.1', '10.0.0.3']])
	expect(mockState.reads).toEqual([])

	// the page is on another account and that account's listen is not up
	mockState.eoa = B
	mockState.excluded = []
	expect(chat.getGossipDeliveryAckContext()).toBeNull()
	await expect(query()).resolves.toBeNull()
	expect(mockState.excluded).toEqual([])
	expect(mockState.reads.length).toBeGreaterThan(0)
	expect(mockState.reads.every((w) => w === B.toLowerCase())).toBe(true)

	// back on the first account its listen counts again
	mockState.eoa = A
	mockState.reads = []
	expect(chat.getGossipDeliveryAckContext()).not.toBeNull()
	await expect(query()).resolves.toMatchObject({ ok: true })
	expect(mockState.excluded).toEqual([['10.0.0.1', '10.0.0.3']])
	expect(mockState.reads).toEqual([])
})

it('the other account reads its own mailbox from the chain and leaves that one out', async () => {
	jest.resetModules()
	const chat = require('./chat') as typeof import('./chat')
	mockState.shell = true
	mockState.eoa = A
	mockState.excluded = []
	mockState.reads = []
	await chat.initChat(noop, noop, noop, false, noop)
	mockState.eoa = B
	mockState.chain = async () => ({ routePgpKeyID: '0123456789abcdef', routePublicKeyArmored: Buffer.from(mockState.routes[B]).toString('base64') })
	await expect(chat.queryMailboxNativeWakeable({ targetWallet: '0xcccc000000000000000000000000000000000003', routerArmoredPublicKey: peerRoute, privateKeyArmor: '', entryNodes: mockState.nodes as never[], mailboxDomains: new Set(['peerbox']) })).resolves.toMatchObject({ ok: true })
	expect(mockState.excluded).toEqual([['10.0.0.2', '10.0.0.3']])
})

it('a page send leaves out the listen\'s own mailbox only while the page is on that account', async () => {
	jest.resetModules()
	const chat = require('./chat') as typeof import('./chat')
	mockState.shell = true
	mockState.eoa = A
	await chat.initChat(noop, noop, noop, false, noop)
	mockState.shell = false
	setPageAccount(A)
	const posted: string[] = []
	;(globalThis as any).fetch = async (url: string, init?: { method?: string }) => {
		if (init?.method === 'POST') posted.push(new URL(url).hostname.split('.')[0])
		return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true }) }
	}
	const recipient = await key('recipient')
	// the only node besides the recipient's mailbox is the one that serves the listen
	const list = [node('boxa', '10.0.0.1', mockState.routes[A]), node('peerbox', '10.0.0.3', peerRoute)] as never[]
	const send = () => chat.sendMessage(recipient, 'synthetic', 'KEY', list, { recipientRouteArmored: peerRoute })
	await expect(send()).resolves.toBe(false)
	expect(posted).toEqual([])
	// another account: that listen says nothing about it, and the send goes as it does before a listen is planned
	setPageAccount(B)
	await send()
	expect(posted).toEqual(['boxa'])
	mockState.shell = true
})

describe('the paths this file does not run (source pins)', () => {
	const chat = fs.readFileSync(path.join(__dirname, 'chat.ts'), 'utf8')
	it('both places that create the context record its account', () => {
		expect(chat).toContain('ownerEoa: plan.account.toLowerCase(),')
		expect(chat).toContain("ownerEoa: (accountEoaFor(privateKeyArmor) || '').toLowerCase(),")
	})
	it('the route alignment reads and rewrites the context of its own wallet only', () => {
		expect(chat).toContain("const live = mailboxKeyId(listenContextOf(wallet)?.mailboxDomains?.[0] || '')")
		expect(chat).toContain('if (workerMatches && gossipDeliveryAckContext) {\n		if (listenContextOf(wallet)) {')
		expect(chat).toContain('if (gossipDeliveryAckContext && listenContextOf(wallet)) {')
	})
})
