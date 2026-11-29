/** @jest-environment node */
import { probeNativeCapabilities } from './nativeChatRouteRegister'
import { installBeamioChatReceiver } from '../utils/androidChatChannel'
import { sendNativeWalletRecovery, NATIVE_WALLET_RECOVERY_CAPABILITY, NATIVE_WALLET_RECOVERY_COMMAND } from './nativeWalletRecovery'

jest.mock('./nativeChatRouteRegister', () => ({ probeNativeCapabilities: jest.fn() }))

const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
const EOA = '0x9858effd232b4033e47d90003d41ec34ecaeda94'
const CIPHER = { v: 3, mode: 'passcode', alg: 'AES-256-GCM', kdf: 'argon2id/m=32768/t=3/p=1/dkLen=32', salt: 'AA==', iv: 'AA==', ct: 'AA==', eoa: EOA }
const mockProbe = probeNativeCapabilities as jest.MockedFunction<typeof probeNativeCapabilities>

class DetailEvent extends Event {
	readonly detail: unknown
	constructor(type: string, init?: { detail?: unknown }) { super(type); this.detail = init?.detail }
}
class FakeWindow extends EventTarget {
	location = { origin: 'https://shell.example' }
	top: unknown = this
	self: unknown = this
	BeamioShellRecord?: { postMessage: jest.Mock; onmessage?: unknown }
	CashTreesIOS?: { chatModuleCommand: jest.Mock }
	CashTreesAndroid?: { getNfcStatus: () => string; chatModuleCommand: jest.Mock }
	BeamioChat?: { postMessage: jest.Mock; onmessage?: ((event: { data: string }) => void) | null }
}

let w: FakeWindow
let recordPost: jest.Mock
let iosSent: Record<string, unknown>[]
let androidSent: Record<string, unknown>[]
let legacyAndroidPost: jest.Mock
let stopAndroidReceiver: (() => void) | null

function installRecord(): void {
	recordPost = jest.fn()
	w.BeamioShellRecord = { postMessage: recordPost, allowedOrigins: [w.location.origin] }
}

function iosAnswer(payload: Record<string, unknown>): void {
	w.dispatchEvent(new DetailEvent('cashtreesios', { detail: { action: 'chatModuleEvent', event: payload } }))
}

function installIos(): void {
	iosSent = []
	w.CashTreesIOS = {
		chatModuleCommand: jest.fn((wire: { action: string; command: Record<string, unknown> }) => {
			expect(wire.action).toBe('chatModuleCommand')
			iosSent.push(wire.command)
			iosAnswer({
				type: 'ack', reqId: wire.command.reqId, ok: true,
				result: { state: 'accepted', eoa: EOA, seq: wire.command.seq, operationId: `recovery-${wire.command.seq}` },
			})
		}),
	}
}

function installAndroid(): void {
	androidSent = []
	legacyAndroidPost = jest.fn()
	w.location.origin = 'https://appassets.androidplatform.net'
	w.CashTreesAndroid = { getNfcStatus: () => 'ok', chatModuleCommand: legacyAndroidPost }
	const host: NonNullable<FakeWindow['BeamioChat']> = { postMessage: jest.fn(), onmessage: null }
	host.postMessage.mockImplementation((raw: string) => {
			const command = JSON.parse(raw) as Record<string, unknown>
			androidSent.push(command)
			host.onmessage?.({ data: JSON.stringify({
				action: 'chatModuleEvent',
				event: { type: 'ack', reqId: command.reqId, ok: true,
					result: { state: 'accepted', eoa: EOA, seq: command.seq, operationId: `recovery-${command.seq}` } },
			}) })
		})
	w.BeamioChat = host
	stopAndroidReceiver = installBeamioChatReceiver()
}

beforeEach(() => {
	w = new FakeWindow()
	Object.defineProperty(globalThis, 'window', { configurable: true, value: w })
	Object.defineProperty(globalThis, 'CustomEvent', { configurable: true, value: DetailEvent })
	stopAndroidReceiver = null
	mockProbe.mockReset().mockResolvedValue({ answered: true, capabilities: [NATIVE_WALLET_RECOVERY_CAPABILITY] })
})

afterEach(() => {
	stopAndroidReceiver?.()
})

describe('nativeWalletRecovery typed chat handoff', () => {
	it('iOS sends the typed command even when BeamioShellRecord also exists', async () => {
		installRecord()
		installIos()
		expect(await sendNativeWalletRecovery({ seq: 41, eoa: EOA, phrase: PHRASE })).toBe('accepted')
		expect(mockProbe).toHaveBeenCalledTimes(1)
		expect(iosSent).toEqual([{ type: NATIVE_WALLET_RECOVERY_COMMAND, reqId: 900000041, seq: 41, eoa: EOA, phrase: PHRASE }])
		expect(w.CashTreesIOS?.chatModuleCommand).toHaveBeenCalledWith({ action: 'chatModuleCommand', command: iosSent[0] })
		expect(recordPost).not.toHaveBeenCalled()
		expect(iosSent[0]).not.toHaveProperty('hostSession')
		expect(iosSent[0]).not.toHaveProperty('operationId')
	})

	it('Android sends JSON only through trusted BeamioChat when the legacy interface and ShellRecord coexist', async () => {
		installRecord()
		installAndroid()
		expect(stopAndroidReceiver).not.toBeNull()
		const events: unknown[] = []
		w.addEventListener('cashtreesandroid', (event) => events.push((event as DetailEvent).detail))
		const result = await sendNativeWalletRecovery({ seq: 42, eoa: EOA, phrase: PHRASE, timeoutMs: 100 })
		expect(w.BeamioChat?.postMessage).toHaveBeenCalledTimes(1)
		expect(androidSent).toHaveLength(1)
		expect(events).toHaveLength(1)
		expect(events[0]).toEqual({ action: 'chatModuleEvent', event: expect.objectContaining({ type: 'ack', reqId: 900000042 }) })
		expect(result).toBe('accepted')
		expect(androidSent).toEqual([{ type: NATIVE_WALLET_RECOVERY_COMMAND, reqId: 900000042, seq: 42, eoa: EOA, phrase: PHRASE }])
		expect(w.BeamioChat?.postMessage).toHaveBeenCalledWith(JSON.stringify(androidSent[0]))
		expect(legacyAndroidPost).not.toHaveBeenCalled()
		expect(recordPost).not.toHaveBeenCalled()
	})

	it('sends exactly cipher plus optional passcode, never plaintext phrase', async () => {
		installIos()
		expect(await sendNativeWalletRecovery({ seq: 43, eoa: EOA, phrase: PHRASE, cipher: CIPHER, passcode: '123456' })).toBe('accepted')
		expect(iosSent[0]).toEqual({ type: NATIVE_WALLET_RECOVERY_COMMAND, reqId: 900000043, seq: 43, eoa: EOA, cipher: CIPHER, passcode: '123456' })
		expect(iosSent[0]).not.toHaveProperty('phrase')
	})

	it('fails closed before capability probing when Android has only the legacy interface', async () => {
		legacyAndroidPost = jest.fn()
		w.CashTreesAndroid = { getNfcStatus: () => 'ok', chatModuleCommand: legacyAndroidPost }
		expect(await sendNativeWalletRecovery({ seq: 44, eoa: EOA, phrase: PHRASE })).toBe('unavailable')
		expect(mockProbe).not.toHaveBeenCalled()
		expect(legacyAndroidPost).not.toHaveBeenCalled()
	})

	it('fails closed in an untrusted frame without sending through BeamioChat or the legacy interface', async () => {
		installAndroid()
		w.top = {}
		expect(await sendNativeWalletRecovery({ seq: 45, eoa: EOA, phrase: PHRASE })).toBe('unavailable')
		expect(mockProbe).not.toHaveBeenCalled()
		expect(w.BeamioChat?.postMessage).not.toHaveBeenCalled()
		expect(legacyAndroidPost).not.toHaveBeenCalled()
	})

	it('fails closed for an untrusted Android origin without capability probing or bridge sends', async () => {
		installAndroid()
		w.location.origin = 'https://untrusted.example'
		expect(await sendNativeWalletRecovery({ seq: 54, eoa: EOA, phrase: PHRASE })).toBe('unavailable')
		expect(mockProbe).not.toHaveBeenCalled()
		expect(w.BeamioChat?.postMessage).not.toHaveBeenCalled()
		expect(legacyAndroidPost).not.toHaveBeenCalled()
	})

	it('fails closed when BeamioChat exists but has no callable postMessage', async () => {
		w.location.origin = 'https://appassets.androidplatform.net'
		w.CashTreesAndroid = { getNfcStatus: () => 'ok', chatModuleCommand: jest.fn() }
		w.BeamioChat = {}
		expect(await sendNativeWalletRecovery({ seq: 50, eoa: EOA, phrase: PHRASE })).toBe('unavailable')
		expect(mockProbe).not.toHaveBeenCalled()
		expect(w.CashTreesAndroid.chatModuleCommand).not.toHaveBeenCalled()
	})

	it('honors the iOS allowed-origin list before probing capabilities', async () => {
		installRecord()
		installIos()
		w.BeamioShellRecord!.allowedOrigins = ['https://another.example']
		expect(await sendNativeWalletRecovery({ seq: 51, eoa: EOA, phrase: PHRASE })).toBe('unavailable')
		expect(mockProbe).not.toHaveBeenCalled()
		expect(iosSent).toHaveLength(0)
	})

	it('does not send if the callable bridge changes while capability probing is pending', async () => {
		installIos()
		const originalHost = w.CashTreesIOS!
		const replacement = { chatModuleCommand: jest.fn() }
		mockProbe.mockImplementationOnce(async () => {
			w.CashTreesIOS = replacement
			return { answered: true, capabilities: [NATIVE_WALLET_RECOVERY_CAPABILITY] }
		})
		expect(await sendNativeWalletRecovery({ seq: 52, eoa: EOA, phrase: PHRASE })).toBe('unavailable')
		expect(originalHost.chatModuleCommand).not.toHaveBeenCalled()
		expect(replacement.chatModuleCommand).not.toHaveBeenCalled()
	})

	it('does not send if the page origin changes while capability probing is pending', async () => {
		installRecord()
		installIos()
		mockProbe.mockImplementationOnce(async () => {
			w.location.origin = 'https://different.example'
			return { answered: true, capabilities: [NATIVE_WALLET_RECOVERY_CAPABILITY] }
		})
		expect(await sendNativeWalletRecovery({ seq: 53, eoa: EOA, phrase: PHRASE })).toBe('unavailable')
		expect(iosSent).toHaveLength(0)
		expect(recordPost).not.toHaveBeenCalled()
	})

	it('does not send without the advertised capability', async () => {
		installIos()
		mockProbe.mockResolvedValueOnce({ answered: true, capabilities: [] })
		expect(await sendNativeWalletRecovery({ seq: 46, eoa: EOA, phrase: PHRASE })).toBe('unavailable')
		expect(iosSent).toHaveLength(0)
	})

	it.each([
		['wrong owner', { eoa: '0x' + '11'.repeat(20) }],
		['wrong sequence', { seq: 48 }],
		['wrong operation', { operationId: 'recovery-47-old' }],
		['pending state', { state: 'pending_passcode' }],
		['non-string owner', { eoa: [EOA] }],
	])('rejects an ACK with %s', async (_label, mismatch) => {
		iosSent = []
		w.CashTreesIOS = {
			chatModuleCommand: jest.fn((wire: { command: Record<string, unknown> }) => {
				iosSent.push(wire.command)
				const seq = wire.command.seq as number
				iosAnswer({ type: 'ack', reqId: wire.command.reqId, ok: true, result: {
					state: 'accepted', eoa: EOA, seq, operationId: `recovery-${seq}`, ...mismatch,
				} })
			}),
		}
		expect(await sendNativeWalletRecovery({ seq: 47, eoa: EOA, phrase: PHRASE })).toBe('no_answer')
	})

	it('ignores a mismatched reqId until timeout', async () => {
		w.CashTreesIOS = {
			chatModuleCommand: jest.fn((wire: { command: Record<string, unknown> }) => {
				iosAnswer({ type: 'ack', reqId: Number(wire.command.reqId) + 1, ok: true,
					result: { state: 'accepted', eoa: EOA, seq: 48, operationId: 'recovery-48' } })
			}),
		}
		expect(await sendNativeWalletRecovery({ seq: 48, eoa: EOA, phrase: PHRASE, timeoutMs: 1 })).toBe('no_answer')
	})

	it('does not send when the operation was superseded after capability probing', async () => {
		installIos()
		const current = jest.fn(() => false)
		expect(await sendNativeWalletRecovery({ seq: 49, eoa: EOA, phrase: PHRASE, isCurrent: current })).toBe('superseded')
		expect(iosSent).toHaveLength(0)
	})
})
