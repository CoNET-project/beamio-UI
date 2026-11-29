/**
 * @jest-environment node
 */
// The two real mailbox queries of chat.ts: which entries they post to. The network is a stub that records the host; keys are generated here.
const nodeUtil = require('util')
Object.assign(globalThis, { TextEncoder: nodeUtil.TextEncoder, TextDecoder: nodeUtil.TextDecoder }, require('stream/web'))
if (!(globalThis as { crypto?: { subtle?: unknown } }).crypto?.subtle) (globalThis as unknown as { crypto: unknown }).crypto = require('crypto').webcrypto

const deepStub = () => new Proxy({}, { get: (_t, k) => (k === '__esModule' ? true : jest.fn()) })
jest.mock('@/services/chatWorkerBridge', () => deepStub())
jest.mock('@/services/chatMediaWorkerBridge', () => deepStub())
jest.mock('@/services/argon2WorkerBridge', () => deepStub())
jest.mock('@/workers/beamioTag/client', () => deepStub())
jest.mock('@/workers/appDaemon/client', () => deepStub())
jest.mock('pdfjs-dist', () => deepStub())
jest.mock('@/services/passcode/chatAccessGuard', () => ({ chatAccessRefused: () => false }))
jest.mock('@/services/nativeSigning', () => ({ signAccountMessageFor: async () => '0xsig' }))
const mockEoa = '0x' + '00'.repeat(19) + 'aa'
jest.mock('@/services/gossipAckSign', () => ({ accountEoaFor: () => mockEoa }))
jest.mock('@conet.project/chat-sdk', () => ({ hasEntryPgpKey: () => true, wrapArmorToEntryRoute: async (a: string) => a, wrapArmorToMailboxWork: async (a: string) => a }))
const mockShell = { on: false, excluded: [] as string[][] }
jest.mock('./nativeIdentityPublic', () => ({ ...jest.requireActual('./nativeIdentityPublic'), shellPublicEoaOrEmpty: () => (mockShell.on ? mockEoa : '') }))
jest.mock('@/services/mailboxProbeSigning', () => ({ probeHasSigner: () => true, signMailboxProbe: async () => ({ message: '{}', signMessage: '0xsig' }) }))
jest.mock('@/utils/cashTreesNativeNfc', () => {
	const actual = jest.requireActual('@/utils/cashTreesNativeNfc')
	return {
		...actual,
		isCashTreesNativeWebView: () => mockShell.on,
		postNativePgpCiphertext: async (_armor: string, excludeIps: string[]) => {
			mockShell.excluded.push([...excludeIps].sort())
			return { ok: true, status: 200, body: JSON.stringify({ ok: true, online: true, nativeWakeable: true }) }
		},
	}
})
const mockChain = { answer: null as null | (() => Promise<unknown>), reads: 0 }
jest.mock('ethers', () => {
	const actual = jest.requireActual('ethers')
	class Contract {
		searchKey() { mockChain.reads += 1; return mockChain.answer!() }
	}
	return { ...actual, ethers: { ...actual.ethers, Contract } }
})

import { generateKey } from 'openpgp'

const PEER_WALLET = '0xcccc000000000000000000000000000000000003'
let ownRoute = ''
let peerRoute = ''
const key = async (name: string) => (await generateKey({ type: 'ecc', curve: 'curve25519', userIDs: [{ name }] })).publicKey.replace(/\r/g, '').trim()
beforeAll(async () => {
	ownRoute = await key('own')
	peerRoute = await key('peer')
})

const node = (domain: string, ip: string, armoredPublicKey: string) => ({ domain, ip_addr: ip, region: 'x', armoredPublicKey, nftNumber: '1', pgpKeyID: '' })
const nodes = (others: boolean) => [
	node('own1', '10.0.0.1', ownRoute), node('own2', '10.0.0.2', ownRoute), node('peerbox', '10.0.0.3', peerRoute),
	...(others ? [node('e1', '10.0.1.1', 'k1'), node('e2', '10.0.1.2', 'k2')] : []),
] as never[]

const posted: string[] = []
const store = new Map<string, string>()
beforeEach(() => {
	jest.resetModules()
	posted.length = 0
	store.clear()
	mockShell.on = false
	mockShell.excluded = []
	mockChain.reads = 0
	mockChain.answer = async () => { throw new Error('chain not set') }
	;(globalThis as any).localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) }
	;(globalThis as any).fetch = async (url: string, init?: { method?: string }) => {
		if (init?.method === 'POST') posted.push(new URL(url).hostname.split('.')[0])
		return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, online: true, nativeWakeable: true }) }
	}
})

const holdCache = () => store.set('beamio.ownChatMailbox.v1', JSON.stringify({ wallet: mockEoa, chainId: 'abc', armor: ownRoute, at: 1 }))
const chainSays = (route: string, id: string) => { mockChain.answer = async () => ({ routePgpKeyID: id, routePublicKeyArmored: route ? Buffer.from(route).toString('base64') : '' }) }

jest.setTimeout(60_000)

for (const name of ['queryMailboxWalletOnline', 'queryMailboxNativeWakeable'] as const) {
	describe(name, () => {
		const ask = async (others = true, list?: never[]) => {
			const chat = require('./chat')
			return chat[name]({ targetWallet: PEER_WALLET, routerArmoredPublicKey: peerRoute, privateKeyArmor: 'KEY', entryNodes: list ?? nodes(others), mailboxDomains: new Set(['peerbox']) })
		}
		it('posts to neither the contact\'s mailbox nor this account\'s own', async () => {
			holdCache()
			for (let i = 0; i < 8; i += 1) await ask()
			expect(posted.length).toBeGreaterThan(0)
			expect([...new Set(posted)].sort()).toEqual(['e1', 'e2'])
		})
		it('posts nothing when only those two are in the node list', async () => {
			holdCache()
			await expect(ask(false)).resolves.toBeNull()
			expect(posted).toEqual([])
		})
		it('posts nothing while the own mailbox cannot be read', async () => {
			await expect(ask()).resolves.toBeNull()
			expect(posted).toEqual([])
		})
		it('posts nothing while the account has a mailbox whose route key is not readable', async () => {
			chainSays('', '0123456789abcdef')
			await expect(ask()).resolves.toBeNull()
			expect(posted).toEqual([])
		})
		it('leaves out a mailbox it has to read from the chain first', async () => {
			chainSays(ownRoute, '0123456789abcdef')
			for (let i = 0; i < 6; i += 1) await ask()
			expect(posted.length).toBeGreaterThan(0)
			expect(posted.filter((d) => d !== 'e1' && d !== 'e2')).toEqual([])
		})
		it('asks as before when the chain confirms the account has no mailbox', async () => {
			chainSays('', '')
			await expect(ask()).resolves.toMatchObject({ ok: true })
			expect(posted.length).toBeGreaterThan(0)
			expect(posted).not.toContain('peerbox')
		})
		const ID = 'ABCDEF0123456789'
		for (const source of ['cached', 'chain'] as const) {
			const hold = () => (source === 'cached' ? store.set('beamio.ownChatMailbox.v1', JSON.stringify({ wallet: mockEoa, chainId: ID, armor: ownRoute, at: 1 })) : chainSays(ownRoute, ID))
			for (const [what, listed] of [['another key', 'stale-key'], ['no key', '']] as const) {
				it(`${source} record: leaves out the node named by the route key ID when the list gives it ${what}`, async () => {
					hold()
					const list = [node(ID, '10.0.0.9', listed), node('peerbox', '10.0.0.3', peerRoute), node('e1', '10.0.1.1', 'k1'), node('e2', '10.0.1.2', 'k2')] as never[]
					for (let i = 0; i < 8; i += 1) await ask(true, list)
					expect(posted.length).toBeGreaterThan(0)
					expect([...new Set(posted)].sort()).toEqual(['e1', 'e2'])
					mockShell.on = true
					await ask(true, list)
					expect(mockShell.excluded).toEqual([['10.0.0.3', '10.0.0.9']])
				})
			}
			it(`${source} record: posts nothing, and asks the shell nothing, when no node of the list is the mailbox's`, async () => {
				hold()
				const list = [node('peerbox', '10.0.0.3', peerRoute), node('e1', '10.0.1.1', 'k1'), node('e2', '10.0.1.2', 'k2')] as never[]
				await expect(ask(true, list)).resolves.toBeNull()
				mockShell.on = true
				await expect(ask(true, list)).resolves.toBeNull()
				expect(posted).toEqual([])
				expect(mockShell.excluded).toEqual([])
			})
		}
		it('gives the native shell both mailboxes to leave out', async () => {
			holdCache()
			mockShell.on = true
			await expect(ask()).resolves.toMatchObject({ ok: true })
			expect(mockShell.excluded).toEqual([['10.0.0.1', '10.0.0.2', '10.0.0.3']])
		})
	})
}
