/**
 * @jest-environment node
 */
/**
 * C20: the page completes a sync on the shell's ok reply. It does not require the read-back fields
 * (stored, readback, decrypted) and does not fold the sync value (unchanged) into the decision.
 * The closed failure codes are still honoured.
 */
import { mapCipherSyncReply, mapSyncReply } from './pwaWalletSyncTransport'

describe('C20 plaintext completion', () => {
	it('a bare ok completes the plaintext sync', () => {
		expect(mapSyncReply({ ok: true })).toEqual({ code: 'ok' })
	})
	it('ok with any sync value completes (updated, idempotent, unchanged)', () => {
		expect(mapSyncReply({ ok: true, result: { sync: 'updated' } })).toEqual({ code: 'ok' })
		expect(mapSyncReply({ ok: true, result: { sync: 'idempotent' } })).toEqual({ code: 'ok' })
		expect(mapSyncReply({ ok: true, result: { sync: 'unchanged' } })).toEqual({ code: 'ok' })
	})
	it('the closed error codes keep their own meaning', () => {
		expect(mapSyncReply({ ok: false, error: 'bad_request' })).toEqual({ code: 'bad_request' })
		expect(mapSyncReply({ ok: false, error: 'untrusted_source' })).toEqual({ code: 'untrusted_source' })
		expect(mapSyncReply({ ok: false, error: 'write_failed', reason: 'storage_write' })).toEqual({ code: 'write_failed', reason: 'storage_write' })
	})
})

describe('C20 cipher completion', () => {
	it('a bare ok completes the cipher sync without a passcode', () => {
		expect(mapCipherSyncReply({ ok: true }, false)).toEqual({ code: 'ok' })
	})
	it('a bare ok completes the cipher sync with a passcode (no decrypted field required)', () => {
		expect(mapCipherSyncReply({ ok: true }, true)).toEqual({ code: 'ok' })
	})
	it('ok with result.code ok completes, whatever the read-back fields say (the fields are not used)', () => {
		expect(mapCipherSyncReply({ ok: true, result: { code: 'ok' } }, true)).toEqual({ code: 'ok' })
		expect(mapCipherSyncReply({ ok: true, result: { code: 'ok', stored: true, readback: 'match', decrypted: true } }, true)).toEqual({ code: 'ok' })
	})
	// SPEC v5 §1.2 (Peter 2026-12-06): result.code is not read; the ok answer completes.
	it('a result.code write_failed on an ok answer is a completion (result.code is not read)', () => {
		expect(mapCipherSyncReply({ ok: true, result: { code: 'write_failed' } }, false)).toEqual({ code: 'ok' })
	})
	it('the closed passcode codes are kept and never a completion', () => {
		expect(mapCipherSyncReply({ ok: false, error: 'unlock_failed' }, true)).toEqual({ code: 'unlock_failed' })
		expect(mapCipherSyncReply({ ok: false, error: 'verify_failed' }, true)).toEqual({ code: 'verify_failed' })
		// SPEC v5 §1.2: the wrong-passcode refusal is ok:false, error unlock_failed (see the next test); the retired ok shape is not read
		expect(mapCipherSyncReply({ ok: true, result: { code: 'unlock_failed' } }, true)).toEqual({ code: 'ok' })
	})
	it('an ok without the ok flag is not a completion', () => {
		expect(mapCipherSyncReply({ result: { code: 'ok' } }, false)).toEqual({ code: 'no_answer' })
	})
})
