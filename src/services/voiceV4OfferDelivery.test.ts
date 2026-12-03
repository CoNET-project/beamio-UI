/** @jest-environment node */
import { createMessage, decrypt, encrypt, readKey, readMessage, readPrivateKey } from 'openpgp'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { ReadableStream, WritableStream, TransformStream } from 'node:stream/web'
import ts from 'typescript'
import { Wallet, verifyMessage } from 'ethers'
import { encryptVoiceOfferEnvelope, postVoiceV4Offer } from './voiceV4OfferDelivery'
import type { V4Offer } from './voiceV4Schema'

Object.assign(globalThis, {ReadableStream, WritableStream, TransformStream})

const offer: V4Offer = require('../../test/voiceV4Authority.cjs').load('vectors/wire/offer-accept.json').offer
const keys: Array<{ publicKey: string; privateKey: string }> =
	require('../../test/voiceV4Authority.cjs').load('fixtures/test-only-pgp.json').keys
const now = offer.createdAt + 2_000
const makeNode = (domain: string, key: number, ip_addr: string) =>
	({ domain, armoredPublicKey: keys[key].publicKey, ip_addr } as nodeInfo)
const nodes = [
	makeNode('our-mailbox', 0, '192.0.2.1'),
	makeNode('peer-mailbox', 1, '192.0.2.2'),
	makeNode('eligible-entry', 2, '192.0.2.3'),
	makeNode('mailbox-alias', 3, '192.0.2.2'),
]
const originalFetch = globalThis.fetch
let signedEnvelope: { from: string; timestamp: number; text: string; signMessage: string }
let offerArmor: string
const send = (canSend = () => true, armor = offerArmor) => postVoiceV4Offer({
	offer, offerArmor: armor, peerPgp: keys[3].publicKey, ownRoute: keys[0].publicKey,
	calleeRoute: keys[1].publicKey, nodes, canSend,
})
const positiveAck = {ok: true, delivered: true, callId: offer.callId, sessionId: offer.sessionId}

beforeAll(async () => {
	const wallet = new Wallet('0x' + '11'.repeat(32))
	const text = JSON.stringify(offer)
	signedEnvelope = {from: offer.from, timestamp: now, text, signMessage: await wallet.signMessage(text)}
	offerArmor = await encryptVoiceOfferEnvelope(offer, keys[3].publicKey, text => wallet.signMessage(text), now)
})
beforeEach(() => jest.spyOn(Date, 'now').mockReturnValue(now))
afterEach(() => { globalThis.fetch = originalFetch; jest.restoreAllMocks() })

const unwrap = async (armor: string, key: number) => (await decrypt({
	message: await readMessage({armoredMessage: armor}),
	decryptionKeys: await readPrivateKey({armoredKey: keys[key].privateKey}),
})).data

test('one entry POST sends the original signed user armor through the SI store, live delivery and fetch path', async () => {
	const delivered = jest.fn()
	const push = jest.fn()
	const live = jest.fn()
	const records = new Map<string, {callId: string; sessionId: string; offerArmor: string; expiresAt: number}>()
	const source = readFileSync(resolve(__dirname,'../../../../../CoNET-SI/src/util/localNodeCommand.ts'),'utf8')
	const handlers = source.slice(source.indexOf('const VOICE_OFFER_ARMOR_MAX'), source.indexOf('const socketForward ='))
	const result: Record<string, (socket: object, command: object) => Promise<void>> = {}
	runInNewContext(ts.transpileModule(handlers, {compilerOptions: {target: ts.ScriptTarget.ES2022}}).outputText +
		'\nObject.assign(result,{handleVoiceOfferStore,handleVoiceOfferFetch})', {
		result, Date, readMessage, logger: () => {}, Colors: { cyan: String, yellow: String },
		storeVoiceOffer: (callId: string, sessionId: string, offerArmor: string, expiresAt: number) => {
			records.set(callId + sessionId, {callId, sessionId, offerArmor, expiresAt})
			return true
		},
		fetchVoiceOffer: (callId: string, sessionId: string) => records.get(callId + sessionId),
		getSingleEncryptionKeyId: (ids: {toHex(): string}[]) => ids.length === 1 ? ids[0].toHex() : '',
		getRoute: async () => ['callee-mailbox'],
		nodeIpAddr: 'callee-mailbox',
		saveLocal: delivered,
		findMailboxClientsByPgpKeyId: () => [{res: {}}],
		isLivenessListenSocketStale: () => false,
		forWardPGPMessageToClient: live,
		getClientWalletAddress: async () => offer.to,
		notifyVoiceCallPush: push,
		response200Html: (socket: {body?: string}, body: string) => {socket.body = body},
	})
	const post = jest.fn(async (url, init) => {
		expect(url).toBe('https://eligible-entry.conet.network/post')
		expect(init.method).toBe('POST')
		expect(init.redirect).toBe('error')
		const { data } = JSON.parse(init.body)
		expect(Object.keys(JSON.parse(init.body))).toEqual(['data'])
		const cmd = JSON.parse(Buffer.from(await unwrap(await unwrap(data, 2), 1), 'base64').toString())
		expect(cmd).toEqual({
			command: 'voice_offer_store', callId: offer.callId, sessionId: offer.sessionId, offerArmor,
			expiresAt: offer.createdAt + 60_000, push: 1, pushTimestamp: Math.floor(now / 1000),
			timestamp: Math.floor(now / 1000),
		})
		const socket: {body?: string} = {}
		await result.handleVoiceOfferStore(socket, cmd)
		return {ok: true, json: async () => JSON.parse(socket.body!)}
	})
	globalThis.fetch = post as unknown as typeof fetch
	expect(await send()).toBe(true)
	expect(post).toHaveBeenCalledTimes(1)
	expect(delivered).toHaveBeenCalledWith(offerArmor, expect.any(String), {skipPush: true})
	expect(live).toHaveBeenCalledTimes(1)
	expect(push).toHaveBeenCalledWith({
		callId: offer.callId, sessionId: offer.sessionId, calleeEoa: offer.to,
		expiresAt: offer.createdAt + 60_000, timestamp: Math.floor(now / 1000),
	})
	const fetched: {body?: string} = {}
	await result.handleVoiceOfferFetch(fetched, offer)
	const fetchedArmor = JSON.parse(fetched.body!).offerArmor
	expect(fetchedArmor).toBe(offerArmor)
	const envelope = JSON.parse(Buffer.from(await unwrap(fetchedArmor, 3),'base64').toString())
	expect(envelope).toEqual(signedEnvelope)
	expect(verifyMessage(envelope.text, envelope.signMessage).toLowerCase()).toBe(offer.from)
	expect(JSON.parse(envelope.text)).toEqual(offer)
})

test.each([
	['delivered without a native push', positiveAck, true],
	['index only', {...positiveAck, delivered: undefined}, false],
	['different call', {...positiveAck, callId: 'e'.repeat(32)}, false],
	['different session', {...positiveAck, sessionId: 'e'.repeat(32)}, false],
	['negative ACK', {...positiveAck, ok: false}, false],
	['empty body', undefined, false],
] as const)('%s never triggers another POST', async (_label, ack, expected) => {
	const post = jest.fn(async () => ({ok: true, json: async () => ack}))
	globalThis.fetch = post as unknown as typeof fetch
	expect(await send()).toBe(expected)
	expect(post).toHaveBeenCalledTimes(1)
})

test('a network failure is uncertain, and a stale account or wrong recipient cannot post', async () => {
	const post = jest.fn(async () => {throw new Error('offline')})
	globalThis.fetch = post as unknown as typeof fetch
	expect(await send()).toBe(false)
	expect(post).toHaveBeenCalledTimes(1)
	post.mockClear()
	expect(await send(() => false)).toBe(false)
	const wrongArmor = await encrypt({message: await createMessage({text: 'wrong recipient'}),
		encryptionKeys: await readKey({armoredKey: keys[0].publicKey})})
	expect(await send(() => true, wrongArmor)).toBe(false)
	expect(post).not.toHaveBeenCalled()
})

test('does not encrypt a claim signed by another account', async () => {
	const wrongWallet = new Wallet('0x' + '22'.repeat(32))
	await expect(encryptVoiceOfferEnvelope(offer, keys[3].publicKey, text => wrongWallet.signMessage(text)))
		.rejects.toThrow('voice_offer_envelope_signer_mismatch')
})

test('offer has no eligible entry after domain validation, and a redirect never triggers a second POST', async () => {
	const redirectPost = jest.fn(async () => { throw new TypeError('redirect disallowed') })
	globalThis.fetch = redirectPost as unknown as typeof fetch
	const invalidEntries = ['outside.example/collect?', 'ENTRY@EXAMPLE', 'ENTRY:443', 'ｅntry', 'XN--bcher-kva']
	const input = {offer, offerArmor, peerPgp: keys[3].publicKey, ownRoute: keys[0].publicKey, calleeRoute: keys[1].publicKey, canSend: () => true}
	const candidateNodes = [...nodes.slice(0, 2), ...invalidEntries.map(domain => makeNode(domain, 2, '192.0.2.3'))]
	expect(await postVoiceV4Offer({...input, nodes: candidateNodes})).toBe(false)
	expect(redirectPost).not.toHaveBeenCalled()
	expect(await postVoiceV4Offer({...input, nodes: [...candidateNodes, nodes[2]]})).toBe(false)
	expect(redirectPost).toHaveBeenCalledTimes(1)
	expect(redirectPost).toHaveBeenCalledWith('https://eligible-entry.conet.network/post', expect.objectContaining({redirect: 'error'}))
})
