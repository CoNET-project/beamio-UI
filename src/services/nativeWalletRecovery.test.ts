/** @jest-environment node */
import { probeNativeCapabilities } from './nativeChatRouteRegister'
import { sendNativeWalletRecovery, NATIVE_WALLET_RECOVERY_CAPABILITY, NATIVE_WALLET_RECOVERY_COMMAND } from './nativeWalletRecovery'

jest.mock('./nativeChatRouteRegister', () => ({ probeNativeCapabilities: jest.fn() }))

const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
const EOA = '0x9858effd232b4033e47d90003d41ec34ecaeda94'
const CIPHER = { v: 3, mode: 'passcode', alg: 'AES-256-GCM', kdf: 'argon2id/m=32768/t=3/p=1/dkLen=32', salt: 'AA==', iv: 'AA==', ct: 'AA==', eoa: EOA }
const mockProbe = probeNativeCapabilities as jest.MockedFunction<typeof probeNativeCapabilities>

type Host = { postMessage: (raw: string) => void; onmessage: ((event: { data: string }) => void) | null; allowedOrigins: string[] }
let sent: Record<string, unknown>[]
let host: Host

function installHost(reply: (request: Record<string, unknown>) => Record<string, unknown>): void {
	sent = []
	host = {
		allowedOrigins: [window.location.origin],
		onmessage: null,
		postMessage: (raw) => {
			const request = JSON.parse(raw) as Record<string, unknown>
			sent.push(request)
			const answer = reply(request)
			host.onmessage?.({ data: JSON.stringify(answer) })
		},
	}
	;(window as unknown as { BeamioShellRecord?: Host }).BeamioShellRecord = host
}

beforeEach(() => {
	const fakeWindow: Record<string, unknown> = {
		location: { origin: 'https://shell.example' },
		addEventListener: () => undefined,
		removeEventListener: () => undefined,
	}
	fakeWindow.top = fakeWindow
	fakeWindow.self = fakeWindow
	Object.defineProperty(globalThis, 'window', { configurable: true, value: fakeWindow })
	delete (window as unknown as { BeamioShellRecord?: Host }).BeamioShellRecord
	mockProbe.mockReset().mockResolvedValue({ answered: true, capabilities: [NATIVE_WALLET_RECOVERY_CAPABILITY] })
})

afterAll(() => delete (window as unknown as { BeamioShellRecord?: Host }).BeamioShellRecord)

describe('nativeWalletRecovery typed shell handoff', () => {
	it('sends a derived owner phrase only after capability and accepts the exact owner/seq/op ack', async () => {
		installHost((request) => ({
			type: 'ack', reqId: request.reqId, ok: true,
			result: { state: 'accepted', eoa: EOA, seq: 41, operationId: 'recovery-41' },
		}))
		expect(await sendNativeWalletRecovery({ seq: 41, eoa: EOA, phrase: PHRASE })).toBe('accepted')
		expect(mockProbe).toHaveBeenCalledTimes(1)
		expect(sent).toHaveLength(1)
		expect(sent[0]).toEqual({ type: NATIVE_WALLET_RECOVERY_COMMAND, reqId: 900000041, seq: 41, eoa: EOA, phrase: PHRASE })
		expect(sent[0]).not.toHaveProperty('hostSession')
		expect(sent[0]).not.toHaveProperty('operationId')
	})

	it('sends exactly cipher plus optional passcode, never plaintext phrase', async () => {
		installHost((request) => ({
			type: 'ack', reqId: request.reqId, ok: true,
			result: { state: 'accepted', eoa: EOA, seq: 42, operationId: 'recovery-42' },
		}))
		expect(await sendNativeWalletRecovery({ seq: 42, eoa: EOA, phrase: PHRASE, cipher: CIPHER, passcode: '123456' })).toBe('accepted')
		expect(sent[0]).toEqual({ type: NATIVE_WALLET_RECOVERY_COMMAND, reqId: 900000042, seq: 42, eoa: EOA, cipher: CIPHER, passcode: '123456' })
		expect(sent[0]).not.toHaveProperty('phrase')
	})

	it('rejects capability absence, malformed/mismatched ack and stale operation before any success', async () => {
		mockProbe.mockResolvedValueOnce({ answered: true, capabilities: [] })
		installHost(() => { throw new Error('must not send without capability') })
		expect(await sendNativeWalletRecovery({ seq: 43, eoa: EOA, phrase: PHRASE })).toBe('unavailable')
		expect(sent).toHaveLength(0)

		installHost((request) => ({ type: 'ack', reqId: request.reqId, ok: true, result: { state: 'accepted', eoa: '0x' + '11'.repeat(20), seq: 44, operationId: 'recovery-44' } }))
		expect(await sendNativeWalletRecovery({ seq: 44, eoa: EOA, phrase: PHRASE })).toBe('no_answer')

		installHost((request) => ({ type: 'ack', reqId: request.reqId, ok: true, result: { state: 'accepted', eoa: EOA, seq: 45, operationId: 'recovery-44' } }))
		expect(await sendNativeWalletRecovery({ seq: 45, eoa: EOA, phrase: PHRASE })).toBe('no_answer')

		installHost((request) => ({ type: 'ack', reqId: request.reqId, ok: true, result: { state: 'pending_passcode', eoa: EOA, seq: 47, operationId: 'recovery-47' } }))
		expect(await sendNativeWalletRecovery({ seq: 47, eoa: EOA, phrase: PHRASE })).toBe('no_answer')

		installHost((request) => ({ type: 'ack', reqId: Number(request.reqId) + 1, ok: true, result: { state: 'accepted', eoa: EOA, seq: 48, operationId: 'recovery-48' } }))
		expect(await sendNativeWalletRecovery({ seq: 48, eoa: EOA, phrase: PHRASE, timeoutMs: 1 })).toBe('no_answer')

		const current = jest.fn(() => false)
		installHost(() => { throw new Error('superseded operation must not send') })
		expect(await sendNativeWalletRecovery({ seq: 46, eoa: EOA, phrase: PHRASE, isCurrent: current })).toBe('superseded')
		expect(sent).toHaveLength(0)
	})
})
