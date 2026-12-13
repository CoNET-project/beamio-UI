/** @jest-environment node */
import { randomBytes, webcrypto } from 'crypto'
import { ReadableStream } from 'stream/web'
import { Wallet } from 'ethers'
import { VoiceV4Session } from '../../vendor/conet-chat-sdk/dist/worker/voice-v4-session.js'
import { sealVoiceV4Chunk } from '../../vendor/conet-chat-sdk/dist/voice-v4-media.js'
import type { VoiceCallV4Config, VoiceV4RuntimeChannel } from '../../vendor/conet-chat-sdk/dist/voice-v4-runtime.js'
import type { NodeInfo } from '../../vendor/conet-chat-sdk/dist/types.js'

jest.mock('../../vendor/conet-chat-sdk/dist/envelope.js', () => ({
	buildPostBody: (packet: string) => ({ packet }),
	encryptOpaqueVoiceCommand: async (command: unknown) => JSON.stringify(command),
	encryptVoiceChunkLiteral: async (literal: Uint8Array) => Buffer.from(literal).toString('base64'),
	wrapArmorToEntryRoute: async (packet: string) => packet,
}))

if (!globalThis.crypto) Object.assign(globalThis, { crypto: webcrypto })

const KEY = '-----BEGIN PGP PUBLIC KEY BLOCK-----\nsynthetic'
const NODES = ['entrya', 'entryb'].map(domain => ({ domain, armoredPublicKey: KEY }) as NodeInfo)
const bytes = (length: number, encoding: 'hex' | 'base64') => randomBytes(length).toString(encoding)
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const until = async (cond: () => boolean, limit: number) => { while (!cond() && Date.now() < limit) await wait(5) }
const originalFetch = globalThis.fetch

afterEach(() => {
	globalThis.fetch = originalFetch
	jest.restoreAllMocks()
})

function setupMaterial(role: 'caller' | 'callee', prelisten = false) {
	const selfWallet = Wallet.createRandom()
	const peerWallet = Wallet.createRandom()
	const stranger = Wallet.createRandom()
	const channel = (): VoiceV4RuntimeChannel => {
		const sid = bytes(16, 'hex')
		const wk = bytes(32, 'base64')
		const timestamp = Math.floor(Date.now() / 1000)
		const temp = stranger.address.toLowerCase()
		return {
			sid, wk, temp, key: bytes(32, 'base64'), tempPgpArmor: KEY,
			listens: Object.fromEntries(NODES.map(node => [node.domain, {
				command: 'voice_listen', v: 3, sessionId: sid, wk, temp, timestamp, tempSig: 'synthetic',
				pay: { role: 'cv', temp, notAfter: timestamp + 120, maxBytes: 0, maxSeconds: 0, sig: 'synthetic', payer: selfWallet.address },
			}])),
		}
	}
	const cfg: VoiceCallV4Config = {
		v: 4,
		setupDeadline: Date.now() + 60_000,
		callId: bytes(16, 'hex'),
		sessionId: bytes(16, 'hex'),
		role,
		self: selfWallet.address.toLowerCase(),
		peer: peerWallet.address.toLowerCase(),
		uiKey: bytes(32, 'base64'),
		own: { voice: channel(), video: channel() },
		remote: {
			voice: { ...channel(), relay: 'entrya' },
			video: { ...channel(), relay: 'entryb' },
		},
		avoidRoutes: [],
		...(prelisten ? { prelisten: true as const } : {}),
	}
	return { cfg, selfWallet, peerWallet }
}

function installSseFetch() {
	const streams = new Map<string, (frame: unknown) => void>()
	globalThis.fetch = jest.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
		const signal = init!.signal!
		if ((init!.headers as Record<string, string>).Accept !== 'text/event-stream') {
			return { ok: true, status: 200, redirected: false, text: async () => '{"ok":true}' } as Response
		}
		const { packet } = JSON.parse(String(init!.body)) as { packet: string }
		const { sessionId } = JSON.parse(packet) as { sessionId: string }
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				signal.addEventListener('abort', () => {
					try { controller.close() } catch { /* stream already closed */ }
				}, { once: true })
				const push = (frame: unknown) => {
					if (!signal.aborted) controller.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(frame) + '\r\n\r\n'))
				}
				streams.set(sessionId, push)
				push({ type: 'voice_ready', ok: true, listen: 3, v: 2, sessionId })
			},
		})
		return { ok: true, redirected: false, body } as Response
	})
	return streams
}

async function sealPeerControl(
	cfg: VoiceCallV4Config,
	peerWallet: Wallet,
	which: 'voice' | 'video',
	seq: number,
	payload: { type: 'voice_end_v1' } | { type: 'voice_channel_ready_v3'; voiceRelay: string; videoRelay: string },
) {
	const at = Date.now()
	const base = { type: payload.type, callId: cfg.callId, sessionId: cfg.sessionId, from: cfg.peer, at, seq }
	const unsigned = payload.type === 'voice_channel_ready_v3'
		? { ...base, voiceRelay: payload.voiceRelay, videoRelay: payload.videoRelay }
		: base
	const lines = [
		'CoNET voice_frame_v2',
		`type:${base.type}`,
		`callId:${base.callId}`,
		`sessionId:${base.sessionId}`,
		`from:${base.from}`,
		`at:${base.at}`,
		`seq:${base.seq}`,
	]
	if (payload.type === 'voice_channel_ready_v3') {
		lines.push(`voiceRelay:${payload.voiceRelay}`, `videoRelay:${payload.videoRelay}`)
	}
	const sig = await peerWallet.signMessage(lines.join('\n'))
	const data = new TextEncoder().encode(JSON.stringify({ ...unsigned, sig }))
	const { sid, wk, key } = cfg.own[which]
	const literal = await sealVoiceV4Chunk({
		sid,
		key: Buffer.from(key, 'base64'),
		wk: Buffer.from(wk, 'base64'),
		kind: 2,
		role: cfg.role === 'caller' ? 1 : 0,
		seq,
		captureMs: at,
		frameId: 0,
		data,
	})
	return { t: 'c', d: Buffer.from(literal.subarray(36)).toString('base64') }
}

type SessionInternal = {
	setupScope: { release: () => void; signal: AbortSignal } | null
	setupTimer: ReturnType<typeof setTimeout> | null
	stopped: boolean
}

test('B1: failSetup releases 60s setupScope budget timer and clears setupScope without test-side cleanup', async () => {
	installSseFetch()
	const { cfg, selfWallet } = setupMaterial('caller', true)
	const terminal = jest.fn()
	const session = new VoiceV4Session(cfg, NODES, selfWallet.address, text => selfWallet.signMessage(text), jest.fn(), terminal)
	expect(await session.start()).toBe(true)

	const priv = session as unknown as SessionInternal
	expect(priv.setupScope).not.toBeNull()
	expect(priv.setupTimer).not.toBeNull()
	const releaseSpy = jest.spyOn(priv.setupScope!, 'release')
	let setupScopeAtTerminate: unknown = 'unset'
	let releaseCallsAtTerminate = -1
	const sessionAny = session as unknown as { terminate: (cause: string) => void }
	const origTerminate = sessionAny.terminate.bind(session)
	jest.spyOn(sessionAny, 'terminate').mockImplementation((cause: string) => {
		setupScopeAtTerminate = priv.setupScope
		releaseCallsAtTerminate = releaseSpy.mock.calls.length
		origTerminate(cause)
	})

	const badAttachCfg: VoiceCallV4Config = {
		...cfg,
		prelisten: false,
		remote: {
			voice: { ...cfg.remote.voice, relay: 'unknown-relay' },
			video: cfg.remote.video,
		},
	}
	expect(session.attach(badAttachCfg)).toBe(false)
	expect(setupScopeAtTerminate).toBeNull()
	expect(releaseCallsAtTerminate).toBe(1)
	expect(releaseSpy).toHaveBeenCalledTimes(1)
	expect(priv.setupScope).toBeNull()
	expect(priv.setupTimer).toBeNull()
	expect(terminal).toHaveBeenCalledTimes(1)
})

test('B1: stop during phase B clears setupTimer and releases setupScope without test-side cleanup', async () => {
	installSseFetch()
	const { cfg, selfWallet } = setupMaterial('callee')
	const session = new VoiceV4Session(cfg, NODES, selfWallet.address, text => selfWallet.signMessage(text), jest.fn(), jest.fn())
	expect(await session.start()).toBe(true)

	const priv = session as unknown as SessionInternal
	expect(priv.setupScope).not.toBeNull()
	expect(priv.setupTimer).not.toBeNull()
	const releaseSpy = jest.spyOn(priv.setupScope!, 'release')

	await session.stop(false)
	expect(releaseSpy).toHaveBeenCalledTimes(1)
	expect(priv.setupScope).toBeNull()
	expect(priv.setupTimer).toBeNull()
	expect(priv.stopped).toBe(true)
})

test('B1: peer voice_end_v1 during phase B clears setupTimer and releases setupScope', async () => {
	const streams = installSseFetch()
	const { cfg, selfWallet, peerWallet } = setupMaterial('callee')
	const terminal = jest.fn()
	const session = new VoiceV4Session(cfg, NODES, selfWallet.address, text => selfWallet.signMessage(text), jest.fn(), terminal)
	expect(await session.start()).toBe(true)

	const priv = session as unknown as SessionInternal
	expect(priv.setupScope).not.toBeNull()
	expect(priv.setupTimer).not.toBeNull()
	const releaseSpy = jest.spyOn(priv.setupScope!, 'release')

	streams.get(cfg.own.voice.sid)!(await sealPeerControl(cfg, peerWallet, 'voice', 1, { type: 'voice_end_v1' }))
	await until(() => terminal.mock.calls.length > 0, Date.now() + 2000)

	expect(releaseSpy).toHaveBeenCalledTimes(1)
	expect(priv.setupScope).toBeNull()
	expect(priv.setupTimer).toBeNull()
	expect(terminal).toHaveBeenCalledWith(expect.objectContaining({ cause: 'authenticated_peer_end' }))
})

test('B1: invalid announce during setup releases setupScope while keeping setupScope aborted for beginSetup', async () => {
	const streams = installSseFetch()
	const { cfg, selfWallet, peerWallet } = setupMaterial('callee')
	const terminal = jest.fn()
	const session = new VoiceV4Session(cfg, NODES, selfWallet.address, text => selfWallet.signMessage(text), jest.fn(), terminal)
	expect(await session.start()).toBe(true)

	const priv = session as unknown as SessionInternal
	const keptScope = priv.setupScope!
	expect(keptScope).not.toBeNull()
	const releaseSpy = jest.spyOn(keptScope, 'release')

	streams.get(cfg.own.voice.sid)!(
		await sealPeerControl(cfg, peerWallet, 'voice', 1, { type: 'voice_channel_ready_v3', voiceRelay: 'WRONGRELAY', videoRelay: 'ENTRYB' }),
	)
	await until(() => keptScope.signal.aborted, Date.now() + 2000)

	expect(keptScope.signal.aborted).toBe(true)
	expect(priv.setupScope).toBe(keptScope)
	expect(releaseSpy).toHaveBeenCalledTimes(1)

	streams.get(cfg.own.voice.sid)!(
		await sealPeerControl(cfg, peerWallet, 'voice', 2, { type: 'voice_channel_ready_v3', voiceRelay: 'ENTRYA', videoRelay: 'ENTRYB' }),
	)
	await until(() => terminal.mock.calls.length > 0, Date.now() + 2000)
	expect(priv.setupScope).toBeNull()
	expect(priv.setupTimer).toBeNull()
})

test('B1: aborted setupScope cleanup via beginSetup does not commit second valid ready receive state', async () => {
	const assert = require('node:assert/strict') as typeof import('node:assert/strict')
	const streams = installSseFetch()
	const { cfg, selfWallet, peerWallet } = setupMaterial('callee')
	let resolveTerminal!: () => void
	const terminalDone = new Promise<void>(resolve => { resolveTerminal = resolve })
	const terminal = jest.fn(() => resolveTerminal())
	const session = new VoiceV4Session(cfg, NODES, selfWallet.address, text => selfWallet.signMessage(text), jest.fn(), terminal)
	expect(await session.start()).toBe(true)

	const priv = session as unknown as SessionInternal & {
		own: { voice: { lastControl: number; window: { canAccept: (seq: number) => boolean } } }
		readySeen: Set<string>
		announcedSeq: number
	}
	const keptScope = priv.setupScope!
	expect(keptScope).not.toBeNull()
	const abortDone = new Promise<void>(resolve => {
		if (keptScope.signal.aborted) resolve()
		else keptScope.signal.addEventListener('abort', () => resolve(), { once: true })
	})

	streams.get(cfg.own.voice.sid)!(
		await sealPeerControl(cfg, peerWallet, 'voice', 1, { type: 'voice_channel_ready_v3', voiceRelay: 'WRONGRELAY', videoRelay: 'ENTRYB' }),
	)
	await abortDone

	streams.get(cfg.own.voice.sid)!(
		await sealPeerControl(cfg, peerWallet, 'voice', 2, { type: 'voice_channel_ready_v3', voiceRelay: 'ENTRYA', videoRelay: 'ENTRYB' }),
	)
	await terminalDone

	assert.equal(priv.own.voice.lastControl, 0, 'aborted candidate must not commit lastControl')
	assert.equal(priv.announcedSeq, 0, 'aborted candidate must not commit announcedSeq')
	assert.equal(priv.readySeen.size, 0, 'aborted candidate must not commit readySeen')
	assert.equal(priv.own.voice.window.canAccept(2), true, 'aborted candidate must not commit receive window')
	expect(priv.setupScope).toBeNull()
	expect(priv.setupTimer).toBeNull()
	expect(terminal).toHaveBeenCalledTimes(1)
	expect(terminal).toHaveBeenCalledWith(expect.objectContaining({ cause: 'voice_accept_or_relay_failed' }))
})
