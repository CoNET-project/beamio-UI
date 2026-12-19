/**
 * @jest-environment node
 */
// Voice upload: every request (status, chunk, direct) gives up after 45 s, including the body read.
// A timed-out request never falls back to the whole-file direct upload, and the held draft stays for a retry
// with the same sendId and the same ciphertext. Fake timers; each failing assertion is bounded. Synthetic values.
import { uploadEncryptedVoiceDataUrl, encryptVoiceBlob } from './voiceMessage'
import { heldVoice, holdRecording, resetDraftHolderForTest, sendHeldVoice, type VoiceSendSteps } from '../services/mediaDraftHolder'
import { resetMediaClaimsForTest } from '../services/chatMediaSend'
import { resetPendingSendsForTest } from '../services/pendingSends'

jest.mock('../services/chatMediaWorkerBridge', () => ({ fetchAndDecryptFragment: jest.fn() }))
jest.mock('./mediaFragment', () => ({ runChatMediaTask: jest.fn() }))

if (!(globalThis as { crypto?: { subtle?: unknown } }).crypto?.subtle) {
	// eslint-disable-next-line @typescript-eslint/no-var-requires
	;(globalThis as unknown as { crypto: unknown }).crypto = require('crypto').webcrypto
}

// Minimal Blob and FormData for the node test environment (only the calls the upload path makes).
class ShimBlob {
	size: number
	type: string
	private readonly bytes: Buffer
	constructor(parts: unknown[] = [], options: { type?: string } = {}) {
		this.bytes = Buffer.concat(parts.map(p => (p instanceof Uint8Array ? Buffer.from(p) : Buffer.from(String(p)))))
		this.size = this.bytes.length
		this.type = options.type ?? ''
	}
	arrayBuffer(): Promise<ArrayBuffer> {
		return Promise.resolve(this.bytes.buffer.slice(this.bytes.byteOffset, this.bytes.byteOffset + this.bytes.byteLength) as ArrayBuffer)
	}
}
class ShimFormData {
	readonly entries: Array<[string, unknown]> = []
	append(key: string, value: unknown): void { this.entries.push([key, value]) }
}
const globals = globalThis as unknown as { Blob?: unknown; FormData?: unknown }
if (typeof globals.Blob === 'undefined') globals.Blob = ShimBlob
if (typeof globals.FormData === 'undefined') globals.FormData = ShimFormData

const PRIVATE_KEY = `0x${'33'.repeat(32)}`
const WALLET = '0xaaaa000000000000000000000000000000000001'
const PEER = '0xbbbb000000000000000000000000000000000002'
const TIMEOUT_TEXT = 'Voice message could not be sent.'
const LIMIT_MS = 45_000

type Mode = 'hang' | 'ok-complete' | 'chunk-500' | 'body-hang'

// A request that never settles unless its signal aborts, so an unbounded wait shows up as a failed assertion.
function hang(init?: RequestInit): Promise<never> {
	return new Promise<never>((_, reject) => {
		init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))
	})
}

function bodyHang(init?: RequestInit): Promise<unknown> {
	return new Promise((_, reject) => {
		init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))
	})
}

function installFetch(mode: Mode): jest.Mock {
	const fetchMock = jest.fn((url: string, init?: RequestInit) => {
		if (url.includes('/storageFragmentChunkStatus')) {
			if (mode === 'hang') return hang(init)
			if (mode === 'body-hang') return Promise.resolve({ ok: true, status: 200, json: () => bodyHang(init) })
			if (mode === 'ok-complete') return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true, complete: true }) })
			return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true, complete: false, received: 0, totalSize: null }) })
		}
		if (url.includes('/storageFragmentChunk')) {
			if (mode === 'chunk-500') return Promise.resolve({ ok: false, status: 500, json: async () => ({ error: 'server' }) })
			return hang(init)
		}
		if (url.includes('/storageFragment')) return hang(init)
		return hang(init)
	})
	;(globalThis as unknown as { fetch: unknown }).fetch = fetchMock
	return fetchMock
}

// Real macrotask ticks: the encryption runs on a thread pool, so microtasks alone are not enough.
const realSetImmediate = globalThis.setImmediate
const realTick = (): Promise<void> => new Promise<void>(resolve => realSetImmediate(() => resolve()))

async function flush(turns = 50): Promise<void> {
	for (let i = 0; i < turns; i++) await realTick()
}

// Waits (bounded) until the mocked fetch has been called the given number of times.
async function untilCalls(fetchMock: jest.Mock, count: number, maxTicks = 20000): Promise<void> {
	for (let i = 0; i < maxTicks && fetchMock.mock.calls.length < count; i++) await realTick()
}

function track<T>(promise: Promise<T>): { state: () => 'pending' | 'resolved' | 'rejected'; error: () => string } {
	let state: 'pending' | 'resolved' | 'rejected' = 'pending'
	let error = ''
	promise.then(() => { state = 'resolved' }, (e: unknown) => { state = 'rejected'; error = e instanceof Error ? e.message : String(e) })
	return { state: () => state, error: () => error }
}

beforeEach(() => {
	jest.useFakeTimers()
	resetDraftHolderForTest()
	resetMediaClaimsForTest()
	resetPendingSendsForTest()
})
afterEach(() => {
	jest.useRealTimers()
})

const dataUrl = `data:application/octet-stream;base64,${Buffer.from('ciphertext-sample').toString('base64')}`

describe('voice upload timeouts', () => {
	it('fails the status request after 45 s and never starts a chunk or a direct upload', async () => {
		const fetchMock = installFetch('hang')
		const run = track(uploadEncryptedVoiceDataUrl(PRIVATE_KEY, dataUrl))
		await untilCalls(fetchMock, 1)
		expect(fetchMock).toHaveBeenCalledTimes(1)
		jest.advanceTimersByTime(LIMIT_MS)
		await flush()
		expect(run.state()).toBe('rejected')
		expect(run.error()).toBe(TIMEOUT_TEXT)
		expect(fetchMock).toHaveBeenCalledTimes(1)
	})

	it('fails a chunk request after 45 s and does not fall back to the whole-file direct upload', async () => {
		const fetchMock = jest.fn((url: string, init?: RequestInit) => {
			if (url.includes('/storageFragmentChunkStatus')) return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true, complete: false, received: 0, totalSize: null }) })
			return hang(init)
		})
		;(globalThis as unknown as { fetch: unknown }).fetch = fetchMock
		const run = track(uploadEncryptedVoiceDataUrl(PRIVATE_KEY, dataUrl))
		await untilCalls(fetchMock, 2)
		jest.advanceTimersByTime(LIMIT_MS)
		await flush()
		expect(run.state()).toBe('rejected')
		expect(run.error()).toBe(TIMEOUT_TEXT)
		expect(fetchMock.mock.calls.some(c => String(c[0]).endsWith('/storageFragment'))).toBe(false)
	})

	it('fails a direct upload that hangs after a 500 on the chunk, after 45 s', async () => {
		const fetchMock = installFetch('chunk-500')
		const run = track(uploadEncryptedVoiceDataUrl(PRIVATE_KEY, dataUrl))
		await untilCalls(fetchMock, 3)
		expect(fetchMock.mock.calls.some(c => String(c[0]).endsWith('/storageFragment'))).toBe(true)
		jest.advanceTimersByTime(LIMIT_MS)
		await flush()
		expect(run.state()).toBe('rejected')
		expect(run.error()).toBe(TIMEOUT_TEXT)
	})

	it('counts a body that never finishes reading as a timeout, not as a swallowed null', async () => {
		const fetchMock = installFetch('body-hang')
		const run = track(uploadEncryptedVoiceDataUrl(PRIVATE_KEY, dataUrl))
		await untilCalls(fetchMock, 1)
		jest.advanceTimersByTime(LIMIT_MS)
		await flush()
		expect(run.state()).toBe('rejected')
		expect(run.error()).toBe(TIMEOUT_TEXT)
	})

	it('leaves no timer behind after a request completes', async () => {
		installFetch('ok-complete')
		const run = track(uploadEncryptedVoiceDataUrl(PRIVATE_KEY, dataUrl))
		await flush()
		expect(run.state()).toBe('resolved')
		expect(jest.getTimerCount()).toBe(0)
	})

	it('keeps the held draft and reuses the same sendId and ciphertext on a second send', async () => {
		const fetchMock = installFetch('hang')
		const wallet = WALLET
		const peer = PEER
		holdRecording(wallet, peer, { recording: new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'audio/webm' }), durationMs: 900 })
		let ids = 0
		const uploads: string[] = []
		const steps: VoiceSendSteps<unknown, unknown> = {
			newSendId: () => `voice-${(ids += 1)}`,
			now: () => 5,
			seal: (recording, durationMs) => encryptVoiceBlob(recording, durationMs),
			upload: (sealed: { dataUrl: string }) => {
				uploads.push(sealed.dataUrl)
				return uploadEncryptedVoiceDataUrl(PRIVATE_KEY, sealed.dataUrl)
			},
			job: () => ({ jobId: 'x', sendId: 'x', createdAt: 5, wire: '{}', message: {} }),
			context: () => ({ peer }) as never,
		} as unknown as VoiceSendSteps<unknown, unknown>
		const first = track(sendHeldVoice(wallet, peer, steps))
		await untilCalls(fetchMock, 1)
		expect(heldVoice(wallet, peer)?.sending).toBe(true)
		jest.advanceTimersByTime(LIMIT_MS)
		await flush()
		expect(first.state()).toBe('resolved')
		expect(heldVoice(wallet, peer)).not.toBeNull()
		expect(heldVoice(wallet, peer)?.sending).toBe(false)

		const second = track(sendHeldVoice(wallet, peer, steps))
		await untilCalls(fetchMock, 2)
		jest.advanceTimersByTime(LIMIT_MS)
		await flush()
		expect(second.state()).toBe('resolved')
		expect(ids).toBe(1)
		expect(uploads.length).toBe(2)
		expect(uploads[1]).toBe(uploads[0])
		expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(2)
	})
})
