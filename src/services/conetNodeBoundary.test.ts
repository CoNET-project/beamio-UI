/** @jest-environment node */
import { conetNodeUrl, pickVoiceV4Nodes, postArmorOneEntryAtATime } from '../../vendor/conet-chat-sdk/dist/nodes.js'
import { generateKey, readKey } from 'openpgp'
import type { NodeInfo } from '../../vendor/conet-chat-sdk/dist/types.js'
import { GuardianNodesMainnet, conetDepinProvider } from '@/utils/constants'
import { loadCoNETNodesOutcome, readVoiceV4NodeSnapshot } from './coNETNodeRead'
import { resetInfraNodeTableForTests, type ChainReader } from './infraNodeTable'

jest.mock('@/utils/constants', () => {
	const { Interface } = jest.requireActual('ethers')
	return {
		GuardianNodesMainnet: {
			getAllNodes: jest.fn(),
			target: '0xBC6b53065b5647261396d002bDBA0d3396E0722f',
			interface: new Interface([
				'function getAllNodes(uint256 start,uint256 length) view returns ((uint256 id,string PGP,string PGPKey,string ip_addr,string regionName)[] allNodes)',
			]),
		},
		conetDepinProvider: { getBlock: jest.fn(), send: jest.fn() },
	}
})

const STORAGE_ROOT = `0x${'ab'.repeat(32)}`
beforeEach(() => {
	// The verified table reads the storage root from the second RPC as well; the stub agrees with the primary answer used in each test.
	resetInfraNodeTableForTests({
		readers: {
			primary: conetDepinProvider as unknown as ChainReader,
			secondary: { getBlock: async () => null, send: async () => ({ storageHash: STORAGE_ROOT }) },
		},
	})
})

const invalid = [
	'outside.example/collect?', 'entry?next=outside.example', 'entry#suffix', 'entry@outside.example',
	'entry:443', 'entry:8443', 'entry%2Fpost', 'entry%40outside', 'entry\\suffix', 'entry\n',
	' entry', '-entry', 'entry-', 'entry_1', '', 'a'.repeat(64), 'node.conet.network',
	'NODE.CoNET.NeTWORK', 'NODE.OUTSIDE.EXAMPLE', '节点', 'ｅntry', 'XN--bcher-kva',
]
const node = (domain: string, armoredPublicKey = '-----BEGIN PGP PUBLIC KEY BLOCK-----') =>
	({ domain, armoredPublicKey }) as NodeInfo

test.each(invalid)('refuses a non-registry label %j before constructing a request', (domain) => {
	expect(conetNodeUrl(domain)).toBeNull()
})
test.each(['a', 'valid-entry-0', 'ABCDEF1234', 'a'.repeat(63)])('uses only the approved HTTPS origin for %j', (domain) => {
	const origin = 'https://' + domain.toLowerCase() + '.conet.network'
	expect(conetNodeUrl(domain)).toBe(origin + '/post')
	expect(conetNodeUrl(domain, '/')).toBe(origin + '/')
})
test('voice selection excludes mailbox labels regardless of case, deduplicates hosts, and keeps signed relay identifiers', () => {
	const mailboxKey = '-----BEGIN PGP PUBLIC KEY BLOCK-----\nmailbox'
	const valid = [node('ENT-1'), node('ENT-2')]
	expect(pickVoiceV4Nodes([
		node('MAILBOX', mailboxKey), node('mailbox'), ...valid, node('ent-1'), ...invalid.map(label => node(label)),
	], mailboxKey)).toEqual(valid)
})

test('shared chat probe and POST refuse redirects and never attempt an invalid node', async () => {
	const originalFetch = globalThis.fetch
	const fetch = jest.fn<Promise<Response>, [string, RequestInit?]>()
		.mockRejectedValueOnce(new TypeError('redirect disallowed'))
		.mockResolvedValueOnce({ok: true, status: 200, text: async () => '{"ok":true}'} as Response)
	globalThis.fetch = fetch as typeof globalThis.fetch
	try {
		const buildBody = jest.fn(async () => '{}')
		const nodes = [...invalid.map(label => node(label)), node('ENT-1')]
		expect(await postArmorOneEntryAtATime({ nodes, exclude: new Set(), buildBody })).toMatchObject({ok: true, attempts: 1})
		expect(fetch.mock.calls.map(([url, init]) => [url, init?.method, init?.redirect])).toEqual([
			['https://ent-1.conet.network/', 'GET', 'error'],
			['https://ent-1.conet.network/post', 'POST', 'error'],
		])
		expect(buildBody).toHaveBeenCalledTimes(1)
		fetch.mockClear()
		expect(await postArmorOneEntryAtATime({nodes: nodes.slice(0, -1), exclude: new Set(), buildBody}))
			.toMatchObject({ok: false, attempts: 0})
		expect(fetch).not.toHaveBeenCalled()
	} finally {
		globalThis.fetch = originalFetch
	}
})

test('registry reads preserve valid records, distinguish an empty roster, and report read failures', async () => {
	const getNodes = jest.mocked(GuardianNodesMainnet.getAllNodes)
	const key = Buffer.from('test public armor').toString('base64')
	getNodes.mockResolvedValueOnce([[1n, key, 'ENTRY-A', '192.0.2.1', 'test'], [2n, key, 'NODE.OUTSIDE.EXAMPLE', '192.0.2.2', 'test']])
	getNodes.mockResolvedValueOnce([])
	expect(await loadCoNETNodesOutcome()).toEqual({
		ok: true, nodes: [{domain: 'ENTRY-A', armoredPublicKey: 'test public armor', ip_addr: '192.0.2.1', nftNumber: 1, region: 'test'}],
	})
	getNodes.mockResolvedValue([])
	expect(await loadCoNETNodesOutcome()).toEqual({ok: true, nodes: []})
	getNodes.mockRejectedValueOnce(new Error('registry read failed'))
	expect(await loadCoNETNodesOutcome()).toEqual({ok: false})
})

const encodePage = (rows: unknown[]) => GuardianNodesMainnet.interface.encodeFunctionResult('getAllNodes', [rows])

test('Voice pins every page to the same canonical hash and rejects a table with no qualifying row', async () => {
	const blocks = jest.mocked(conetDepinProvider.getBlock)
	const rpc = jest.mocked(conetDepinProvider.send)
	const numeric = jest.mocked(GuardianNodesMainnet.getAllNodes)
	const hash = '0x' + 'a'.repeat(64)
	const block = { number: 42, hash } as never
	const signal = new AbortController().signal
	const unregisteredRows = Array.from({length:400}, (_, i) => [BigInt(i + 1), '', '', '192.0.2.1', 'test'])
	blocks.mockReset().mockResolvedValue(block)
	rpc.mockReset().mockResolvedValueOnce(encodePage(unregisteredRows)).mockResolvedValueOnce(encodePage([]))
	numeric.mockClear()
	expect(await readVoiceV4NodeSnapshot(Date.now() + 500, signal)).toBeNull()
	for (const [index, from] of [0, 400].entries()) {
		const [method, params] = rpc.mock.calls[index]
		expect(method).toBe('eth_call')
		expect(params).toEqual([{
			to: GuardianNodesMainnet.target,
			data: GuardianNodesMainnet.interface.encodeFunctionData('getAllNodes', [from, 400]),
		}, { blockHash:hash, requireCanonical:true }])
	}
	expect(numeric).not.toHaveBeenCalled()
	expect(blocks.mock.calls.map(([tag]) => tag)).toEqual(['latest', 42])
})

test.each([
	['unsupported object tag', -32602], ['unknown hash', -32001], ['non-canonical hash', -32000],
])('Voice returns UNKNOWN on %s without a block-number fallback or partial page', async (_name, code) => {
	const blocks = jest.mocked(conetDepinProvider.getBlock)
	const rpc = jest.mocked(conetDepinProvider.send)
	const numeric = jest.mocked(GuardianNodesMainnet.getAllNodes)
	const hash = '0x' + 'a'.repeat(64)
	const block = { number: 42, hash } as never
	const unregisteredRows = Array.from({length:400}, (_, i) => [BigInt(i + 1), '', '', '192.0.2.1', 'test'])
	blocks.mockReset().mockResolvedValue(block)
	rpc.mockReset().mockResolvedValueOnce(encodePage(unregisteredRows))
		.mockRejectedValueOnce(Object.assign(new Error('rpc failure'), {code}))
	numeric.mockClear()
	expect(await readVoiceV4NodeSnapshot(Date.now() + 500, new AbortController().signal)).toBeNull()
	expect(rpc).toHaveBeenCalledTimes(2)
	expect(rpc.mock.calls.map(([,params]) => (params as unknown[])[1])).toEqual([
		{ blockHash:hash, requireCanonical:true }, { blockHash:hash, requireCanonical:true },
	])
	expect(numeric).not.toHaveBeenCalled()
})

test('Voice returns UNKNOWN if the completed canonical roster is superseded before final verification', async () => {
	const blocks = jest.mocked(conetDepinProvider.getBlock)
	const rpc = jest.mocked(conetDepinProvider.send)
	blocks.mockReset().mockResolvedValueOnce({ number:42, hash:'0x' + 'a'.repeat(64) } as never)
		.mockResolvedValueOnce({ number:42, hash:'0x' + 'b'.repeat(64) } as never)
	rpc.mockReset().mockResolvedValueOnce(encodePage([]))
	expect(await readVoiceV4NodeSnapshot(Date.now() + 500, new AbortController().signal)).toBeNull()
})

test('Voice does not accept a registry result after its caller budget expires', async () => {
	const blocks = jest.mocked(conetDepinProvider.getBlock)
	const rpc = jest.mocked(conetDepinProvider.send)
	let resolveBlock!: (value: Awaited<ReturnType<typeof conetDepinProvider.getBlock>>) => void
	blocks.mockReset().mockImplementation(() => new Promise(resolve => { resolveBlock = resolve }))
	rpc.mockClear()
	const pending = readVoiceV4NodeSnapshot(Date.now() + 15, new AbortController().signal)
	expect(await pending).toBeNull()
	resolveBlock({ number: 42, hash: '0x' + 'a'.repeat(64) } as never)
	await Promise.resolve()
	expect(rpc).not.toHaveBeenCalled()
})

test('Voice does not query the registry once the budget timer has fired, even while the wall clock still reads before the deadline', async () => {
	const blocks = jest.mocked(conetDepinProvider.getBlock)
	const rpc = jest.mocked(conetDepinProvider.send)
	let resolveBlock!: (value: Awaited<ReturnType<typeof conetDepinProvider.getBlock>>) => void
	blocks.mockReset().mockImplementation(() => new Promise(resolve => { resolveBlock = resolve }))
	rpc.mockReset()
	const timers = jest.spyOn(globalThis, 'setTimeout').mockImplementation(((callback: () => void) => {
		queueMicrotask(callback)
		return 0
	}) as never)
	try {
		expect(await readVoiceV4NodeSnapshot(Date.now() + 60_000, new AbortController().signal)).toBeNull()
		expect(timers).toHaveBeenCalled()
		resolveBlock({ number: 42, hash: '0x' + 'a'.repeat(64) } as never)
		await new Promise(resolve => setImmediate(resolve))
		expect(rpc).not.toHaveBeenCalled()
	} finally {
		timers.mockRestore()
	}
})

test('Voice adopts a fresh block containing the matching encryption route and rejects a mailbox key under an alias', async () => {
	const { publicKey } = await generateKey({
		type: 'ecc', curve: 'curve25519Legacy', userIDs: [{ name: 'Voice fixture' }],
	})
	const key = await readKey({ armoredKey: publicKey })
	const domain = (await key.getEncryptionKey()).getKeyID().toHex().toUpperCase()
	const encoded = Buffer.from(publicKey).toString('base64')
	const blocks = jest.mocked(conetDepinProvider.getBlock)
	const rpc = jest.mocked(conetDepinProvider.send)
	const block = { number: 43, hash: '0x' + 'c'.repeat(64) } as never
	blocks.mockReset().mockResolvedValue(block)
	// The page, then the primary's storage root for the cross-check when the table is first written.
	rpc.mockReset().mockResolvedValueOnce(encodePage([[1n, encoded, domain, '192.0.2.1', 'test']]))
		.mockResolvedValueOnce({ storageHash: STORAGE_ROOT })
	const signal = new AbortController().signal
	const adopted = { blockNumber: 43, blockHash: '0x' + 'c'.repeat(64), nodes: [{ domain, armoredPublicKey: publicKey, ip_addr: '192.0.2.1', nftNumber: 1, region: 'test' }] }
	expect(await readVoiceV4NodeSnapshot(Date.now() + 1500, signal)).toEqual(adopted)
	// A later call answers from the verified local table without a chain read.
	rpc.mockClear()
	expect(await readVoiceV4NodeSnapshot(Date.now() + 1500, signal)).toEqual(adopted)
	expect(rpc).not.toHaveBeenCalled()
	// A table with only an unverified alias is never adopted.
	resetInfraNodeTableForTests({
		readers: {
			primary: conetDepinProvider as unknown as ChainReader,
			secondary: { getBlock: async () => null, send: async () => ({ storageHash: STORAGE_ROOT }) },
		},
	})
	rpc.mockReset().mockResolvedValueOnce(encodePage([[1n, encoded, 'UNVERIFIED-ALIAS', '192.0.2.1', 'test']]))
	expect(await readVoiceV4NodeSnapshot(Date.now() + 1500, signal)).toBeNull()
})
