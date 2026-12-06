/**
 * @jest-environment node
 */
/**
 * H-3 (PM J68 ①): a pwaWalletSync is not in flight while a pgpRestore is pending. The gate module is checked on its own (order of the
 * calls), and the cipher sync sender is checked through the same shell transport the other sync tests mock: a sync requested during a
 * restore reaches the shell only after the restore has finished, with the same reqId, seq and reply mapping as before.
 */
const mockSent: Array<Record<string, unknown>> = []
let mockNextAnswer: unknown = undefined
jest.mock('./shellRecordTransport', () => ({
	sendShellWalletSyncCommand: async (cmd: Record<string, unknown>) => {
		mockSent.push(cmd)
		return mockNextAnswer ?? { kind: 'payload', payload: { type: 'ack', ok: true, result: {} } }
	},
}))
import { throughPwaSyncGate, withPgpRestoreGate } from './pwaSyncRestoreGate'
import { sendPwaWalletSyncCipher } from './pwaWalletSyncTransport'
import { pwaWalletSyncReqIdFor } from './reqIdSpaces'

// This test is about the restore gate only. The send side opens the cipher before it sends (SPEC v4 §3), so openMnemonicV3 is stubbed here to open to a
// qualifying phrase (the public BIP-39 test phrase). The cipher itself is covered by pwaWalletSyncCipher.test.ts.
jest.mock('./passcode/mnemonicCipherV3', () => ({
	...jest.requireActual('./passcode/mnemonicCipherV3'),
	openMnemonicV3: async () => ({ code: 'ok', phrase: 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about' }),
}))
const ENV = { v: 3, mode: 'passcode', eoa: '0xd49251e1e9f4d4d5bac808861fa4ce23053c986f', kdf: 'argon2id/m=32768/t=3/p=1/dkLen=32', salt: 'AAECAwQFBgcICQoLDA0ODw==', iv: 'AAECAwQFBgcICQoL', alg: 'AES-256-GCM', ct: 'diJrzOt3Kj4OV+2RgkYviy/MVT7Zv9/sEdeDl58hRg1GChr8OLJv/xs5AEXM9cvzWIZVCHKjDsW1UB8AqBKhqhVUpOImaTLkmq816W0abAHJvt5SzkAnyYQEys0=' }
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

beforeEach(() => {
	mockSent.length = 0
	mockNextAnswer = { kind: 'payload', payload: { type: 'ack', ok: true, result: { code: 'ok', stored: true, readback: 'match', decrypted: false } } }
})

describe('the gate: a sync waits while a restore is pending', () => {
	it('with no restore pending, a sync is sent at once', async () => {
		const log: string[] = []
		await throughPwaSyncGate(async () => {
			log.push('sync')
			return 'x'
		})
		expect(log).toEqual(['sync'])
	})

	it('a sync requested during a restore is not sent until the restore has finished', async () => {
		const log: string[] = []
		let finishRestore: () => void = () => undefined
		const restore = withPgpRestoreGate(() => new Promise<void>((resolve) => {
			log.push('restore-start')
			finishRestore = () => {
				log.push('restore-end')
				resolve()
			}
		}))
		await tick()
		const sync = throughPwaSyncGate(async () => {
			log.push('sync-sent')
		})
		await tick()
		expect(log).toEqual(['restore-start'])
		finishRestore()
		await Promise.all([restore, sync])
		expect(log).toEqual(['restore-start', 'restore-end', 'sync-sent'])
	})

	it('the restore waits for the syncs already sent to settle before it runs', async () => {
		const log: string[] = []
		let finishSync: () => void = () => undefined
		const sync = throughPwaSyncGate(() => new Promise<void>((resolve) => {
			log.push('sync-sent')
			finishSync = () => {
				log.push('sync-settled')
				resolve()
			}
		}))
		await tick()
		const restore = withPgpRestoreGate(async () => {
			log.push('restore-run')
		})
		await tick()
		expect(log).toEqual(['sync-sent'])
		finishSync()
		await Promise.all([sync, restore])
		expect(log).toEqual(['sync-sent', 'sync-settled', 'restore-run'])
	})

	it('a failing restore still opens the gate', async () => {
		await expect(withPgpRestoreGate(async () => {
			throw new Error('restore failed')
		})).rejects.toThrow('restore failed')
		await expect(throughPwaSyncGate(async () => 'after')).resolves.toBe('after')
	})

	it('overlapping restores keep the gate closed until the last one has finished', async () => {
		const log: string[] = []
		let finishA: () => void = () => undefined
		let finishB: () => void = () => undefined
		const a = withPgpRestoreGate(() => new Promise<void>((resolve) => {
			log.push('A')
			finishA = resolve
		}))
		const b = withPgpRestoreGate(() => new Promise<void>((resolve) => {
			log.push('B')
			finishB = resolve
		}))
		const sync = throughPwaSyncGate(async () => {
			log.push('sync')
		})
		await tick()
		finishA()
		await a
		await tick()
		expect(log).toEqual(['A', 'B'])
		finishB()
		await Promise.all([b, sync])
		expect(log).toEqual(['A', 'B', 'sync'])
	})
})

describe('U-8: failed and overlapping restores', () => {
	it('a restore that fails while another is pending does not open the gate; the sync is sent only after the last one ends', async () => {
		const log: string[] = []
		let finishB: () => void = () => undefined
		const a = withPgpRestoreGate(async () => {
			log.push('A-fail')
			throw new Error('A failed')
		})
		const b = withPgpRestoreGate(() => new Promise<void>((resolve) => {
			log.push('B')
			finishB = resolve
		}))
		const sync = throughPwaSyncGate(async () => {
			log.push('sync')
		})
		await expect(a).rejects.toThrow('A failed')
		await tick()
		expect(log).toEqual(['A-fail', 'B'])
		finishB()
		await Promise.all([b, sync])
		expect(log).toEqual(['A-fail', 'B', 'sync'])
	})
})

describe('the cipher sync sender: a request made during a restore reaches the shell only after it', () => {
	it('is held until the restore ends; the request keeps its reqId (no seq, SPEC v4 §1.1) and its reply is mapped as before', async () => {
		let finishRestore: () => void = () => undefined
		const restore = withPgpRestoreGate(() => new Promise<void>((resolve) => {
			finishRestore = resolve
		}))
		await tick()
		const reply = sendPwaWalletSyncCipher('pwaWalletSync', 21, ENV, '482913')
		await tick()
		expect(mockSent).toHaveLength(0)
		finishRestore()
		await restore
		await expect(reply).resolves.toEqual({ code: 'ok' })
		expect(mockSent).toHaveLength(1)
		expect(mockSent[0]).toMatchObject({ type: 'pwaWalletSync', reqId: pwaWalletSyncReqIdFor(21) })
		expect('seq' in mockSent[0]).toBe(false)
	})
})
