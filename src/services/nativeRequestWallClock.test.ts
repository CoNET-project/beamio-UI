/**
 * @jest-environment node
 *
 * The limit of a bridge request. Only the two send requests of the native send path (sendPrepare, sendArmored) end by the wall clock
 * when the page timers did not run. Any other request with a limit keeps the timer it had. Node environment; the shell is a fake
 * that takes every command and never answers. SYNTHETIC values.
 */
import { createNativeConetChatClient } from './nativeConetChatTransport'
import { wakeWallClockLimits } from './wallClockLimit'

type Win = EventTarget & { CashTreesIOS?: unknown }
const w = new EventTarget() as Win
;(globalThis as unknown as { window: Win }).window = w

const EOA = '0x39581c72b8c7d0de85ff22cf3ae178ae813957aa'
const TO = {} as never
const NOW = 1_800_000_000_000

/** The client members this test reads or calls: the request table and the request methods. */
type Probe = {
	pending: Map<number, unknown>
	request: <T>(cmd: Record<string, unknown>, timeoutMs: number | null) => Promise<T>
	sendPrepare: (to: never, payload: string, sendId: string) => Promise<unknown>
	sendArmored: (to: never, payload: string, input: { sendId: string; armor: string; armorDigest: string }) => Promise<unknown>
}

function installSilentShell(): void {
	w.CashTreesIOS = {
		chatModuleCommand: () => undefined,
	}
}

function config() {
	return {
		identity: { eoaAddress: EOA, pgpPublicKeyArmored: '', ownRouteArmoredPublicKey: '' },
		conetRpcUrl: 'https://rpc.invalid',
		addressPgpContractAddress: '0x0000000000000000000000000000000000000001',
		getNodes: async () => [],
		ipfsBaseUrl: 'https://ipfs.invalid',
		apiBaseUrl: 'https://api.invalid',
		chatIndexRegistryAddress: '0x1511Caa71081C84d8a591490D1b83879088EED72',
	} as unknown as Parameters<typeof createNativeConetChatClient>[0]
}

async function flush(): Promise<void> {
	for (let i = 0; i < 25; i += 1) await Promise.resolve()
}

const newClient = (): Probe => createNativeConetChatClient(config()) as unknown as Probe

beforeEach(() => {
	installSilentShell()
	jest.useFakeTimers()
	jest.setSystemTime(NOW)
})
afterEach(() => {
	jest.useRealTimers()
	delete w.CashTreesIOS
})

describe('a request outside the send path keeps its timer', () => {
	it('past its limit on the wall clock with the timer not yet run, a wake does not end the wait; the timer ends it', async () => {
		const client = newClient()
		let outcome = 'pending'
		const p = client.request<unknown>({ type: 'voiceUnlisten', reqId: 0, sessionId: 'synthetic-session' }, 30_000)
		p.catch(() => {
			outcome = 'rejected'
		})
		jest.setSystemTime(NOW + 31_000)
		wakeWallClockLimits()
		await flush()
		const afterWake = outcome
		expect(afterWake).toBe('pending')
		expect(client.pending.size).toBe(1)
		jest.advanceTimersByTime(30_000)
		await expect(p).rejects.toThrow('native chat request timeout (voiceUnlisten)')
		expect(client.pending.size).toBe(0)
	})
})

describe('the send requests end by the wall clock when the page timers did not run', () => {
	it('sendPrepare: a wake after its limit ends the request and leaves the table', async () => {
		const client = newClient()
		const p = client.sendPrepare(TO, 'synthetic payload', 'synthetic-send-prepare')
		await flush()
		expect(client.pending.size).toBe(1)
		jest.setSystemTime(NOW + 61_000)
		wakeWallClockLimits()
		await expect(p).rejects.toThrow('timeout')
		expect(client.pending.size).toBe(0)
	})

	it('sendArmored: a wake after its limit ends the request and leaves the table', async () => {
		const client = newClient()
		const p = client.sendArmored(TO, 'synthetic payload', {
			sendId: 'synthetic-send-armored',
			armor: '-----BEGIN PGP MESSAGE-----\nSYNTHETIC\n-----END PGP MESSAGE-----',
			armorDigest: 'a'.repeat(64),
		})
		await flush()
		expect(client.pending.size).toBe(1)
		jest.setSystemTime(NOW + 61_000)
		wakeWallClockLimits()
		await expect(p).rejects.toThrow('timeout')
		expect(client.pending.size).toBe(0)
	})
})
