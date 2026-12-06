/**
 * @jest-environment node
 */
/**
 * J74 (PWA side, no code change): on the first /home entry the PWA sends the plaintext mnemonic without a passcode whatever the native passcode state.
 * The native side (iOS 2367eba9 + 993d288, Android SDK 23576356) accepts a plaintext pwaWalletSync in any passcode state and replaces the old record, with the
 * answer set unchanged. These cases pin that the PWA send path does not look at the native passcode state and that every existing reply code is handled as before.
 * SYNTHETIC values (the public BIP-39 test mnemonic).
 */
import fs from 'fs'
import path from 'path'

const mockSent: Array<Record<string, unknown>> = []
let mockAnswer: unknown
jest.mock('./shellRecordTransport', () => ({
	sendShellWalletSyncCommand: async (cmd: Record<string, unknown>) => {
		mockSent.push(cmd)
		return mockAnswer
	},
	shellRecordTransportKind: () => 'window',
}))
import { decideFirstHomeSync } from './coldStartSync'
import { sendPwaWalletSync, mapSyncReply } from './pwaWalletSyncTransport'

const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
const EOA = '0x9858effd232b4033e47d90003d41ec34ecaeda94'

beforeEach(() => {
	mockSent.length = 0
})

describe('the first /home decision does not depend on any native passcode state', () => {
	const base = { shell: true, pathA: 'idle' as const, page: { kind: 'valid' as const, eoa: EOA, phrase: PHRASE }, alreadyConfirmed: false }
	it('a valid plaintext page record is sent plain whether or not a passcode is held in memory', () => {
		for (const heldPasscode of [undefined, '123456']) {
			expect(decideFirstHomeSync({ ...base, heldPasscode })).toEqual({ kind: 'send_plain', eoa: EOA, phrase: PHRASE })
		}
	})
	it('the decision input has no native-state field, and neither the decision nor the first-entry handler reads a native passcode state', () => {
		const src = fs.readFileSync(path.join(__dirname, 'coldStartSync.ts'), 'utf8')
		const decide = src.slice(src.indexOf('export function decideFirstHomeSync'), src.indexOf('const accountKey'))
		for (const word of ['walletStatus', 'walletState', 'passcode_required', 'internal_state', 'migrating', 'queryNative']) expect(decide).not.toContain(word)
		const gate = fs.readFileSync(path.join(__dirname, '../components/AppEntryGate.tsx'), 'utf8')
		const handler = gate.slice(gate.indexOf('const firstHomeSyncOnce = async'), gate.indexOf('setFirstHomeSyncHandler(firstHomeSyncOnce)'))
		expect(handler.length).toBeGreaterThan(500)
		for (const word of ['queryNativeWalletState', 'queryNativeWalletStatus', 'runSyncPreCheck', 'passcode_required']) expect(handler).not.toContain(word)
	})
})

describe('the plaintext send: shape and reply handling are as before', () => {
	it('sends {type, reqId, phrase} with no passcode, no eoa and no seq (SPEC v4 §1.1)', async () => {
		mockAnswer = { kind: 'payload', payload: { type: 'ack', ok: true, result: {} } }
		const reply = await sendPwaWalletSync('pwaWalletSync', 5, PHRASE)
		expect(reply).toEqual({ code: 'ok' })
		expect(mockSent).toHaveLength(1)
		expect(Object.keys(mockSent[0]).sort()).toEqual(['phrase', 'reqId', 'type'])
	})
	it('each existing reply code maps as before (no new code, nothing treated as a completion except ok)', () => {
		expect(mapSyncReply({ ok: true, result: {} })).toEqual({ code: 'ok' })
		// SPEC v5 §1.2: result.code is not read; an ok answer is ok
		expect(mapSyncReply({ ok: true, result: { code: 'x' } })).toEqual({ code: 'ok' })
		for (const code of ['untrusted_source', 'key_over_bridge_refused', 'bad_request', 'stale_seq', 'locked']) {
			expect(mapSyncReply({ ok: false, error: code })).toEqual({ code })
		}
		expect(mapSyncReply({ ok: false, error: 'write_failed', reason: 'old_copy_unverified' })).toEqual({ code: 'write_failed', reason: 'old_copy_unverified' })
		expect(mapSyncReply({ ok: false, error: 'write_failed', reason: 'unknown_reason' })).toEqual({ code: 'write_failed', reason: 'internal_state' })
		for (const error of ['passcode_required', 'migrating', 'not_ready', 'something_new']) expect(mapSyncReply({ ok: false, error })).toEqual({ code: 'no_answer' })
		expect(mapSyncReply({})).toEqual({ code: 'no_answer' })
	})
})
