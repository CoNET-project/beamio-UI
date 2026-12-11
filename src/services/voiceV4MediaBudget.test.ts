/** @jest-environment node */
import { randomBytes, webcrypto } from 'crypto'
import { Wallet } from 'ethers'
import { VoiceV4Session } from '../../vendor/conet-chat-sdk/dist/worker/voice-v4-session.js'
import type { VoiceCallV4Config, VoiceV4RuntimeChannel } from '../../vendor/conet-chat-sdk/dist/voice-v4-runtime.js'
import type { NodeInfo } from '../../vendor/conet-chat-sdk/dist/types.js'

let mockPlaintext = Uint8Array.from([1, 2, 3])
const mockSealedFor: string[] = []

jest.mock('../../vendor/conet-chat-sdk/dist/voice-channel-v2.js', () => ({
	base64ToBytes: (value: string) => new Uint8Array(Buffer.from(value, 'base64')),
	aesDecryptV1: async () => mockPlaintext,
	aesEncryptV1: async () => 'encrypted',
}))

jest.mock('../../vendor/conet-chat-sdk/dist/voice-v4-media.js', () => ({
	openVoiceV4Blob: async () => ({}),
	sealVoiceV4Chunk: async ({ kind, data }: { kind: number; data: Uint8Array }) => new Uint8Array([kind, ...data]),
	VoiceV4ReceiveWindow: class { accept() { return true } },
	forgetVoiceV4NonceSequence: jest.fn(),
}))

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
const nodes = ['entrya', 'entryb', 'entryc', 'relay'].map(domain => ({ domain, armoredPublicKey: keyFor(domain) }) as NodeInfo)
const bytes = (length: number, encoding: 'hex' | 'base64') => randomBytes(length).toString(encoding)
const originalFetch = globalThis.fetch

beforeEach(() => {
	mockSealedFor.length = 0
	mockPlaintext = Uint8Array.from([1, 2, 3])
})
afterEach(() => {
	globalThis.fetch = originalFetch
	jest.useRealTimers()
})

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
	active: boolean
	remote: Record<'voice' | 'video', { relay: NodeInfo | null }>
	own: Record<'voice' | 'video', { wire: VoiceV4RuntimeChannel }>
	routeSnapshot: unknown
	sendTo(which: 'voice', literal: Uint8Array, scope: unknown, only?: NodeInfo): Promise<string>
	openEntry(which: 'voice', relay: NodeInfo, entry: NodeInfo, inner: string, scope: unknown, snapshot: never): Promise<boolean>
	unlisten(which: 'voice', relay: NodeInfo, entry: NodeInfo, scope: unknown, snapshot: never): Promise<boolean>
}

function open() {
	const { cfg, caller } = material()
	const session = new VoiceV4Session(cfg, nodes, caller.address, text => caller.signMessage(text), jest.fn())
	const internal = session as unknown as Internal
	internal.active = true
	internal.remote.voice.relay = nodes[3]
	internal.remote.video.relay = nodes[3]
	return { session, internal, cfg }
}

const abortingFetch = () => jest.fn((_url: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
	const signal = init?.signal
	if (signal?.aborted) reject(new Error('aborted'))
	else signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
}))

const fakeScope = () => ({
	signal: new AbortController().signal,
	deadline: Date.now() + 12_000,
	current: () => true,
})

async function waitForFetch(fetch: jest.Mock) {
	for (let i = 0; i < 100 && fetch.mock.calls.length === 0; i++) {
		await new Promise<void>(resolve => setImmediate(resolve))
	}
	expect(fetch).toHaveBeenCalled()
}

describe('voice v4 media frame budget (P52)', () => {
	test('media frame aborts a hanging attempt at 1.5 s', async () => {
		const { session, cfg } = open()
		const fetch = abortingFetch()
		globalThis.fetch = fetch as unknown as typeof globalThis.fetch
		try {
			const startedAt = Date.now()
			const pending = session.send({ callId: cfg.callId, payload: 'synthetic', mediaKind: 'video' })
			await waitForFetch(fetch)
			const signal = fetch.mock.calls[0][1]?.signal
			await pending
			expect(fetch).toHaveBeenCalledTimes(1)
			expect(signal?.aborted).toBe(true)
			expect(Date.now() - startedAt).toBeGreaterThanOrEqual(1_400)
			expect(Date.now() - startedAt).toBeLessThan(1_800)
		} finally { await session.stop(false) }
	})

	test('media frame stops when less than 0.6 s remains', async () => {
		const { session, cfg } = open()
		const fetch = abortingFetch()
		globalThis.fetch = fetch as unknown as typeof globalThis.fetch
		try {
			const startedAt = Date.now()
			const pending = session.send({ callId: cfg.callId, payload: 'synthetic', mediaKind: 'video' })
			await waitForFetch(fetch)
			await pending
			expect(fetch).toHaveBeenCalledTimes(1)
			expect(Date.now() - startedAt).toBeLessThanOrEqual(2_000)
			expect(Date.now() - startedAt).toBeGreaterThanOrEqual(1_500)
		} finally { await session.stop(false) }
	})

	test('media frame later attempts use only the remaining budget', async () => {
		const { session, cfg } = open()
		const fetch = jest.fn()
			.mockImplementationOnce((_url: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
				const signal = init?.signal
				const fail = () => reject(new Error('transport'))
				if (signal?.aborted) fail()
				else {
					signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
					setTimeout(fail, 100)
				}
			}))
			.mockImplementation((_url: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
				const signal = init?.signal
				if (signal?.aborted) reject(new Error('aborted'))
				else signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
			}))
		globalThis.fetch = fetch as unknown as typeof globalThis.fetch
		try {
			const startedAt = Date.now()
			const pending = session.send({ callId: cfg.callId, payload: 'synthetic', mediaKind: 'video' })
			await waitForFetch(fetch)
			await new Promise(resolve => setTimeout(resolve, 120))
			expect(fetch).toHaveBeenCalledTimes(2)
			const secondStartedAt = Date.now()
			await pending
			expect(Date.now() - secondStartedAt).toBeGreaterThanOrEqual(1_400)
			expect(Date.now() - secondStartedAt).toBeLessThan(2_000)
			expect(Date.now() - startedAt).toBeLessThanOrEqual(2_000)
		} finally { await session.stop(false) }
	})

	test('media frame still tries at most three entries', async () => {
		const { session, cfg } = open()
		const fetch = jest.fn(async () => ({ ok: false, redirected: false, status: 503, text: async () => '' }) as unknown as Response)
		globalThis.fetch = fetch as unknown as typeof globalThis.fetch
		try {
			await session.send({ callId: cfg.callId, payload: 'synthetic', mediaKind: 'video' })
			expect(fetch).toHaveBeenCalledTimes(3)
		} finally { await session.stop(false) }
	})

	test('control frames, page control and listen keep 12 s', async () => {
		const timeoutSpy = jest.spyOn(global, 'setTimeout')
		const ready = open()
		const readyFetch = abortingFetch()
		globalThis.fetch = readyFetch as unknown as typeof globalThis.fetch
		try {
			const controller = new AbortController()
			const scope = { ...fakeScope(), signal: controller.signal, current: () => !controller.signal.aborted }
			const postPending = ready.internal.sendTo('voice', new Uint8Array([1]), scope, nodes[3])
			await waitForFetch(readyFetch)
			controller.abort()
			await postPending
			expect(readyFetch).toHaveBeenCalledTimes(1)
			const readyTimeouts = timeoutSpy.mock.calls.map(([, ms]) => Number(ms))
			expect(readyTimeouts[readyTimeouts.length - 1]).toBeGreaterThan(11_800)
		} finally { await ready.session.stop(false) }

		const page = open()
		const pageFetch = abortingFetch()
		globalThis.fetch = pageFetch as unknown as typeof globalThis.fetch
		mockPlaintext = new TextEncoder().encode(JSON.stringify({
			type: 'voice_video_enable_v1', callId: page.cfg.callId, timestamp: Date.now(),
		}))
		try {
			const pagePending = page.session.send({ callId: page.cfg.callId, payload: 'synthetic' })
			await waitForFetch(pageFetch)
			await page.session.stop(false)
			await pagePending
			expect(pageFetch).toHaveBeenCalledTimes(1)
			const pageTimeouts = timeoutSpy.mock.calls.map(([, ms]) => Number(ms))
			expect(pageTimeouts[pageTimeouts.length - 1]).toBeGreaterThan(11_800)
		} finally { await page.session.stop(false) }

		const listening = open()
		const listenFetch = abortingFetch()
		globalThis.fetch = listenFetch as unknown as typeof globalThis.fetch
		try {
			const controller = new AbortController()
			const scope = { ...fakeScope(), signal: controller.signal, current: () => !controller.signal.aborted }
			const listenPending = listening.internal.unlisten(
				'voice', nodes[3], nodes[0], scope, listening.internal.routeSnapshot as never,
			)
			await waitForFetch(listenFetch)
			controller.abort()
			await listenPending
			expect(listenFetch).toHaveBeenCalledTimes(1)
			expect(timeoutSpy.mock.calls.some(([, ms]) => Number(ms) > 11_800 && Number(ms) <= 12_000)).toBe(true)
		} finally { await listening.session.stop(false) }
		timeoutSpy.mockRestore()
	})
})
