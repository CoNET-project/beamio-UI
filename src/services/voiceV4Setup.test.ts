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

const key = '-----BEGIN PGP PUBLIC KEY BLOCK-----\nsynthetic'
const nodes = ['entrya', 'entryb'].map(domain => ({ domain, armoredPublicKey: key }) as NodeInfo)
const bytes = (length: number, encoding: 'hex' | 'base64') => randomBytes(length).toString(encoding)
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
/** B6 §5: setup failures after phase A surface through the terminal event at the deadline. */
const until = async (cond: () => boolean, limit: number) => { while (!cond() && Date.now() < limit) await wait(5) }
const setupFailure = { cause: 'voice_accept_or_relay_failed' }
const originalFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = originalFetch })

function material(deadlineMs: number) {
	const caller = Wallet.createRandom()
	const callee = Wallet.createRandom()
	const stranger = Wallet.createRandom()
	const channel = (): VoiceV4RuntimeChannel => {
		const sid = bytes(16, 'hex')
		const wk = bytes(32, 'base64')
		const timestamp = Math.floor(Date.now() / 1000)
		const temp = stranger.address.toLowerCase()
		return {
			sid, wk, temp, key: bytes(32, 'base64'), tempPgpArmor: key,
			listens: Object.fromEntries(nodes.map(node => [node.domain, {
				command: 'voice_listen', v: 3, sessionId: sid, wk, temp, timestamp, tempSig: 'synthetic',
				pay: { role: 'cv', temp, notAfter: timestamp + 120, maxBytes: 0, maxSeconds: 0, sig: 'synthetic', payer: callee.address },
			}])),
		}
	}
	const cfg: VoiceCallV4Config = {
		v: 4, setupDeadline: Date.now() + deadlineMs, callId: bytes(16, 'hex'), sessionId: bytes(16, 'hex'),
		role: 'caller', self: caller.address.toLowerCase(), peer: callee.address.toLowerCase(), uiKey: bytes(32, 'base64'),
		own: { voice: channel(), video: channel() }, remote: { voice: channel(), video: channel() }, avoidRoutes: [],
	}
	return { cfg, caller, callee, stranger }
}

/**
 * The fake relay answers voice_unlisten the way CoNET-SI does: handleVoiceUnlisten (voiceForward.ts:290–297) replies
 * response200Html with JSON {ok:true, sessionId}. Other non-stream POSTs (chunks) are not commands and return null.
 */
function relayUnlistenAck(init: RequestInit): Response | null {
	let command: { command?: unknown; sessionId?: unknown }
	try { command = JSON.parse((JSON.parse(String(init.body)) as { packet: string }).packet) } catch { return null }
	if (command.command !== 'voice_unlisten' || typeof command.sessionId !== 'string') return null
	const text = JSON.stringify({ ok: true, sessionId: command.sessionId })
	return { ok: true, status: 200, redirected: false, text: async () => text } as unknown as Response
}

function fetchAdapter(post: (signal: AbortSignal, url: RequestInfo | URL, init: RequestInit) => Promise<Response>) {
	const streams = new Map<string, (frame: unknown) => void>()
	globalThis.fetch = jest.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
		const signal = init!.signal!
		if ((init!.headers as Record<string, string>).Accept !== 'text/event-stream') return post(signal, _url, init!)
		const { packet } = JSON.parse(String(init!.body)) as { packet: string }
		const { sessionId } = JSON.parse(packet) as { sessionId: string }
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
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

function readyState(session: VoiceV4Session) {
	return session as unknown as { active: boolean; readySeen: Set<string>; own: { voice: { abort: AbortController }; video: { abort: AbortController } } }
}

test('headers with a stalled POST body cannot hold setup beyond its deadline or acknowledge it late', async () => {
	const { cfg, caller } = material(240)
	// The peer's accept announces the relays; the ready POSTs go to them and stall there.
	cfg.remote.voice.relay = 'entrya'
	cfg.remote.video.relay = 'entryb'
	const completes: Array<() => void> = []
	const signals: AbortSignal[] = []
	const posted = fetchAdapter(async signal => {
		signals.push(signal)
		return {
			ok: true, redirected: false,
			text: () => new Promise<string>(resolve => { completes.push(() => resolve('{"ok":true}')) }),
		} as Response
	})
	const emitted = jest.fn()
	const terminal = jest.fn()
	const session = new VoiceV4Session(cfg, nodes, caller.address, text => caller.signMessage(text), emitted, terminal)
	// Phase A (own listens) is up; the stalled ready POSTs now hold phase B until the deadline.
	expect(await session.start()).toBe(true)
	await until(() => terminal.mock.calls.length > 0, cfg.setupDeadline + 500)
	expect(terminal).toHaveBeenCalledWith(expect.objectContaining(setupFailure))
	expect(Date.now() - cfg.setupDeadline).toBeLessThan(300)
	expect(posted.size).toBe(2)
	expect(signals).toHaveLength(2)
	expect(signals.every(signal => signal.aborted)).toBe(true)
	expect(completes).toHaveLength(2)
	for (const complete of completes) complete()
	await Promise.resolve()
	expect(readyState(session).active).toBe(false)
	expect(emitted).not.toHaveBeenCalled()
})

test('a hung external signer or a late signature cannot send a ready probe', async () => {
	const { cfg, caller } = material(200)
	cfg.remote.voice.relay = 'entrya'
	cfg.remote.video.relay = 'entryb'
	const releases: Array<(value: string) => void> = []
	const post = jest.fn(async () => ({ ok: true, redirected: false, text: async () => '{"ok":true}' } as Response))
	fetchAdapter(post)
	const terminal = jest.fn()
	const session = new VoiceV4Session(cfg, nodes, caller.address,
		() => new Promise(resolve => releases.push(resolve)), jest.fn(), terminal)
	expect(await session.start()).toBe(true)
	await until(() => terminal.mock.calls.length > 0, cfg.setupDeadline + 500)
	expect(terminal).toHaveBeenCalledWith(expect.objectContaining(setupFailure))
	expect(releases).toHaveLength(2)
	for (const resolve of releases) resolve('late')
	await Promise.resolve()
	expect(post).not.toHaveBeenCalled()
	expect(readyState(session).own.voice.abort.signal.aborted).toBe(true)
	expect(readyState(session).own.video.abort.signal.aborted).toBe(true)
})

test('only one authenticated media role cannot activate, and wrong role, account or call controls never advance readiness', async () => {
	const { cfg, caller, callee, stranger } = material(650)
	cfg.remote.voice.relay = 'entrya'
	cfg.remote.video.relay = 'entryb'
	const streams = fetchAdapter(async () => ({ ok: true, redirected: false, text: async () => '{"ok":true}' } as Response))
	const emitted = jest.fn()
	const terminal = jest.fn()
	const session = new VoiceV4Session(cfg, nodes, caller.address, text => caller.signMessage(text), emitted, terminal)
	expect(() => new VoiceV4Session(cfg, nodes, stranger.address, text => stranger.signMessage(text), emitted))
		.toThrow('bad_v4_config')
	const starting = session.start()
	try {
		for (let i = 0; i < 30 && streams.size < 2; i++) await wait(5)
		expect(streams.size).toBe(2)
		const control = async (which: 'voice' | 'video', signer: typeof callee, role: 0 | 1, seq: number, callId = cfg.callId) => {
			const at = Date.now()
			// R3-P1: the peer's ready names the relays the peer announced (cfg.remote labels).
			const voiceRelay = cfg.remote.voice.relay!.toUpperCase(), videoRelay = cfg.remote.video.relay!.toUpperCase()
			const unsigned = { type: 'voice_channel_ready_v3', callId, sessionId: cfg.sessionId, from: cfg.peer, at, seq, voiceRelay, videoRelay }
			const text = [
				'CoNET voice_frame_v2', 'type:' + unsigned.type, 'callId:' + callId, 'sessionId:' + cfg.sessionId,
				'from:' + cfg.peer, 'at:' + at, 'seq:' + seq,
				'voiceRelay:' + voiceRelay, 'videoRelay:' + videoRelay,
			].join('\n')
			const data = new TextEncoder().encode(JSON.stringify({ ...unsigned, sig: await signer.signMessage(text) }))
			const { sid, wk, key: ownKey } = cfg.own[which]
			const literal = await sealVoiceV4Chunk({
				sid, key: Buffer.from(ownKey, 'base64'), wk: Buffer.from(wk, 'base64'), kind: 2, role,
				seq, captureMs: at, frameId: 0, data,
			})
			return { t: 'c', d: Buffer.from(literal.subarray(36)).toString('base64') }
		}
		streams.get(cfg.own.voice.sid)!(await control('voice', callee, 1, 1))
		for (const frame of [
			await control('video', callee, 0, 1),
			await control('video', stranger, 1, 2),
			await control('video', callee, 1, 3, '0'.repeat(32)),
		]) streams.get(cfg.own.video.sid)!(frame)
		expect(await starting).toBe(true)
		expect([...readyState(session).readySeen]).toEqual(['voice'])
		expect(readyState(session).active).toBe(false)
		await until(() => terminal.mock.calls.length > 0, cfg.setupDeadline + 500)
		expect(terminal).toHaveBeenCalledWith(expect.objectContaining(setupFailure))
		// A late, valid video ready after the setup failure must not revive readiness.
		streams.get(cfg.own.video.sid)!(await control('video', callee, 1, 4))
		await Promise.resolve()
		expect([...readyState(session).readySeen]).toEqual(['voice'])
		expect(readyState(session).active).toBe(false)
		expect(emitted).not.toHaveBeenCalled()
	} finally { await session.stop(false) }
})

test('an SSE stream that never supplies ready closes with the original setup deadline', async () => {
	const { cfg, caller } = material(220)
	const listening: AbortSignal[] = []
	const fetched = jest.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
		if ((init!.headers as Record<string, string>).Accept !== 'text/event-stream')
			return { ok: true, redirected: false, text: async () => '{"ok":true}' } as Response
		listening.push(init!.signal!)
		return { ok: true, redirected: false, body: new ReadableStream<Uint8Array>() } as unknown as Response
	})
	globalThis.fetch = fetched
	const session = new VoiceV4Session(cfg, nodes, caller.address, text => caller.signMessage(text), jest.fn())
	expect(await session.start()).toBe(false)
	expect(Date.now() - cfg.setupDeadline).toBeLessThan(300)
	expect(listening).toHaveLength(2)
	expect(listening.every(signal => signal.aborted)).toBe(true)
})

test('a stalled video round keeps its original entry roster while audio refreshes it', async () => {
	// The 4200 ms deadline is only headroom: the test completes in about 1 s and does not check the deadline.
	const { cfg, caller } = material(4200)
	// Precondition (J754): announced relays are real registered nodes; the roster excludes the relay itself.
	cfg.remote.voice.relay = 'entryd'
	cfg.remote.video.relay = 'entryd'
	const c = { ...nodes[0], domain: 'entryc' }
	const d = { ...nodes[0], domain: 'entryd' }
	// Only the refreshed roster contains entrye. Math.random near 1 keeps the candidate order fixed.
	const e = { ...nodes[0], domain: 'entrye' }
	const random = jest.spyOn(Math, 'random').mockReturnValue(0.999999)
	// Fixture (add12): own listens exist for every roster node, so c, d and e are signed relays and entries.
	for (const wire of [cfg.own.voice, cfg.own.video]) {
		for (const dom of ['entryc', 'entryd', 'entrye']) {
			(wire.listens as Record<string, unknown>)[dom] = (wire.listens as Record<string, unknown>).entrya
		}
	}
	// A failed listen (401) and a closed stream are the same to openEntry: the product moves on to the next entry.
	const failed = { ok: false, status: 401, redirected: false } as Response
	// This stream is a closed SSE body carrying a not_found frame. openEntry ignores that frame (it accepts only voice_ready),
	// so this fixture does not separate not_found from a 401 or a closed stream; it proves only that the next entry is tried.
	const notFound = () => ({ ok: true, redirected: false, body: new ReadableStream<Uint8Array>({
		start(controller) {
			controller.enqueue(new TextEncoder().encode('data: {"ok":false,"error":"target_voice_session_not_found"}\r\n\r\n'))
			controller.close()
		},
	}) } as Response)
	// Video listens are recorded per entry: the first is held until the audio refresh, then closes with the frame above.
	const listenEntries: string[] = []
	let voiceFailed = false
	let releaseListen!: (response: Response) => void
	const heldListen = new Promise<Response>(resolve => { releaseListen = resolve })
	fetchAdapter(async () => { throw new Error('unexpected non-stream POST') })
	const sseFetch = globalThis.fetch
	globalThis.fetch = jest.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
		const headers = init!.headers as Record<string, string>
		if (headers.Accept === 'text/event-stream') {
			const packet = (JSON.parse(String(init!.body)) as { packet: string }).packet
			const command = JSON.parse(packet) as { sessionId?: string }
			if (command.sessionId === cfg.own.voice.sid) {
				// Audio listens fail, so the audio round exhausts its roster and schedules the refresh the test waits for.
				voiceFailed = true
				return failed
			}
			if (command.sessionId === cfg.own.video.sid) {
				listenEntries.push(new URL(String(url)).hostname.split('.')[0])
				return listenEntries.length === 1 ? heldListen : failed
			}
		}
		const unlistenAck = relayUnlistenAck(init!)
		if (unlistenAck) return unlistenAck
		return sseFetch(url, init!)
	}) as typeof fetch
	const refreshed = jest.fn(async () => ({ blockNumber: 2, blockHash: '0x' + 'b'.repeat(64), nodes: [...nodes, c, d, e] }))
	const session = new VoiceV4Session(cfg, [...nodes, c, d], caller.address, text => caller.signMessage(text), jest.fn(), undefined, refreshed)
	const starting = session.start()
	try {
		for (let i = 0; i < 800 && !refreshed.mock.calls.length; i++) await wait(5)
		// Audio refresh happened while the video round was held.
		expect(refreshed).toHaveBeenCalled()
		expect(voiceFailed).toBe(true)
		await wait(30)
		releaseListen(notFound())
		for (let i = 0; i < 400 && listenEntries.length < 4; i++) await wait(5)
		expect(listenEntries.length).toBeGreaterThanOrEqual(4)
		// Relay exclusion order (not the peer's announced relay): round one walks relay entrya's entries in roster order,
		// entryb (held, then closed), entryc and entryd. Math.random is fixed, so the order is deterministic.
		expect(listenEntries.slice(0, 3)).toEqual(['entryb', 'entryc', 'entryd'])
		// The fourth attempt is relay entryb's first entry, entrya (relay exclusion of entryb). A live re-read of the
		// roster would offer entrye here instead, so this exact check is what the video-refresh mutation turns red.
		expect(listenEntries[3]).toBe('entrya')
	} finally {
		random.mockRestore()
		globalThis.fetch = sseFetch
		await session.stop(false)
		await starting
	}
})

test('a canonical replacement aborts the entire routing epoch and cannot roll back to either old hash or height', async () => {
	const { cfg, caller } = material(2500)
	// D540 R7 (0.53.84): a send reaches only the announced relay, so the in-flight send needs one (entrya here).
	cfg.remote.voice.relay = 'entrya'
	const c = { ...nodes[0], domain:'entryc' }
	const d = { ...nodes[0], domain:'entryd' }
	const hash = (value: string) => '0x' + value.repeat(64)
	const read = jest.fn()
		.mockResolvedValueOnce({blockNumber:7, blockHash:hash('a'), nodes:[...nodes, c]})
		.mockResolvedValueOnce({blockNumber:7, blockHash:hash('b'), nodes:[...nodes, d]})
		.mockResolvedValueOnce({blockNumber:7, blockHash:hash('a'), nodes:[...nodes, c]})
		.mockResolvedValueOnce({blockNumber:6, blockHash:hash('c'), nodes:[]})
	const session = new VoiceV4Session(cfg, [...nodes, c], caller.address, text => caller.signMessage(text), jest.fn(), undefined, read)
	const internal = session as unknown as {
		routeSnapshot:{ entries:readonly NodeInfo[]; blockNumber:number; blockHash:string; revoked:AbortSignal }
		refresh(scope:{ signal:AbortSignal; deadline:number; current:() => boolean }):Promise<void>
		sendTo(which:'voice', literal:Uint8Array, scope:unknown):Promise<string>
	}
	const callerBudget = new AbortController()
	const scope = { signal:callerBudget.signal, deadline:cfg.setupDeadline, current:() => !callerBudget.signal.aborted }
	let lateReply!: (response: Response) => void
	let postSignal!: AbortSignal
	const lateBody = jest.fn(async () => '{"ok":true}')
	const fetch = jest.fn((_url: RequestInfo | URL, init?: RequestInit) => {
		postSignal = init!.signal!
		return new Promise<Response>(resolve => { lateReply = resolve })
	})
	globalThis.fetch = fetch
	try {
		await internal.refresh(scope)
		const former = internal.routeSnapshot
		const sending = internal.sendTo('voice', new Uint8Array(12), scope)
		for (let i = 0; i < 50 && !postSignal; i++) await wait(5)
		expect(postSignal.aborted).toBe(false)
		await internal.refresh(scope)
		expect(former.revoked.aborted).toBe(true)
		expect(await sending).toBe('unavailable')
		expect(postSignal.aborted).toBe(true)
		lateReply({ ok:true, redirected:false, text:lateBody } as Response)
		expect(lateBody).not.toHaveBeenCalled()
		expect(fetch).toHaveBeenCalledTimes(1)
		const replacement = internal.routeSnapshot
		expect(replacement.blockHash).toBe(hash('b'))
		expect(replacement.entries.map(node => node.domain)).toEqual(['entrya','entryb','entryd'])
		await internal.refresh(scope)
		await internal.refresh(scope)
		expect(internal.routeSnapshot).toBe(replacement)
	} finally { callerBudget.abort(); await session.stop(false) }
})

test('real VoiceV4Session setup completes to active when both channels announce same seq=1 and matching relays', async () => {
	const { cfg, caller, callee } = material(2000)
	cfg.remote.voice.relay = 'entrya'
	cfg.remote.video.relay = 'entryb'
	const streams = fetchAdapter(async () => ({ ok: true, redirected: false, text: async () => '{"ok":true}' } as Response))
	const emitted = jest.fn()
	const terminal = jest.fn()
	const emitActive = jest.fn()
	const session = new VoiceV4Session(
		cfg,
		nodes,
		caller.address,
		text => caller.signMessage(text),
		emitted,
		terminal,
		undefined,
		emitActive,
	)
	try {
		expect(await session.start()).toBe(true)
		for (let i = 0; i < 60 && streams.size < 2; i++) await wait(5)
		expect(streams.size).toBe(2)
		const control = async (which: 'voice' | 'video', seq: number) => {
			const at = Date.now()
			const voiceRelay = cfg.remote.voice.relay!.toUpperCase()
			const videoRelay = cfg.remote.video.relay!.toUpperCase()
			const unsigned = {
				type: 'voice_channel_ready_v3',
				callId: cfg.callId,
				sessionId: cfg.sessionId,
				from: cfg.peer,
				at,
				seq,
				voiceRelay,
				videoRelay,
			}
			const text = [
				'CoNET voice_frame_v2',
				'type:' + unsigned.type,
				'callId:' + cfg.callId,
				'sessionId:' + cfg.sessionId,
				'from:' + cfg.peer,
				'at:' + at,
				'seq:' + seq,
				'voiceRelay:' + voiceRelay,
				'videoRelay:' + videoRelay,
			].join('\n')
			const data = new TextEncoder().encode(JSON.stringify({ ...unsigned, sig: await callee.signMessage(text) }))
			const { sid, wk, key: ownKey } = cfg.own[which]
			const literal = await sealVoiceV4Chunk({
				sid,
				key: Buffer.from(ownKey, 'base64'),
				wk: Buffer.from(wk, 'base64'),
				kind: 2,
				role: 1,
				seq,
				captureMs: at,
				frameId: 0,
				data,
			})
			return { t: 'c', d: Buffer.from(literal.subarray(36)).toString('base64') }
		}
		streams.get(cfg.own.voice.sid)!(await control('voice', 1))
		streams.get(cfg.own.video.sid)!(await control('video', 1))
		await until(() => emitActive.mock.calls.length > 0, cfg.setupDeadline)
		expect(emitActive).toHaveBeenCalledTimes(1)
		expect(readyState(session).active).toBe(true)
		expect([...readyState(session).readySeen].sort()).toEqual(['video', 'voice'])
		expect(terminal).not.toHaveBeenCalled()
	} finally {
		await session.stop(false)
	}
})
