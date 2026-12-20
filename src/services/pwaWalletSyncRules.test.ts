/**
 * @jest-environment node
 *
 * PWA 0.53.83 send rules of pwaWalletSync (SPEC v4 §1.1, §1.2, §3 send side, §4 PWA). Node environment: the mnemonic derivation and the
 * WebCrypto cipher check run here (they do not run in the jsdom page).
 * - W7  the plaintext request carries type, reqId and phrase only (no eoa, no seq); the cipher request is decrypted and checked before it is sent;
 * - W8  one retry rule: only no_answer and write_failed are retried;
 * - W3  the answer is read from ok and error only (SPEC v5 §1.2; result.code is not read);
 * - W11 an account that has a passcode never sends its plaintext.
 */
// S2: each test starts a new page session (no seq sent yet), so the fixed seqs of these cases are admitted.
beforeEach(() => resetPwaSyncChannelForTests())

const sent: Array<Record<string, unknown>> = []
jest.mock('./shellRecordTransport', () => ({
	sendShellWalletSyncCommand: async (cmd: Record<string, unknown>) => {
		sent.push(cmd)
		return (globalThis as { __nextAnswer?: unknown }).__nextAnswer ?? { kind: 'payload', payload: { type: 'ack', ok: true, result: { sync: 'updated' } } }
	},
}))
import { webcrypto } from 'crypto'
import { sha256 } from '@noble/hashes/sha256'
import { decideFirstHomeSync } from './coldStartSync'
import { setMnemonicKdfForTest, sealMnemonicV3 } from './passcode/mnemonicCipherV3'
import { isRetryableSyncCode, mapCipherSyncReply, mapSyncReply, sendPwaWalletSync, sendPwaWalletSyncCipher } from './pwaWalletSyncTransport'
import { resetPwaSyncChannelForTests } from './pwaSyncChannel'

// the Jest node page does not expose WebCrypto as a global; the sealing and the checks use node's webcrypto (the same API)
if (!(globalThis as { crypto?: { subtle?: unknown } }).crypto?.subtle) Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true })

// the words and the address the existing pwaWalletSync tests use (they derive in this Jest page)
const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
const EOA = '0x9858effd232b4033e47d90003d41ec34ecaeda94'
/** the same words with the last word changed to one that breaks the checksum */
const BAD_PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon'
const PASS = '482913'
const WRONG = '111111'

const okAnswer = { kind: 'payload', payload: { type: 'ack', ok: true, result: { sync: 'updated' } } }
const setAnswer = (a: unknown) => {
	;(globalThis as { __nextAnswer?: unknown }).__nextAnswer = a
}

beforeAll(() => {
	// a fast deterministic KDF for the test only; seal and open use the same injected KDF, so the checks are unchanged
	setMnemonicKdfForTest(async (pw: Uint8Array, salt: Uint8Array) => sha256(Uint8Array.from([...pw, ...salt])))
})
afterAll(() => {
	setMnemonicKdfForTest(null)
})
beforeEach(() => {
	sent.length = 0
	setAnswer(undefined)
})

// J429 (c3, shared vector REQ-CIPHER-AND-PHRASE-16): both ends refuse one request that carries cipher and phrase together.
// The sender never builds it: each send carries exactly one secret form, and a refused input sends nothing.
describe('J429 request shape: the sender never builds a request that carries both cipher and phrase', () => {
	it('a plaintext send and a cipher send each carry exactly one secret form', async () => {
		setAnswer(okAnswer)
		expect(await sendPwaWalletSync('pwaWalletSync', 21, PHRASE)).toEqual({ code: 'ok' })
		const env = await sealMnemonicV3(PHRASE, EOA, PASS)
		expect(await sendPwaWalletSyncCipher('pwaWalletSync', 22, env, PASS)).toEqual({ code: 'ok' })
		expect(sent).toHaveLength(2)
		expect(Object.keys(sent[0]).sort()).toEqual(['phrase', 'reqId', 'type'])
		expect(Object.keys(sent[1]).sort()).toEqual(['cipher', 'passcode', 'reqId', 'type'])
		for (const cmd of sent) expect('cipher' in cmd && 'phrase' in cmd).toBe(false)
	})
	it('a refused phrase or a wrong passcode sends nothing, on either path', async () => {
		setAnswer(okAnswer)
		expect(await sendPwaWalletSync('pwaWalletSync', 23, BAD_PHRASE)).toEqual({ code: 'bad_request' })
		const env = await sealMnemonicV3(PHRASE, EOA, PASS)
		expect(await sendPwaWalletSyncCipher('pwaWalletSync', 24, env, WRONG)).toEqual({ code: 'unlock_failed' })
		expect(sent).toHaveLength(0)
	})
})

describe('W7 plaintext request: type, reqId and phrase only', () => {
	it('the wire carries no eoa and no seq', async () => {
		setAnswer(okAnswer)
		expect(await sendPwaWalletSync('pwaWalletSync', 7, PHRASE)).toEqual({ code: 'ok' })
		expect(sent).toHaveLength(1)
		expect(Object.keys(sent[0]).sort()).toEqual(['phrase', 'reqId', 'type'])
	})
	it('a phrase that fails the checksum is bad_request and nothing is sent', async () => {
		expect(await sendPwaWalletSync('pwaWalletSync', 7, BAD_PHRASE)).toEqual({ code: 'bad_request' })
		expect(sent).toHaveLength(0)
	})
})

describe('W7 cipher request: decrypted and checked before anything is sent', () => {
	it('a wrong passcode is unlock_failed and nothing is sent', async () => {
		const env = await sealMnemonicV3(PHRASE, EOA, PASS)
		expect(await sendPwaWalletSyncCipher('pwaWalletSync', 8, env, WRONG)).toEqual({ code: 'unlock_failed' })
		expect(sent).toHaveLength(0)
	})
	it('a right passcode and a qualifying phrase: sent once as type, reqId, cipher and passcode; no seq, no phrase', async () => {
		const env = await sealMnemonicV3(PHRASE, EOA, PASS)
		setAnswer(okAnswer)
		expect(await sendPwaWalletSyncCipher('pwaWalletSync', 9, env, PASS)).toEqual({ code: 'ok' })
		expect(sent).toHaveLength(1)
		expect(Object.keys(sent[0]).sort()).toEqual(['cipher', 'passcode', 'reqId', 'type'])
		expect(sent[0].passcode).toBe(PASS)
	})
	it('a decrypted phrase that is not a qualifying mnemonic is verify_failed and nothing is sent', async () => {
		const env = await sealMnemonicV3(BAD_PHRASE, EOA, PASS)
		expect(await sendPwaWalletSyncCipher('pwaWalletSync', 10, env, PASS)).toEqual({ code: 'verify_failed' })
		expect(sent).toHaveLength(0)
	})
	it('no passcode: bad_request and nothing is sent (a cipher is never sent without its passcode)', async () => {
		const env = await sealMnemonicV3(PHRASE, EOA, PASS)
		expect(await sendPwaWalletSyncCipher('pwaWalletSync', 11, env)).toEqual({ code: 'bad_request' })
		expect(sent).toHaveLength(0)
	})
})

describe('W8 one retry rule', () => {
	it('only no_answer and write_failed are retried', () => {
		for (const code of ['no_answer', 'write_failed']) expect(isRetryableSyncCode(code)).toBe(true)
		for (const code of ['bad_request', 'key_over_bridge_refused', 'unlock_failed', 'verify_failed', 'untrusted_source', 'stale_seq', 'locked', 'ok'])
			expect(isRetryableSyncCode(code)).toBe(false)
	})
})

// SPEC v5 §1.2 (Peter 2026-12-06): the answer is read from ok and error only. The native answers unlock_failed and verify_failed as ok:false,error.
// The old SDK shape ok:true with result.code is retired (PWA 0.53.83 is not sent to the shell before both shells are updated, SPEC v5 §7).
describe('W3 the answer is read from ok and error only (SPEC v5 §1.2)', () => {
	it('a result.code on an ok answer is not read: every ok:true is a completion', () => {
		expect(mapSyncReply({ ok: true, result: { code: 'write_failed' } })).toEqual({ code: 'ok' })
		expect(mapCipherSyncReply({ ok: true, result: { code: 'write_failed' } }, false)).toEqual({ code: 'ok' })
	})
	it('the retired shape ok:true with result.code unlock_failed or verify_failed is not read as a refusal', () => {
		expect(mapCipherSyncReply({ ok: true, result: { code: 'unlock_failed' } }, true)).toEqual({ code: 'ok' })
		expect(mapCipherSyncReply({ ok: true, result: { code: 'verify_failed' } }, true)).toEqual({ code: 'ok' })
	})
	it('the refusals come as ok:false with error', () => {
		expect(mapCipherSyncReply({ ok: false, error: 'unlock_failed' }, true)).toEqual({ code: 'unlock_failed' })
		expect(mapCipherSyncReply({ ok: false, error: 'verify_failed' }, true)).toEqual({ code: 'verify_failed' })
	})
	it('an ok answer with result.code ok, or without a result.code, completes', () => {
		expect(mapSyncReply({ ok: true, result: { code: 'ok' } })).toEqual({ code: 'ok' })
		expect(mapSyncReply({ ok: true, result: {} })).toEqual({ code: 'ok' })
	})
})

describe('W11 an account with a passcode never sends its plaintext', () => {
	const base = { shell: true, pathA: 'idle' as const, alreadyConfirmed: false, heldPasscode: undefined }
	it('a plaintext page record of a passcode account is held, not sent', () => {
		const d = decideFirstHomeSync({ ...base, page: { kind: 'valid', phrase: PHRASE }, passcodeAccount: true })
		expect(d.kind).toBe('hold')
	})
	it('a plaintext page record of an account without a passcode is sent as plaintext', () => {
		const d = decideFirstHomeSync({ ...base, page: { kind: 'valid', phrase: PHRASE }, passcodeAccount: false })
		expect(d).toEqual({ kind: 'send_plain', phrase: PHRASE })
	})
})
