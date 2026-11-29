/**
 * The worker's two mailbox queries: which entries they post to. The network is a stub that records the host; keys are generated here.
 * An entry is never the queried contact's mailbox nor this account's own, and nothing is posted while the own route key is not known.
 *
 * Run: npx tsx scripts/testQueryEntries.ts
 */
import assert from 'node:assert/strict'
import { ethers } from 'ethers'
import { generateKey } from 'openpgp'
import * as core from '../src/worker/gossip-core.js'

let passed = 0
const check = async (name: string, fn: () => Promise<void>): Promise<void> => {
	await fn()
	passed += 1
	console.log(`ok  ${name}`)
}

const key = async (name: string) => (await generateKey({ type: 'ecc', curve: 'curve25519Legacy' as never, userIDs: [{ name }] })).publicKey.replace(/\r/g, '').trim()
const [ownRoute, peerRoute, k1, k2] = [await key('own'), await key('peer'), await key('e1'), await key('e2')]
const node = (domain: string, armoredPublicKey: string) => ({ domain, ip_addr: '', region: 'x', armoredPublicKey, nftNumber: 1, pgpKeyID: '' })
const mailboxes = [node('own1', ownRoute), node('own2', ownRoute), node('peerbox', peerRoute)]
const all = [...mailboxes, node('e1', k1), node('e2', k2)]

const posted: string[] = []
globalThis.fetch = (async (url: unknown, init?: { method?: string }) => {
	const host = new URL(String(url)).hostname.split('.')[0]
	if (init?.method === 'POST') posted.push(host)
	return new Response(JSON.stringify({ ok: true, online: true, nativeWakeable: true }), { status: 200 })
}) as typeof fetch

const Core = Object.values(core).find((v) => typeof v === 'function' && 'queryPresence' in ((v as { prototype?: object }).prototype ?? {})) as { prototype: object }
assert.ok(Core, 'the worker core class is exported')
const worker = (nodes: unknown[], route: string) => {
	const w = Object.create(Core.prototype)
	w.wallet = ethers.Wallet.createRandom()
	w.nodes = nodes
	w.cfg = { identity: { ownRouteArmoredPublicKey: route } }
	w.emit = { presence: () => undefined }
	return w
}
const contact = { address: '0xcccc000000000000000000000000000000000003', routerArmoredPublicKey: peerRoute }
const queries: Array<[string, (w: any) => Promise<unknown>]> = [
	['presence', (w) => w.queryPresence([contact])],
	['native wake', (w) => w.queryNativeWake(contact)],
]

for (const [name, ask] of queries) {
	await check(`${name}: posts to neither the contact's mailbox nor the own one`, async () => {
		posted.length = 0
		for (let i = 0; i < 8; i += 1) await ask(worker(all, ownRoute))
		assert.ok(posted.length > 0)
		assert.deepEqual([...new Set(posted)].sort(), ['e1', 'e2'])
	})
	await check(`${name}: posts nothing when only those two are in the node list`, async () => {
		posted.length = 0
		await ask(worker(mailboxes, ownRoute))
		assert.deepEqual(posted, [])
	})
	for (const [what, nodes] of [
		['the own nodes carry another key', [node('own1', k1), node('own2', k2), node('peerbox', peerRoute), node('e1', k1), node('e2', k2)]],
		['the own nodes carry no key', [node('own1', ''), node('own2', ''), node('peerbox', peerRoute), node('e1', k1), node('e2', k2)]],
		['the own nodes are not in the node list', [node('peerbox', peerRoute), node('e1', k1), node('e2', k2)]],
	] as const) {
		await check(`${name}: posts nothing when ${what}`, async () => {
			posted.length = 0
			for (let i = 0; i < 4; i += 1) await ask(worker([...nodes], ownRoute))
			assert.deepEqual(posted, [])
		})
	}
	await check(`${name}: posts nothing while the own route key is not known`, async () => {
		posted.length = 0
		await ask(worker(all, ''))
		assert.deepEqual(posted, [])
	})
}
console.log(`${passed} checks passed`)
process.exit(0)
