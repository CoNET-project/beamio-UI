/**
 * @jest-environment node
 */
// The mailbox acknowledgement: which entries it posts to. Real postMailboxDeliveryAck; the POST and the native shell are doubles; keys are generated here.
const nodeUtil = require('util')
Object.assign(globalThis, { TextEncoder: nodeUtil.TextEncoder, TextDecoder: nodeUtil.TextDecoder }, require('stream/web'))
if (!(globalThis as { crypto?: { subtle?: unknown } }).crypto?.subtle) (globalThis as unknown as { crypto: unknown }).crypto = require('crypto').webcrypto

jest.mock('@conet.project/chat-sdk', () => ({ deliveryReceipt: () => ({}), hasEntryPgpKey: (n: { armoredPublicKey?: string }) => !!n.armoredPublicKey, wrapArmorToEntryRoute: async (a: string) => a }))
jest.mock('@/services/gossipAckSign', () => ({ accountEoaFor: () => '0x' + '00'.repeat(19) + 'aa', canSignAccount: () => true, signGossipAckMessage: async () => ({ signature: '0xsig' }) }))
const mockShell = { on: false, excluded: [] as string[][] }
jest.mock('@/utils/cashTreesNativeNfc', () => ({
	isCashTreesNativeWebView: () => mockShell.on,
	postNativePgpCiphertext: async (_a: string, excludeIps: string[]) => { mockShell.excluded.push([...excludeIps].sort()); return { ok: true, status: 200, body: '{}' } },
}))

import { generateKey } from 'openpgp'
import { postMailboxDeliveryAck } from './chatDeliveryReceipt'

const node = (domain: string, ip: string, armoredPublicKey = 'keyed') => ({ domain, ip_addr: ip, region: 'x', armoredPublicKey, nftNumber: '1', pgpKeyID: '' }) as never
const BOX = [node('box1', '10.0.0.1'), node('box2', '10.0.0.2')]
const posted: string[] = []
let route = ''
let serial = 0
beforeAll(async () => { route = (await generateKey({ type: 'ecc', curve: 'curve25519', userIDs: [{ name: 'box' }] })).publicKey })
beforeEach(() => {
	posted.length = 0
	mockShell.on = false
	mockShell.excluded = []
	;(globalThis as any).fetch = async (url: string) => { posted.push(new URL(url).hostname.split('.')[0]); return { ok: true, text: async () => '{"ok":true}' } }
})
const ack = (entryNodes: never[]) => {
	serial += 1
	return postMailboxDeliveryAck({ armorHash: '0x' + serial.toString(16).padStart(64, '0'), routerArmoredPublicKey: route, privateKeyArmor: 'KEY', entryNodes, mailboxDomains: new Set(['box1', 'box2']) })
}

jest.setTimeout(30_000)

it('posts through other entries only', async () => {
	for (let i = 0; i < 8; i += 1) await expect(ack([...BOX, node('e1', '10.0.1.1'), node('e2', '10.0.1.2')])).resolves.toBe(true)
	expect(posted.length).toBe(8)
	expect(posted.filter((d) => d !== 'e1' && d !== 'e2')).toEqual([])
})

it('posts nothing when the list holds only the mailbox\'s own nodes', async () => {
	await expect(ack(BOX)).resolves.toBe(false)
	expect(posted).toEqual([])
})

it('posts nothing when no other node can take the outer wrap', async () => {
	await expect(ack([...BOX, node('e1', '10.0.1.1', '')])).resolves.toBe(false)
	expect(posted).toEqual([])
})

it('still hands the acknowledgement to the native shell, which has its own node list, with the mailbox left out', async () => {
	mockShell.on = true
	await expect(ack(BOX)).resolves.toBe(true)
	expect(mockShell.excluded).toEqual([['10.0.0.1', '10.0.0.2']])
	expect(posted).toEqual([])
})
