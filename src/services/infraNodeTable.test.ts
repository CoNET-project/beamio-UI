/** @jest-environment node */
import { generateKey, readKey } from 'openpgp'
import { GuardianNodesMainnet } from '@/utils/constants'
import type { ChainReader } from './infraNodeTable'
import {
	decodeInfraEncodedKey,
	infraNodeRoster, normalizeInfraIp, readTrustedGuardianTable, relayArmorIsInfrastructureNode,
	resetInfraNodeTableForTests, shrinkDecision, validateRelayArmorFormat,
} from './infraNodeTable'
import { classifyOfferRelays, RELAY_KEY_CHECK_FAILED } from './voiceV4RelayCheck'
import { readVoiceV4NodeSnapshot } from './coNETNodeRead'

// The node test environment of jest 27 does not expose DOMException, which fake-indexeddb needs when it loads.
class DOMExceptionShim extends Error {
	constructor(message = '', name = 'Error') {
		super(message)
		this.name = name
	}
}
;(globalThis as { DOMException?: unknown }).DOMException ??= DOMExceptionShim
// Same gap for structuredClone, which fake-indexeddb uses to store records; node's v8 serializer covers the plain data stored here.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const v8 = require('node:v8')
;(globalThis as { structuredClone?: unknown }).structuredClone ??= (value: unknown) => v8.deserialize(v8.serialize(value))
// eslint-disable-next-line @typescript-eslint/no-require-imports
require('fake-indexeddb/auto')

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

const DB_NAME = 'beamio-infra-nodes'
const STORE_NAME = 'roster'
const RECORD_KEY = 'chain-224422:GuardianNodesInfoV6'
const ROOT = `0x${'ab'.repeat(32)}`
const iface = GuardianNodesMainnet.interface

type Fixture = { id: bigint; armor: string; encoded: string; keyId: string }
type Row = [bigint, string, string, string, string]

async function fixtureKey(id: number, name: string): Promise<Fixture> {
	const { publicKey } = await generateKey({ type: 'ecc', curve: 'curve25519Legacy', userIDs: [{ name }] })
	const key = await readKey({ armoredKey: publicKey })
	const keyId = (await key.getEncryptionKey()).getKeyID().toHex().toLowerCase()
	return { id: BigInt(id), armor: publicKey, encoded: Buffer.from(publicKey).toString('base64'), keyId }
}

const rowFor = (k: Fixture, ip = '192.0.2.1'): Row => [k.id, k.encoded, k.keyId, ip, 'test']
const blankRow = (i: number): Row => [BigInt(i), '', '', '192.0.2.1', 'test']
const nodeFor = (k: Fixture, ip = '192.0.2.1') =>
	({ domain: k.keyId, armoredPublicKey: k.armor, nftNumber: Number(k.id), ip_addr: ip, region: 'test' })

function makeChain(initialRows: Row[] = []) {
	const state = {
		block: { number: 100, hash: `0x${'1'.repeat(64)}` },
		pinnedHash: null as string | null,
		rows: initialRows,
		root: ROOT,
		secondaryRoot: ROOT,
		failCall: false,
		failFrom: null as number | null,
		hangCall: false,
		failProof: false,
		calls: [] as string[],
	}
	const count = (method: string) => state.calls.filter(m => m === method).length
	const primary: ChainReader = {
		getBlock: async (tag) => {
			if (tag === 'latest') return state.block
			return { number: Number(tag), hash: state.pinnedHash ?? state.block.hash }
		},
		send: async (method, params) => {
			state.calls.push(method)
			if (method === 'eth_getProof') {
				if (state.failProof) throw new Error('proof down')
				return { storageHash: state.root }
			}
			if (method !== 'eth_call') throw new Error(`unexpected ${method}`)
			if (state.hangCall) return new Promise(() => {})
			if (state.failCall) throw new Error('rpc down')
			const [start, length] = iface.decodeFunctionData('getAllNodes', (params[0] as { data: string }).data)
			if (state.failFrom !== null && Number(start) >= state.failFrom) throw new Error('page down')
			return iface.encodeFunctionResult('getAllNodes', [
				state.rows.slice(Number(start), Number(start) + Number(length)),
			])
		},
	}
	const secondary: ChainReader = {
		getBlock: async () => null,
		send: async (method) => {
			state.calls.push(`secondary:${method}`)
			if (method !== 'eth_getProof') throw new Error(`unexpected secondary ${method}`)
			return { storageHash: state.secondaryRoot }
		},
	}
	return { state, primary, secondary, count }
}

let offsetMs = 0
const clock = {
	now: () => Date.now() + offsetMs,
	advance: (ms: number) => { offsetMs += ms },
}

const signal = () => new AbortController().signal

async function clearDb() {
	await new Promise<void>((resolve, reject) => {
		const request = indexedDB.deleteDatabase(DB_NAME)
		request.onsuccess = () => resolve()
		request.onerror = () => reject(request.error)
		request.onblocked = () => resolve()
	})
}

async function readRawRecord(): Promise<unknown> {
	const db = await new Promise<IDBDatabase>((resolve, reject) => {
		const request = indexedDB.open(DB_NAME, 1)
		request.onsuccess = () => resolve(request.result)
		request.onerror = () => reject(request.error)
	})
	try {
		return await new Promise((resolve, reject) => {
			const request = db.transaction(STORE_NAME).objectStore(STORE_NAME).get(RECORD_KEY)
			request.onsuccess = () => resolve(request.result)
			request.onerror = () => reject(request.error)
		})
	} finally {
		db.close()
	}
}

const reset = (chain: ReturnType<typeof makeChain>) =>
	resetInfraNodeTableForTests({ readers: { primary: chain.primary, secondary: chain.secondary }, now: clock.now })

let a: Fixture
let b: Fixture
let c: Fixture

beforeAll(async () => {
	a = await fixtureKey(1, 'Infra fixture A')
	b = await fixtureKey(2, 'Infra fixture B')
	c = await fixtureKey(3, 'Infra fixture C')
})

beforeEach(async () => {
	offsetMs = 0
	await clearDb()
	resetInfraNodeTableForTests({ readers: { primary: makeChain().primary, secondary: makeChain().secondary }, now: clock.now })
})

describe('trusted table read (SDK rules)', () => {
	test('keeps only rows whose encryption key id equals the domain, and drops the rest row by row', async () => {
		const chain = makeChain([
			rowFor(a),
			[BigInt(2), b.encoded, c.keyId, '192.0.2.2', 'test'],
			rowFor(b, '999.1.1.1'),
			blankRow(4),
			rowFor(c, '192.0.2.3'),
		])
		expect(await readTrustedGuardianTable(chain.primary, { stopAt: Date.now() + 5000, signal: signal(), now: Date.now }))
			.toEqual({ blockNumber: 100, blockHash: chain.state.block.hash, nodes: [nodeFor(a), nodeFor(c, '192.0.2.3')] })
	})

	test('drops the whole table when a later page fails', async () => {
		const rows = [...Array.from({ length: 400 }, (_, i) => blankRow(i + 1)), rowFor(a)]
		const chain = makeChain(rows)
		chain.state.failFrom = 400
		expect(await readTrustedGuardianTable(chain.primary, { stopAt: Date.now() + 5000, signal: signal(), now: Date.now })).toBeNull()
	})

	test('rejects an empty table and a table with no qualifying row', async () => {
		expect(await readTrustedGuardianTable(makeChain([]).primary, { stopAt: Date.now() + 5000, signal: signal(), now: Date.now })).toBeNull()
		expect(await readTrustedGuardianTable(makeChain([blankRow(1), rowFor(a, 'not-an-ip')]).primary, {
			stopAt: Date.now() + 5000, signal: signal(), now: Date.now,
		})).toBeNull()
	})

	test('rejects a table whose pinned block moved while the pages were read', async () => {
		const chain = makeChain([rowFor(a)])
		chain.state.pinnedHash = `0x${'2'.repeat(64)}`
		expect(await readTrustedGuardianTable(chain.primary, { stopAt: Date.now() + 5000, signal: signal(), now: Date.now })).toBeNull()
	})

	test('treats an RPC error or a non-hex result as a failed read', async () => {
		const failing = makeChain([rowFor(a)])
		failing.state.failCall = true
		expect(await readTrustedGuardianTable(failing.primary, { stopAt: Date.now() + 5000, signal: signal(), now: Date.now })).toBeNull()
		const bogus: ChainReader = { getBlock: async () => ({ number: 100, hash: `0x${'1'.repeat(64)}` }), send: async () => '0x' }
		expect(await readTrustedGuardianTable(bogus, { stopAt: Date.now() + 5000, signal: signal(), now: Date.now })).toBeNull()
	})

	test('keeps the first of two rows that share a label', async () => {
		const chain = makeChain([rowFor(a, '192.0.2.1'), rowFor(a, '192.0.2.9')])
		expect(await readTrustedGuardianTable(chain.primary, { stopAt: Date.now() + 5000, signal: signal(), now: Date.now }))
			.toEqual({ blockNumber: 100, blockHash: chain.state.block.hash, nodes: [nodeFor(a)] })
	})

	test('accepts encodedKey with one trailing orphan char (length mod 4 === 1)', async () => {
		const loose = a.encoded + 'X'
		expect(loose.length % 4).toBe(1)
		const chain = makeChain([[a.id, loose, a.keyId, '192.0.2.1', 'test']])
		expect(await readTrustedGuardianTable(chain.primary, { stopAt: Date.now() + 5000, signal: signal(), now: Date.now }))
			.toEqual({ blockNumber: 100, blockHash: chain.state.block.hash, nodes: [nodeFor(a)] })
	})

	test('drops only the row with an illegal mid-char in encodedKey; keeps a valid sibling', async () => {
		const mid = Math.floor(a.encoded.length / 2)
		const bad = a.encoded.slice(0, mid) + '*' + a.encoded.slice(mid)
		const chain = makeChain([
			[a.id, bad, a.keyId, '192.0.2.1', 'test'],
			rowFor(b, '192.0.2.2'),
		])
		expect(await readTrustedGuardianTable(chain.primary, { stopAt: Date.now() + 5000, signal: signal(), now: Date.now }))
			.toEqual({ blockNumber: 100, blockHash: chain.state.block.hash, nodes: [nodeFor(b, '192.0.2.2')] })
	})
})

describe('decodeInfraEncodedKey (B6 §3 rule 15 / D564)', () => {
	test('strips whitespace then decodes the same armor bytes', () => {
		const withLf = a.encoded.replace(/(.{64})/g, '$1\n')
		expect(withLf).toMatch(/\n/)
		const got = decodeInfraEncodedKey(withLf)
		expect(got).not.toBeNull()
		expect(got!.toString('utf8')).toBe(a.armor)
	})

	test('drops last char when length mod 4 === 1 then requires canonical re-encode', () => {
		const loose = a.encoded + 'C'
		expect(loose.length % 4).toBe(1)
		const got = decodeInfraEncodedKey(loose)
		expect(got).not.toBeNull()
		expect(got!.toString('utf8')).toBe(a.armor)
		expect(got!.toString('base64')).toBe(a.encoded)
	})

	test('rejects length mod 4 === 2 or 3 without padding (no auto-pad =)', () => {
		expect(a.encoded.length % 4).toBe(0)
		expect(decodeInfraEncodedKey(a.encoded.slice(0, -2))).toBeNull()
		expect(decodeInfraEncodedKey(a.encoded.slice(0, -1))).toBeNull()
	})

	test('rejects non-ASCII whitespace stripping and non-canonical encodings', () => {
		expect(decodeInfraEncodedKey(a.encoded.replace(/(.{16})/, '$1\u00a0'))).toBeNull()
		const padded = a.encoded + '=='
		if (padded !== a.encoded) {
			const reencoded = Buffer.from(a.encoded, 'base64').toString('base64')
			if (reencoded !== padded) expect(decodeInfraEncodedKey(padded)).toBeNull()
		}
	})

	test('rejects URL-safe alphabet and mid illegal characters', () => {
		const urlSafe = a.encoded.slice(0, 8) + '-_' + a.encoded.slice(10)
		expect(decodeInfraEncodedKey(urlSafe)).toBeNull()
		const mid = Math.floor(a.encoded.length / 2)
		expect(decodeInfraEncodedKey(a.encoded.slice(0, mid) + '*' + a.encoded.slice(mid))).toBeNull()
	})
})

test.each([
	['192.0.2.1', '192.0.2.1'], ['[2001:db8::1]', '2001:db8::1'], ['2001:db8::1', '2001:db8::1'],
	['192.0.2.01', null], ['256.0.0.1', null], ['192.0.2', null], ['192.0.2.1/24', null], ['', null],
	['2001:db8::1.2', null], ['192.0.2.1 ', '192.0.2.1'], ['1.2.3.4.5', null],
])('ip %j normalises like the SDK to %j', (raw, expected) => {
	expect(normalizeInfraIp(raw)).toBe(expected)
})

describe('shrink hold (SDK rule: 20 or more rows, new table below half)', () => {
	const t0 = 1_000_000
	const min = 60_000
	test('a small table is accepted as it is', () => {
		expect(shrinkDecision(19, 9, null, t0).accept).toBe(true)
	})
	test('a table at half or more is accepted', () => {
		expect(shrinkDecision(20, 10, null, t0).accept).toBe(true)
	})
	test('a shrink below half is held and remembered', () => {
		expect(shrinkDecision(20, 9, null, t0)).toEqual({ accept: false, pending: { count: 9, firstSeenAt: t0 }, reason: expect.any(String) })
	})
	test('the same count is refused before 20 minutes and accepted after', () => {
		const pending = { count: 9, firstSeenAt: t0 }
		expect(shrinkDecision(20, 9, pending, t0 + 19 * min)).toMatchObject({ accept: false, pending })
		expect(shrinkDecision(20, 9, pending, t0 + 20 * min)).toEqual({ accept: true, pending: null })
	})
	test('a different count restarts the hold', () => {
		expect(shrinkDecision(20, 8, { count: 9, firstSeenAt: t0 }, t0 + 21 * min))
			.toMatchObject({ accept: false, pending: { count: 8, firstSeenAt: t0 + 21 * min } })
	})
	test('an empty read is always refused', () => {
		expect(shrinkDecision(20, 0, null, t0)).toMatchObject({ accept: false })
	})
})

describe('persistent table and refresh rules', () => {
	test('a refresh persists one record under the fixed database, store and key; a new roster serves it with no chain call', async () => {
		const chain = makeChain([rowFor(a), rowFor(b, '192.0.2.2')])
		reset(chain)
		expect(await infraNodeRoster().refresh()).toBe(true)
		expect(await readRawRecord()).toMatchObject({
			schema: 1, chainId: 224422, contract: '0xbc6b53065b5647261396d002bdba0d3396e0722f',
			blockNumber: 100, blockHash: chain.state.block.hash, storageRoot: ROOT,
			nodes: [nodeFor(a), nodeFor(b, '192.0.2.2')],
		})
		const offline = makeChain([])
		offline.state.failCall = true
		reset(offline)
		const snapshot = await readVoiceV4NodeSnapshot(clock.now() + 2000, signal())
		expect(snapshot).toEqual({ blockNumber: 100, blockHash: chain.state.block.hash, nodes: [nodeFor(a), nodeFor(b, '192.0.2.2')] })
		expect(offline.state.calls).toEqual([])
	})

	test('a failed read or an empty read leaves the stored record byte-for-byte unchanged', async () => {
		const chain = makeChain([rowFor(a)])
		reset(chain)
		await infraNodeRoster().refresh()
		const before = JSON.stringify(await readRawRecord())
		offsetMs += 16 * 60_000
		chain.state.failCall = true
		expect(await infraNodeRoster().refresh()).toBe(false)
		chain.state.failCall = false
		chain.state.rows = [blankRow(1)]
		offsetMs += 16 * 60_000
		expect(await infraNodeRoster().refresh()).toBe(false)
		expect(JSON.stringify(await readRawRecord())).toBe(before)
		expect(await readVoiceV4NodeSnapshot(clock.now() + 2000, signal())).toMatchObject({ nodes: [nodeFor(a)] })
	})

	test('a table whose storage roots disagree between the two RPCs is not written', async () => {
		const chain = makeChain([rowFor(a)])
		reset(chain)
		await infraNodeRoster().refresh()
		const before = JSON.stringify(await readRawRecord())
		offsetMs += 61_000
		chain.state.rows = [rowFor(a), rowFor(b)]
		chain.state.secondaryRoot = `0x${'cd'.repeat(32)}`
		expect(await infraNodeRoster().refresh()).toBe(false)
		expect(JSON.stringify(await readRawRecord())).toBe(before)
	})

	test('unchanged rows need no storage-root cross-check', async () => {
		const chain = makeChain([rowFor(a)])
		reset(chain)
		await infraNodeRoster().refresh()
		offsetMs += 61_000
		const proofsBefore = chain.state.calls.filter(m => m.includes('eth_getProof')).length
		expect(await infraNodeRoster().refresh()).toBe(true)
		expect(chain.state.calls.filter(m => m.includes('eth_getProof')).length).toBe(proofsBefore)
	})

	test('start runs the startup refresh and a five-minute timer; foreground refreshes are skipped within 60 seconds of the last attempt', async () => {
		const chain = makeChain([rowFor(a)])
		reset(chain)
		const intervals = jest.spyOn(globalThis, 'setInterval').mockImplementation((() => 0) as unknown as typeof setInterval)
		try {
			expect(await infraNodeRoster().start()).toBe(true)
			const fiveMinute = () => intervals.mock.calls.filter(([, ms]) => ms === 300_000)
			expect(fiveMinute()).toHaveLength(1)
			expect(await infraNodeRoster().start()).toBe(false)
			expect(fiveMinute()).toHaveLength(1)
			expect(chain.count('eth_call')).toBe(1)
			expect(await infraNodeRoster().foreground()).toBe(false)
			expect(chain.count('eth_call')).toBe(1)
			offsetMs += 61_000
			expect(await infraNodeRoster().foreground()).toBe(true)
			expect(chain.count('eth_call')).toBe(2)
			offsetMs += 300_000
			const tick = fiveMinute()[0][0] as () => void
			tick()
			await waitUntil(() => chain.count('eth_call') === 3)
		} finally {
			intervals.mockRestore()
		}
	})

	test('a relay key missing from the table triggers one on-demand refresh and passes once the refresh adds it', async () => {
		const chain = makeChain([rowFor(a)])
		reset(chain)
		await infraNodeRoster().refresh()
		chain.state.rows = [rowFor(a), rowFor(b)]
		offsetMs += 61_000
		const before = chain.count('eth_call')
		expect(await relayArmorIsInfrastructureNode(b.armor)).toBe(true)
		expect(chain.count('eth_call') - before).toBe(1)
		expect(await relayArmorIsInfrastructureNode(b.armor)).toBe(true)
		expect(chain.count('eth_call') - before).toBe(1)
	})

	test('a relay key that a failed on-demand refresh cannot confirm is refused', async () => {
		const chain = makeChain([rowFor(a)])
		reset(chain)
		await infraNodeRoster().refresh()
		chain.state.failCall = true
		offsetMs += 61_000
		expect(await relayArmorIsInfrastructureNode(b.armor)).toBe(false)
	})

	test('with no table yet, a relay check refreshes on demand and passes when the first read succeeds', async () => {
		reset(makeChain([rowFor(a), rowFor(b)]))
		expect(await relayArmorIsInfrastructureNode(b.armor)).toBe(true)
	})

	test('with no table yet and a failed read, a relay check is refused', async () => {
		const chain = makeChain([rowFor(a)])
		chain.state.failCall = true
		reset(chain)
		expect(await relayArmorIsInfrastructureNode(a.armor)).toBe(false)
	})

	test('the on-demand wait is capped at 8 seconds and a hung read then counts as a miss', async () => {
		const chain = makeChain([rowFor(a)])
		chain.state.hangCall = true
		reset(chain)
		const started = Date.now()
		expect(await relayArmorIsInfrastructureNode(a.armor)).toBe(false)
		const elapsed = Date.now() - started
		expect(elapsed).toBeGreaterThanOrEqual(7_900)
		expect(elapsed).toBeLessThan(11_000)
	}, 20_000)

	test('a malformed armor is refused without any chain call', async () => {
		const chain = makeChain([rowFor(a)])
		reset(chain)
		expect(await relayArmorIsInfrastructureNode('not a pgp key')).toBe(false)
		expect(chain.state.calls).toEqual([])
	})

	test('on-demand refresh bypasses the 60s MIN_READ_GAP', async () => {
		const chain = makeChain([rowFor(a)])
		reset(chain)
		expect(await infraNodeRoster().refresh()).toBe(true)
		expect(chain.count('eth_call')).toBe(1)
		// Without advancing the clock past 61s, a periodic refresh must still be gated.
		chain.state.rows = [rowFor(a), rowFor(b)]
		expect(await infraNodeRoster().refresh()).toBe(false)
		expect(chain.count('eth_call')).toBe(1)
		// On-demand (confirmKeyId / relay miss) must bypass the gap and pick up the new row.
		expect(await relayArmorIsInfrastructureNode(b.armor)).toBe(true)
		expect(chain.count('eth_call')).toBe(2)
	})
})

const authorityRootForVectors = process.env.BEAMIO_VOICE_V4_AUTHORITY_DIR
const describeAuthorityVectors = authorityRootForVectors ? describe : describe.skip

describeAuthorityVectors('r16 infra-node-table / relay-announce vectors', () => {
	const authorityRoot = authorityRootForVectors as string

	const loadJson = <T>(relative: string): T => {
		const fs = require('node:fs') as typeof import('node:fs')
		const path = require('node:path') as typeof import('node:path')
		return JSON.parse(fs.readFileSync(path.join(authorityRoot, relative), 'utf8')) as T
	}

	test('loads infra-node-table.json and accepts the live BB64 encodedKey (mod4=1 drop)', () => {
		const table = loadJson<{
			encodedKeyDecode: {
				live: { fixture: string; domain: string }
				cases: Array<{ id: string; decode?: { ok: boolean }; infraRow?: { ok: boolean; keyID: string } }>
			}
		}>('vectors/wire/infra-node-table.json')
		const live = loadJson<{ encodedKey: string }>(table.encodedKeyDecode.live.fixture)
		expect(live.encodedKey.length % 4).toBe(1)
		const decoded = decodeInfraEncodedKey(live.encodedKey)
		expect(decoded).not.toBeNull()
		const armor = decoded!.toString('utf8')
		expect(armor).toContain('BEGIN PGP PUBLIC KEY BLOCK')
		const dropCase = table.encodedKeyDecode.cases.find(c => c.id === 'encoded-key-live-bb64-drop-last')
		expect(dropCase?.decode?.ok).toBe(true)
		expect(dropCase?.infraRow?.keyID.toLowerCase()).toBe(table.encodedKeyDecode.live.domain.toLowerCase())
	})

	test('live BB64 armor passes five format checks with matching keyID', async () => {
		const table = loadJson<{ encodedKeyDecode: { live: { fixture: string; domain: string } } }>(
			'vectors/wire/infra-node-table.json',
		)
		const live = loadJson<{ encodedKey: string }>(table.encodedKeyDecode.live.fixture)
		const armor = decodeInfraEncodedKey(live.encodedKey)!.toString('utf8')
		const identity = await validateRelayArmorFormat(armor)
		expect(identity).not.toBeNull()
		expect(identity!.keyId).toBe(table.encodedKeyDecode.live.domain.toLowerCase())
	})

	test('encodedKeyDecode negatives: mod4 2/3, non-canonical, URL-safe, illegal mid-char', () => {
		const table = loadJson<{
			encodedKeyDecode: { live: { fixture: string }; cases: Array<{ id: string }> }
		}>('vectors/wire/infra-node-table.json')
		const live = loadJson<{ encodedKey: string }>(table.encodedKeyDecode.live.fixture)
		const cleaned = live.encodedKey.replace(/[ \t\r\n]+/g, '')
		const afterDrop = cleaned.length % 4 === 1 ? cleaned.slice(0, -1) : cleaned
		expect(afterDrop.length % 4).toBe(0)
		expect(decodeInfraEncodedKey(afterDrop.slice(0, -2))).toBeNull() // mod4=2
		expect(decodeInfraEncodedKey(afterDrop.slice(0, -1))).toBeNull() // would be mod4=3 after no-drop path
		expect(decodeInfraEncodedKey(afterDrop + '==')).toBeNull() // non-canonical padding
		expect(decodeInfraEncodedKey(afterDrop.slice(0, 8) + '-_' + afterDrop.slice(10))).toBeNull()
		const mid = Math.floor(afterDrop.length / 2)
		expect(decodeInfraEncodedKey(afterDrop.slice(0, mid) + '*' + afterDrop.slice(mid))).toBeNull()
		expect(table.encodedKeyDecode.cases.some(c => c.id === 'encoded-key-url-safe-rejected')).toBe(true)
		expect(table.encodedKeyDecode.cases.some(c => c.id === 'encoded-key-illegal-mid-char')).toBe(true)
	})

	test('same keyID with a different fingerprint fails the infra check', async () => {
		const mismatched = {
			schema: 1 as const,
			chainId: 224422,
			contract: '0xbc6b53065b5647261396d002bdba0d3396e0722f',
			blockNumber: 100,
			blockHash: `0x${'1'.repeat(64)}`,
			storageRoot: ROOT,
			fetchedAt: Date.now(),
			// Domain claims A's keyID but stores B's armor → fingerprint mismatch at check time.
			nodes: [{ domain: a.keyId, armoredPublicKey: b.armor, nftNumber: 1, ip_addr: '192.0.2.1', region: 'test' }],
			pendingShrink: null,
		}
		resetInfraNodeTableForTests({
			readers: { primary: makeChain().primary, secondary: makeChain().secondary },
			now: clock.now,
			store: {
				load: async () => mismatched,
				save: async () => {},
			},
		})
		expect(await relayArmorIsInfrastructureNode(a.armor)).toBe(false)
		expect(await relayArmorIsInfrastructureNode(b.armor)).toBe(false)
	})

	test('relay-announce I-6 / malformed relayArmor maps to infra_fail and relay_key_check_failed', async () => {
		const announce = loadJson<{
			sdkFailureValue: { placeholder: string }
			negative: Array<{ id: string; expect?: string }>
		}>('vectors/wire/relay-announce.json')
		expect(announce.sdkFailureValue.placeholder).toBe(`<${RELAY_KEY_CHECK_FAILED}>`)
		const i6 = announce.negative.find(n => n.id === 'relayArmor-not-pgp')
		expect(i6?.expect).toMatch(/relay_key_check_failed/)
		const offer = {
			cv: { relayArmor: 'not-a-pgp-public-key' },
			cV: { relayArmor: 'not-a-pgp-public-key' },
		}
		// Stubbed false → infra_fail; real check also fails format before the table.
		expect(await classifyOfferRelays(offer as never, async () => false)).toBe('infra_fail')
		expect(await classifyOfferRelays(offer as never)).toBe('infra_fail')
	})
})

async function waitUntil(predicate: () => boolean) {
	for (let i = 0; i < 400 && !predicate(); i++) await new Promise(resolve => setImmediate(resolve))
	expect(predicate()).toBe(true)
}
