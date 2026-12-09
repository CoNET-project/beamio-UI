/**
 * @jest-environment node
 *
 * (node environment: ethers checks Buffer across realms, which jsdom breaks; the same reason as consumerWalletGate.validMnemonic.test.ts.)
 *
 * Unit verification of the cold-start mnemonic sync.
 *
 * The product code is called directly: the runtime gate (trustedRuntime), the pwaWalletSync transports, the sync wrapper
 * (createShellMnemonicSync) and the cold-start home handoff (runColdStartHomeHandoffOnce). The only replacement is at the
 * window boundary: a stub of the shell record bridge that records what the page posts and answers each request with an ack.
 * No decision logic is re-implemented in this file.
 */
import { createHash, webcrypto } from 'crypto'
import { argon2id } from '@noble/hashes/argon2'
import { ethers } from 'ethers'
import {
	HELLO_TIMEOUT_MS,
	SHELL_BRIDGE_NAMES,
	SHELL_ORIGINS,
	applyHello,
	initTrustedRuntime,
	isBrowserKeyPath,
	isShellRuntimeNow,
	resetTrustedRuntimeForTests,
	retryShellHandshake,
	runtimeState,
	startHelloProbe,
	type HelloState,
} from './trustedRuntime'
import { sendPwaWalletSync, sendPwaWalletSyncCipher } from './pwaWalletSyncTransport'
import { createShellMnemonicSync, type ShellMnemonicSyncDeps } from './shellMnemonicSync'
import { setPageOriginForTest } from './shellRecordTransport'
import { mnemonicEoa } from './shellLegacyIdbInit'
import { openMnemonicV3, sealMnemonicV3, setMnemonicKdfForTest } from './passcode/mnemonicCipherV3'
import {
	getHomeHandoffView,
	resetHomeBridgeHandoffForTests,
	runColdStartHomeHandoffOnce,
	setPendingHomeMnemonicHandoff,
} from './homeBridgeHandoff'
import { pwaWalletSyncReqIdFor } from './reqIdSpaces'

// The Argon2 worker bridge uses import.meta, which Jest cannot parse. The KDF is injected instead (same seam as the other suites).
jest.mock('@/services/argon2WorkerBridge', () => ({}))
jest.setTimeout(120_000)

if (!(globalThis as { crypto?: { subtle?: unknown } }).crypto?.subtle) {
	try {
		Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true })
	} catch {
		// the environment already provides a crypto object; nothing to add
	}
}

// The node environment has no window. The product code reads window only inside its functions, so the window boundary is
// the global object itself: the bridge object is put on it per test (installShellRecordStub), and top and self are the same object.
{
	const g = globalThis as unknown as Record<string, unknown>
	g.window = globalThis
	g.self = globalThis
	g.top = globalThis
}

const ANDROID_ORIGIN = 'https://appassets.androidplatform.net'
const NON_SHELL_ORIGIN = 'https://page.example.invalid'
const NONCE = 'nonce-option-b-1'
const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
const PASSCODE = '123456'
const WRONG_PASSCODE = '654321'
// mnemonicEoa returns the lowercase address, so the expected value is compared in that same form.
const EOA = ethers.Wallet.fromPhrase(PHRASE).address.toLowerCase()

type Sent = Record<string, unknown>
type HostStub = {
	allowedOrigins: string[]
	onmessage?: (event: { data: string }) => void
	postMessage: (message: string) => void
}

let sent: Sent[] = []

const sha256Hex = (text: string): string => createHash('sha256').update(text).digest('hex')
const keysOf = (payload: Sent): string[] => Object.keys(payload).sort()
const answered = (nonce?: string, shellProtocol?: unknown): HelloState => ({ kind: 'answered', nonce, shellProtocol })

/** The bridge stub at the window boundary: it records each posted request and answers it with an ok ack for the same reqId. */
function installShellRecordStub(): void {
	const host: HostStub = {
		allowedOrigins: [ANDROID_ORIGIN],
		postMessage: (message: string) => {
			const cmd = JSON.parse(message) as Sent
			sent.push(cmd)
			const ack = { type: 'ack', reqId: cmd.reqId, ok: true, result: { sync: 'updated' } }
			void Promise.resolve().then(() => host.onmessage?.({ data: JSON.stringify(ack) }))
		},
	}
	const w = window as unknown as Record<string, unknown>
	w.BeamioShellRecord = host
	// a shell marker object: the cold-start handoff runs only inside a native web view
	w.BeamioChat = {}
}

function removeShellRecordStub(): void {
	const w = window as unknown as Record<string, unknown>
	delete w.BeamioShellRecord
	delete w.BeamioChat
}

/** The sync wrapper with the real transports injected as its senders; no retry delay, no wait. */
function syncWrapper() {
	let seq = 0
	const deps: ShellMnemonicSyncDeps = {
		send: (command, txId, mnemonic) => sendPwaWalletSync(command, txId, mnemonic),
		sendCipher: (txId, cipher, passcode) => sendPwaWalletSyncCipher('pwaWalletSync', txId, cipher, passcode),
		retryDelaysMs: [],
		wait: async () => undefined,
		log: () => undefined,
		bridgeAvailable: () => true,
		nextSeq: () => ++seq,
	}
	return createShellMnemonicSync(deps)
}

/** A cipher made by the real V3 sealer, then checked by the real V3 opener. */
async function sealedCipher(): Promise<Record<string, unknown>> {
	const cipher = await sealMnemonicV3(PHRASE, EOA, PASSCODE)
	if ('code' in cipher) throw new Error('seal failed')
	return cipher as unknown as Record<string, unknown>
}

function shellWindow(nonce?: string): Record<string, unknown> {
	const win: Record<string, unknown> = { location: { origin: SHELL_ORIGINS[1] } }
	if (nonce !== undefined) {
		Object.defineProperty(win, '__beamioShellNonce', { value: nonce, writable: false, configurable: false, enumerable: true })
	}
	return win
}

beforeEach(() => {
	resetTrustedRuntimeForTests()
	resetHomeBridgeHandoffForTests()
	setMnemonicKdfForTest(async (pw, salt, o) => Uint8Array.from(argon2id(pw, salt, { m: o.m, t: o.t, p: o.p, dkLen: o.dkLen })))
	setPageOriginForTest(ANDROID_ORIGIN)
	sent = []
	installShellRecordStub()
})

afterEach(() => {
	removeShellRecordStub()
	setPageOriginForTest(null)
	setMnemonicKdfForTest(null)
})

describe('trustedRuntime gate: the real module decides from explicit window inputs', () => {
	it('a page with no shell signal is the browser and may take the browser key path', () => {
		const win: Record<string, unknown> = {}
		expect(initTrustedRuntime(win)).toBe('browser')
		expect(isBrowserKeyPath(win)).toBe(true)
		expect(isShellRuntimeNow(win)).toBe(false)
	})

	it('a shell bridge seen on a non-shell origin fails closed and never takes the browser key path', () => {
		const win: Record<string, unknown> = { location: { origin: 'http://127.0.0.1:5419' } }
		expect(SHELL_BRIDGE_NAMES).toContain('BeamioShellRecord')
		win.BeamioShellRecord = {}
		expect(initTrustedRuntime(win)).toBe('shell-unavailable')
		expect(isBrowserKeyPath(win)).toBe(false)
		expect(isShellRuntimeNow(win)).toBe(true)
	})

	it('a shell origin with the nonce and a matching hello is shell-ready', async () => {
		const win = shellWindow(NONCE)
		expect(initTrustedRuntime(win)).toBe('shell-pending')
		const mode = await startHelloProbe(async () => answered(NONCE, 1), HELLO_TIMEOUT_MS)
		expect(mode).toBe('shell-ready')
		expect(runtimeState()).toBe('shell-ready')
		expect(isBrowserKeyPath(win)).toBe(false)
		expect(isShellRuntimeNow(win)).toBe(true)
	})

	it('a hello whose nonce differs from the page nonce is shell-unavailable; the retry asks again', () => {
		initTrustedRuntime(shellWindow(NONCE))
		expect(applyHello(answered('another-nonce', 1))).toBe('shell-unavailable')
		expect(retryShellHandshake()).toBe('shell-pending')
		expect(runtimeState()).toBe('shell-pending')
	})

	it('a hello without shellProtocol is shell-unavailable', () => {
		initTrustedRuntime(shellWindow(NONCE))
		expect(applyHello(answered(NONCE, undefined))).toBe('shell-unavailable')
	})

	it('a refused hello is shell-unavailable', async () => {
		initTrustedRuntime(shellWindow(NONCE))
		const mode = await startHelloProbe(() => Promise.reject(new Error('refused')))
		expect(mode).toBe('shell-unavailable')
	})

	it('a hello that never answers with the nonce present stays shell-pending after the timeout', async () => {
		initTrustedRuntime(shellWindow(NONCE))
		const mode = await startHelloProbe(() => new Promise<HelloState>(() => undefined), 5)
		expect(mode).toBe('shell-pending')
		expect(HELLO_TIMEOUT_MS).toBe(10_000)
	})
})

describe('pwaWalletSync through the real transports and sync wrapper (only the window bridge is a stub)', () => {
	// M1
	it('M1: plaintext and cipher are posted through the shell record bridge with the reqId of their own request', async () => {
		const wrapper = syncWrapper()
		const plain = await wrapper.sync(PHRASE)
		expect(plain.kind).toBe('synced')
		expect(sent).toHaveLength(1)
		expect(sent[0].reqId).toBe(pwaWalletSyncReqIdFor(1))

		const cipherOutcome = await wrapper.syncCipher(await sealedCipher(), PASSCODE)
		expect(cipherOutcome.kind).toBe('synced')
		expect(sent).toHaveLength(2)
		expect(sent[1].reqId).toBe(pwaWalletSyncReqIdFor(2))
	})

	// M2
	it('M2: the plaintext payload has exactly the keys phrase, reqId and type, and no trustedOrigin', async () => {
		await syncWrapper().sync(PHRASE)
		expect(sent).toHaveLength(1)
		expect(keysOf(sent[0])).toEqual(['phrase', 'reqId', 'type'])
		expect(keysOf(sent[0])).not.toContain('trustedOrigin')
	})

	// M2c
	it('M2c: the cipher payload has exactly the keys cipher, passcode, reqId and type, and no trustedOrigin', async () => {
		await syncWrapper().syncCipher(await sealedCipher(), PASSCODE)
		expect(sent).toHaveLength(1)
		expect(keysOf(sent[0])).toEqual(['cipher', 'passcode', 'reqId', 'type'])
		expect(keysOf(sent[0])).not.toContain('trustedOrigin')
	})

	// M3
	it('M3: no payload on either path carries eoa or seq at its top level', async () => {
		const wrapper = syncWrapper()
		await wrapper.sync(PHRASE)
		await wrapper.syncCipher(await sealedCipher(), PASSCODE)
		expect(sent).toHaveLength(2)
		for (const payload of sent) {
			expect(Object.keys(payload)).not.toContain('eoa')
			expect(Object.keys(payload)).not.toContain('seq')
		}
	})

	// M4
	it('M4: the plaintext is a qualifying mnemonic that derives the public test address', async () => {
		await syncWrapper().sync(PHRASE)
		expect(sent[0].phrase).toBe(PHRASE)
		expect(mnemonicEoa(String(sent[0].phrase))).toBe(EOA)
		expect(mnemonicEoa(PHRASE)).toBe(ethers.Wallet.fromPhrase(PHRASE).address.toLowerCase())
	})

	// M4c
	it('M4c: the cipher is sealed and then opened by the real V3 functions, and carries the envelope fields', async () => {
		const cipher = await sealMnemonicV3(PHRASE, EOA, PASSCODE)
		expect('code' in cipher).toBe(false)
		const envelope = cipher as unknown as Record<string, unknown>
		for (const field of ['v', 'salt', 'iv', 'ct', 'mode', 'alg', 'kdf']) {
			expect(envelope).toHaveProperty(field)
		}
		const opened = await openMnemonicV3(cipher, PASSCODE)
		expect(opened).toMatchObject({ code: 'ok', phrase: PHRASE })
	})

	// M5
	it('M5: the SHA-256 of the sent phrase equals the SHA-256 of the source phrase (boolean check, no value is printed)', async () => {
		await syncWrapper().sync(PHRASE)
		const shellPhrase = typeof sent[0].phrase === 'string' ? sent[0].phrase.trim() : ''
		const hashEqual = sha256Hex(shellPhrase) === sha256Hex(PHRASE)
		expect(hashEqual).toBe(true)
	})

	// M6
	it('M6: a wrong passcode, a missing passcode and a non-shell origin each send nothing on the cipher path', async () => {
		const cipher = await sealedCipher()
		const wrong = await sendPwaWalletSyncCipher('pwaWalletSync', 7, cipher, WRONG_PASSCODE)
		expect(wrong.code).toBe('unlock_failed')
		const missing = await sendPwaWalletSyncCipher('pwaWalletSync', 8, cipher)
		expect(missing.code).toBe('bad_request')
		expect(sent).toHaveLength(0)

		setPageOriginForTest(NON_SHELL_ORIGIN)
		const refused = await sendPwaWalletSyncCipher('pwaWalletSync', 9, cipher, PASSCODE)
		expect(refused.code).toBe('untrusted_source')
		expect(sent).toHaveLength(0)
	})

	it('M6: a non-shell origin sends nothing on the plaintext path either', async () => {
		setPageOriginForTest(NON_SHELL_ORIGIN)
		const refused = await sendPwaWalletSync('pwaWalletSync', 10, PHRASE)
		expect(refused.code).toBe('untrusted_source')
		expect(sent).toHaveLength(0)
	})

	it('M6 (cold-start handoff): with a passcode the handoff sends only the cipher, never a phrase key, and the view moves to awaiting_init', async () => {
		setPendingHomeMnemonicHandoff({ eoa: EOA, phrase: PHRASE, tag: 'option-b', passcode: PASSCODE, origin: 'create' })
		const result = await runColdStartHomeHandoffOnce()
		expect(result).toBe('ok')
		expect(sent).toHaveLength(1)
		expect(keysOf(sent[0])).toEqual(['cipher', 'passcode', 'reqId', 'type'])
		expect(sent.some((payload) => Object.keys(payload).includes('phrase'))).toBe(false)
		expect(getHomeHandoffView().kind).toBe('awaiting_init')
	})
})
