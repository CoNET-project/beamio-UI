/**
 * @jest-environment node
 *
 * D142 B2 (outline T2-3): the shell sync no longer refuses by the shape of an account. `sync` takes the phrase only and `syncCipher` takes the
 * envelope and the optional passcode only; a V4 envelope carries no account, so no account argument can refuse it.
 * SYNTHETIC phrase and passcode.
 */
import { createShellMnemonicSync } from './shellMnemonicSync'

const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
const CIPHER_V4 = { v: 4, mode: 'passcode', kdf: 'argon2id/m=32768/t=3/p=1/dkLen=32', alg: 'AES-256-GCM', salt: 'c2FsdEFhYWFhYWFhYWFh', iv: 'aXZBQWFhYWFhYWE=', ct: 'Y3RzeW50aGV0aWM=' }

describe('T2-3: the shell sync refuses nothing by the shape of an account', () => {
	it('sync sends a qualifying phrase; no account argument is needed', async () => {
		const sent: unknown[] = []
		const sync = createShellMnemonicSync({
			send: async (_command, _tx, mnemonic) => {
				sent.push(mnemonic)
				return 'ok'
			},
			retryDelaysMs: [],
			wait: async () => undefined,
			log: () => undefined,
			bridgeAvailable: () => true,
			nextSeq: () => 1,
		})
		const out = await sync.sync(PHRASE)
		expect(out.kind).toBe('synced')
		expect(sent).toEqual([PHRASE])
	})

	it('syncCipher sends a V4 envelope (no account field) with its passcode', async () => {
		const sent: unknown[] = []
		const sync = createShellMnemonicSync({
			send: async () => 'ok',
			sendCipher: async (_tx, cipher, passcode) => {
				sent.push([cipher, passcode])
				return { code: 'ok' }
			},
			retryDelaysMs: [],
			wait: async () => undefined,
			log: () => undefined,
			bridgeAvailable: () => true,
			nextSeq: () => 1,
		})
		const out = await sync.syncCipher(CIPHER_V4, '482913')
		expect(out.kind).toBe('synced')
		expect(sent).toEqual([[CIPHER_V4, '482913']])
	})
})
