/** @jest-environment node */
import { conetNodeUrl, pickVoiceV4Nodes, postArmorOneEntryAtATime } from '../../vendor/conet-chat-sdk/dist/nodes.js'
import { generateKey, readKey } from 'openpgp'
import type { NodeInfo } from '../../vendor/conet-chat-sdk/dist/types.js'
import { GuardianNodesMainnet, conetDepinProvider } from '@/utils/constants'
import { loadCoNETNodesOutcome, readVoiceV4NodeSnapshot } from './coNETNodeRead'

jest.mock('@/utils/constants', () => ({GuardianNodesMainnet: {getAllNodes: jest.fn()}, conetDepinProvider: {getBlock: jest.fn()}}))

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

test('Voice treats a pinned empty roster separately from an unavailable or reorged registry', async () => {
	const blocks = jest.mocked(conetDepinProvider.getBlock)
	const getNodes = jest.mocked(GuardianNodesMainnet.getAllNodes)
	const block = { number: 42, hash: '0x' + 'a'.repeat(64) } as never
	const signal = new AbortController().signal
	blocks.mockReset().mockResolvedValue(block)
	getNodes.mockReset().mockResolvedValue([])
	expect(await readVoiceV4NodeSnapshot(Date.now() + 500, signal))
		.toEqual({ blockNumber: 42, blockHash: '0x' + 'a'.repeat(64), nodes: [] })
	expect(getNodes).toHaveBeenCalledWith(0, 400, { blockTag: 42 })
	expect(blocks.mock.calls.map(([tag]) => tag)).toEqual(['latest', 42])

	blocks.mockResolvedValueOnce(block).mockResolvedValueOnce({ number: 42, hash: '0x' + 'b'.repeat(64) } as never)
	expect(await readVoiceV4NodeSnapshot(Date.now() + 500, signal)).toBeNull()
	getNodes.mockRejectedValueOnce(new Error('rpc unavailable'))
	expect(await readVoiceV4NodeSnapshot(Date.now() + 500, signal)).toBeNull()
})

test('Voice does not accept a registry result after its caller budget expires', async () => {
	const blocks = jest.mocked(conetDepinProvider.getBlock)
	const getNodes = jest.mocked(GuardianNodesMainnet.getAllNodes)
	let resolveBlock!: (value: Awaited<ReturnType<typeof conetDepinProvider.getBlock>>) => void
	blocks.mockReset().mockImplementation(() => new Promise(resolve => { resolveBlock = resolve }))
	getNodes.mockClear()
	const pending = readVoiceV4NodeSnapshot(Date.now() + 15, new AbortController().signal)
	expect(await pending).toBeNull()
	resolveBlock({ number: 42, hash: '0x' + 'a'.repeat(64) } as never)
	await Promise.resolve()
	expect(getNodes).not.toHaveBeenCalled()
})

test('Voice adopts a fresh block containing the matching encryption route and rejects a mailbox key under an alias', async () => {
	const { publicKey } = await generateKey({
		type: 'ecc', curve: 'curve25519Legacy', userIDs: [{ name: 'Voice fixture' }],
	})
	const key = await readKey({ armoredKey: publicKey })
	const domain = (await key.getEncryptionKey()).getKeyID().toHex().toUpperCase()
	const encoded = Buffer.from(publicKey).toString('base64')
	const blocks = jest.mocked(conetDepinProvider.getBlock)
	const getNodes = jest.mocked(GuardianNodesMainnet.getAllNodes)
	const block = { number: 43, hash: '0x' + 'c'.repeat(64) } as never
	blocks.mockReset().mockResolvedValue(block)
	getNodes.mockReset().mockResolvedValueOnce([[1n, encoded, domain, '192.0.2.1', 'test']])
	const signal = new AbortController().signal
	expect(await readVoiceV4NodeSnapshot(Date.now() + 1500, signal)).toEqual({
		blockNumber: 43, blockHash: '0x' + 'c'.repeat(64),
		nodes: [{ domain, armoredPublicKey: publicKey, ip_addr: '192.0.2.1', nftNumber: 1, region: 'test' }],
	})
	getNodes.mockResolvedValueOnce([[1n, encoded, 'UNVERIFIED-ALIAS', '192.0.2.1', 'test']])
	expect(await readVoiceV4NodeSnapshot(Date.now() + 1500, signal)).toBeNull()
})
