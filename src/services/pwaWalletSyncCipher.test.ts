/**
 * @jest-environment node
 *
 * Spec §30 (confirmed 2026-11-22), as narrowed by SPEC v4 (PWA 0.53.83): the pwaWalletSync cipher request and its reply.
 * The request is {type, reqId, cipher, passcode}; it is sent only after the cipher opens with the passcode and the phrase is qualifying.
 * Nothing is sent without a passcode. Node environment: the cipher is sealed and opened here.
 */
// S2: each test starts a new page session (no seq sent yet), so the fixed seqs of these cases are admitted.
const sent: Array<Record<string, unknown>> = []
jest.mock('./shellRecordTransport', () => ({
	sendShellWalletSyncCommand: async (cmd: Record<string, unknown>) => {
		sent.push(cmd)
		return (globalThis as { __nextAnswer?: unknown }).__nextAnswer ?? { kind: 'payload', payload: { type: 'ack', ok: true, result: {} } }
	},
}))
import { webcrypto } from 'crypto'
import { sha256 } from '@noble/hashes/sha256'
import { setMnemonicKdfForTest, sealMnemonicV3 } from './passcode/mnemonicCipherV3'

// the Jest node page does not expose WebCrypto as a global; the sealing and the checks use node's webcrypto (the same API)
if (!(globalThis as { crypto?: { subtle?: unknown } }).crypto?.subtle) Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true })

const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
const EOA = '0x9858effd232b4033e47d90003d41ec34ecaeda94'
const PASS = '482913'
// S2 (c4): the transport and the channel are loaded fresh before each case (jest.resetModules), so each case starts a new page session.
const testKdf = async (pw: Uint8Array, salt: Uint8Array) => sha256(Uint8Array.from([...pw, ...salt]))
let T: typeof import('./pwaWalletSyncTransport')
let SEALED: Record<string, unknown> = {}

const ack = (result: unknown) => ({ kind: 'payload', payload: { type: 'ack', ok: true, result } })
const setAnswer = (a: unknown) => {
	;(globalThis as { __nextAnswer?: unknown }).__nextAnswer = a
}

beforeEach(() => {
	jest.resetModules()
	// the KDF is set on the freshly loaded passcode module too (opening uses it)
	require('./passcode/mnemonicCipherV3').setMnemonicKdfForTest(testKdf)
	T = require('./pwaWalletSyncTransport')
})

beforeAll(async () => {
	// a fast deterministic KDF for the test only; seal and open use the same injected KDF
	setMnemonicKdfForTest(testKdf)
	SEALED = (await sealMnemonicV3(PHRASE, EOA, PASS)) as unknown as Record<string, unknown>
})
afterAll(() => {
	setMnemonicKdfForTest(null)
})
beforeEach(() => {
	sent.length = 0
	setAnswer(undefined)
})

describe('the request shape (SPEC v4 §1.1): {type, reqId, cipher, passcode}; the cipher exactly as stored; nothing sent without a passcode', () => {
	it('trustedOrigin is not set by the page: the shell adds it on its side (Android NativeSyncAck.trusted reads body.trustedOrigin set by the shell)', async () => {
		setAnswer(ack({ sync: 'updated' }))
		await T.sendPwaWalletSyncCipher('pwaWalletSync', 10, SEALED, PASS)
		expect(sent).toHaveLength(1)
		expect('trustedOrigin' in sent[0]).toBe(false)
	})
	it('with a passcode: the stored envelope is sent unchanged with the passcode; no phrase, eoa or seq field', async () => {
		setAnswer(ack({ sync: 'updated' }))
		const r = await T.sendPwaWalletSyncCipher('pwaWalletSync', 8, SEALED, PASS)
		expect(r).toEqual({ code: 'ok' })
		expect(Object.keys(sent[0]).sort()).toEqual(['cipher', 'passcode', 'reqId', 'type'])
		expect(sent[0].passcode).toBe(PASS)
		expect(JSON.stringify(sent[0].cipher)).toBe(JSON.stringify(SEALED))
	})
	it('no passcode: nothing is sent and the answer is bad_request', async () => {
		expect(await T.sendPwaWalletSyncCipher('pwaWalletSync', 7, SEALED)).toEqual({ code: 'bad_request' })
		expect(sent).toHaveLength(0)
	})
	it('a malformed envelope is bad_request and nothing is sent', async () => {
		expect(await T.sendPwaWalletSyncCipher('pwaWalletSync', 9, { ...SEALED, v: 2 }, PASS)).toEqual({ code: 'bad_request' })
		expect(await T.sendPwaWalletSyncCipher('pwaWalletSync', 0, SEALED, PASS)).toEqual({ code: 'bad_request' })
		expect(sent).toHaveLength(0)
		expect(T.isMnemonicCipherEnvelope(SEALED)).toBe(true)
	})
})

// C20 (decision 12) changed this rule: the shell's ok completes the sync; the read-back fields are not required and not read.
describe('no-passcode cipher reply (C20): the shell ok completes; read-back fields are not used', () => {
	it('ok, stored:true, readback match, decrypted false: completed', () => {
		expect(T.mapCipherSyncReply({ ok: true, result: { code: 'ok', stored: true, readback: 'match', decrypted: false } }, false)).toEqual({ code: 'ok' })
	})
	it('readback not a match: completed (the field is not read)', () => {
		expect(T.mapCipherSyncReply({ ok: true, result: { code: 'ok', stored: true, readback: 'mismatch', decrypted: false } }, false)).toEqual({ code: 'ok' })
	})
	it('not stored: completed (the field is not read)', () => {
		expect(T.mapCipherSyncReply({ ok: true, result: { code: 'ok', stored: false, readback: 'match', decrypted: false } }, false)).toEqual({ code: 'ok' })
	})
	it('a bare ok without the fields is completed', () => {
		expect(T.mapCipherSyncReply({ ok: true, result: { sync: 'updated' } }, false)).toEqual({ code: 'ok' })
	})
	it('decrypted true without a passcode is completed (the field is not read)', () => {
		expect(T.mapCipherSyncReply({ ok: true, result: { code: 'ok', stored: true, readback: 'match', decrypted: true } }, false)).toEqual({ code: 'ok' })
	})
})

describe('passcode branch (spec 30.3): a failed decrypt or a failed address check writes nothing and completes nothing', () => {
	it('unlock_failed is a closed code, not completed', () => {
		expect(T.mapCipherSyncReply({ ok: false, error: 'unlock_failed' }, true)).toEqual({ code: 'unlock_failed' })
	})
	it('verify_failed (address does not match) is a closed code, not completed', () => {
		expect(T.mapCipherSyncReply({ ok: false, error: 'verify_failed' }, true)).toEqual({ code: 'verify_failed' })
	})
	it('a passcode reply with decrypted:true and the read-back match is completed', () => {
		expect(T.mapCipherSyncReply({ ok: true, result: { code: 'ok', stored: true, readback: 'match', decrypted: true } }, true)).toEqual({ code: 'ok' })
	})
})

describe('write_failed position (spec 30.4) and the answer placement (SPEC v4 §1.2)', () => {
	it('the envelope error write_failed keeps the existing mapping', () => {
		expect(T.mapCipherSyncReply({ ok: false, error: 'write_failed', reason: 'storage_write' }, false)).toEqual({ code: 'write_failed', reason: 'storage_write' })
	})
	// SPEC v5 §1.2: result.code is not read; the ok answer completes.
	it('a result.code write_failed on an ok answer is a completion (result.code is not read)', () => {
		expect(T.mapCipherSyncReply({ ok: true, result: { code: 'write_failed', stored: false, readback: 'mismatch', decrypted: false } }, false)).toEqual({ code: 'ok' })
	})
})
