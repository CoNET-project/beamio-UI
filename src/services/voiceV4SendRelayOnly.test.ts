/** @jest-environment node */
// D540 R7 (PWA 0.53.84): the voice v4 send path reaches only the announced relay (target.relay).
// No blind fallback over the route snapshot, and no rewrite of target.relay after a successful send.
import { randomBytes, webcrypto } from 'crypto'
import { Wallet } from 'ethers'
import { VoiceV4Session } from '../../vendor/conet-chat-sdk/dist/worker/voice-v4-session.js'
import type { VoiceCallV4Config, VoiceV4RuntimeChannel } from '../../vendor/conet-chat-sdk/dist/voice-v4-runtime.js'
import type { NodeInfo } from '../../vendor/conet-chat-sdk/dist/types.js'

// Records the armored key each literal was sealed to, i.e. the relay the send was addressed to.
const mockSealedFor: string[] = []

jest.mock('../../vendor/conet-chat-sdk/dist/envelope.js', () => ({
	buildPostBody: (packet: string) => ({ packet }),
	encryptOpaqueVoiceCommand: async (command: unknown) => JSON.stringify(command),
	encryptVoiceChunkLiteral: async (literal: Uint8Array, armored: string) => {
		mockSealedFor.push(armored)
		return Buffer.from(literal).toString('base64')
	},
	wrapArmorToEntryRoute: async (packet: string) => packet,
}))

if (!globalThis.crypto) Object.assign(globalThis, { crypto: webcrypto })

const keyFor = (domain: string) => `-----BEGIN PGP PUBLIC KEY BLOCK-----\nsynthetic-${domain}`
const nodes = ['entrya', 'entryb', 'entryc'].map(domain => ({ domain, armoredPublicKey: keyFor(domain) }) as NodeInfo)
const bytes = (length: number, encoding: 'hex' | 'base64') => randomBytes(length).toString(encoding)
const originalFetch = globalThis.fetch
beforeEach(() => { mockSealedFor.length = 0 })
afterEach(() => { globalThis.fetch = originalFetch })

function material() {
	const caller = Wallet.createRandom()
	const callee = Wallet.createRandom()
	const stranger = Wallet.createRandom()
	const channel = (): VoiceV4RuntimeChannel => {
		const sid = bytes(16, 'hex')
		const wk = bytes(32, 'base64')
		const timestamp = Math.floor(Date.now() / 1000)
		const temp = stranger.address.toLowerCase()
		return {
			sid, wk, temp, key: bytes(32, 'base64'), tempPgpArmor: keyFor('temp'),
			listens: Object.fromEntries(nodes.map(node => [node.domain, {
				command: 'voice_listen', v: 3, sessionId: sid, wk, temp, timestamp, tempSig: 'synthetic',
				pay: { role: 'cv', temp, notAfter: timestamp + 120, maxBytes: 0, maxSeconds: 0, sig: 'synthetic', payer: callee.address },
			}])),
		}
	}
	const cfg: VoiceCallV4Config = {
		v: 4, setupDeadline: Date.now() + 60_000, callId: bytes(16, 'hex'), sessionId: bytes(16, 'hex'),
		role: 'caller', self: caller.address.toLowerCase(), peer: callee.address.toLowerCase(), uiKey: bytes(32, 'base64'),
		own: { voice: channel(), video: channel() }, remote: { voice: channel(), video: channel() }, avoidRoutes: [],
	}
	return { cfg, caller }
}

type Internal = {
	remote: Record<'voice' | 'video', { relay: NodeInfo | null }>
	sendTo(which: 'voice', literal: Uint8Array, scope: unknown, only?: NodeInfo): Promise<string>
}

function open() {
	const { cfg, caller } = material()
	const session = new VoiceV4Session(cfg, nodes, caller.address, text => caller.signMessage(text), jest.fn())
	return { session, internal: session as unknown as Internal }
}

const scopeOf = () => {
	const controller = new AbortController()
	return { signal: controller.signal, deadline: Date.now() + 5000, current: () => !controller.signal.aborted }
}

const replyWith = (body: string) => jest.fn(async () => ({ ok: true, redirected: false, status: 200, text: async () => body }) as unknown as Response)

describe('voice v4 send path: only the announced relay (D540 R7)', () => {
	test('target.relay outside the snapshot or empty: nothing is sent, unavailable', async () => {
		const { session, internal } = open()
		const fetch = replyWith('{"ok":true}')
		globalThis.fetch = fetch as unknown as typeof globalThis.fetch
		try {
			internal.remote.voice.relay = { domain: 'entryz', armoredPublicKey: keyFor('entryz') }
			expect(await internal.sendTo('voice', new Uint8Array(12), scopeOf())).toBe('unavailable')
			internal.remote.voice.relay = null
			expect(await internal.sendTo('voice', new Uint8Array(12), scopeOf())).toBe('unavailable')
			expect(mockSealedFor).toEqual([])
			expect(fetch).not.toHaveBeenCalled()
		} finally { await session.stop(false) }
	})

	test('a valid target.relay is the only destination, and it is unchanged after success', async () => {
		const { session, internal } = open()
		const fetch = replyWith('{"ok":true}')
		globalThis.fetch = fetch as unknown as typeof globalThis.fetch
		try {
			const relay = nodes[1]
			internal.remote.voice.relay = relay
			expect(await internal.sendTo('voice', new Uint8Array(12), scopeOf())).toBe('accepted')
			expect(mockSealedFor).toEqual([keyFor('entryb')])
			expect(internal.remote.voice.relay).toBe(relay)
			expect(fetch).toHaveBeenCalledTimes(1)
		} finally { await session.stop(false) }
	})

	test('a failed send to target.relay is not redirected to another relay (B6 §6)', async () => {
		const { session, internal } = open()
		const fetch = jest.fn(async () => { throw new Error('transport') })
		globalThis.fetch = fetch as unknown as typeof globalThis.fetch
		try {
			const relay = nodes[0]
			internal.remote.voice.relay = relay
			expect(await internal.sendTo('voice', new Uint8Array(12), scopeOf())).toBe('unavailable')
			expect(mockSealedFor).toEqual([keyFor('entrya')])
			expect(internal.remote.voice.relay).toBe(relay)
		} finally { await session.stop(false) }
	})

	test('an explicit refusal from target.relay ends the send at that relay (B6 §6)', async () => {
		const { session, internal } = open()
		globalThis.fetch = replyWith('{"ok":false,"error":"voice_temp_reused"}') as unknown as typeof globalThis.fetch
		try {
			internal.remote.voice.relay = nodes[2]
			expect(await internal.sendTo('voice', new Uint8Array(12), scopeOf())).toBe('refused')
			expect(mockSealedFor).toEqual([keyFor('entryc')])
		} finally { await session.stop(false) }
	})

	test('readyProbe path with only keeps its own destination, whatever target.relay holds', async () => {
		const { session, internal } = open()
		const fetch = replyWith('{"ok":true}')
		globalThis.fetch = fetch as unknown as typeof globalThis.fetch
		try {
			internal.remote.voice.relay = null
			expect(await internal.sendTo('voice', new Uint8Array(12), scopeOf(), nodes[2])).toBe('accepted')
			expect(mockSealedFor).toEqual([keyFor('entryc')])
			// D546 (F7): a successful send to an explicit relay never rewrites the handle (target.relay stays as it was).
			expect(internal.remote.voice.relay).toBeNull()
			expect(fetch).toHaveBeenCalledTimes(1)
		} finally { await session.stop(false) }
	})
})
