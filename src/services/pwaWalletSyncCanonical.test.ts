/**
 * @jest-environment node
 */
/**
 * The sync sends the canonical phrase (the SDK rule) only when it is a qualifying mnemonic (SPEC v4 §1.1, §3 send side).
 * The request carries no account field, and no account is compared with the phrase.
 * Cases are generated at run time by mnemonicVectorsLoader.ts (official BIP-39 phrases and their transforms; the sets are pinned
 * in mnemonicEoaCrossImpl.test.ts). Node environment: derivation runs here (not in jsdom). SYNTHETIC values only where labelled.
 */
import { canonicalPhrase } from './mnemonicCanonical'
import { loadVectors, type VectorCase } from './mnemonicVectorsLoader'

const mockSend = jest.fn()
const mockLog = jest.fn()
jest.mock('@/utils/cashTreesNativePwaLog', () => ({ publishNativePwaLog: (...a: unknown[]) => mockLog(...a) }))
jest.mock('./shellRecordTransport', () => ({
	sendShellWalletSyncCommand: (...a: unknown[]) => mockSend(...a),
	shellRecordTransportKind: () => 'window',
}))

import { sendPwaWalletSync } from './pwaWalletSyncTransport'

type Vector = VectorCase
const CASES_23 = loadVectors('sdk23').cases
const loadCasesSynthetic = () => loadVectors('synthetic100').cases
const DOC = { cases: CASES_23 }
const ACK = { kind: 'payload', payload: { type: 'ack', ok: true, result: { sync: 'updated' } } }

// cases: SDK accepts, the wire did not send before this change
const DIFF_W = ['inner-multi-space', 'inner-tab-newline', 'nbsp-between', 'ideographic-space', 'uppercase', 'mixed-case', 'fullwidth-nfkd', 'tab-inside', 'newline-inside']

beforeEach(() => {
	mockSend.mockReset()
	mockSend.mockResolvedValue(ACK)
})

describe('canonicalPhrase follows the SDK rule on every vector', () => {
	it.each(DOC.cases.filter((c) => c.expect_behaviour === 'accept').map((c) => [c.id, c] as const))('%s', (_id, c) => {
		expect(canonicalPhrase(c.input)).toBe(c.expected_canonical)
	})
})

describe('the sync sends the canonical phrase of a qualifying mnemonic, and nothing else', () => {
	it.each(DOC.cases.filter((c) => c.expect_behaviour === 'accept').map((c) => [c.id, c] as const))('accepted: %s is sent once, canonical, with no account field', async (_id, c) => {
		const out = await sendPwaWalletSync('pwaWalletSync', 7, c.input)
		expect(out.code).toBe('ok')
		expect(mockSend).toHaveBeenCalledTimes(1)
		const cmd = mockSend.mock.calls[0][0] as { phrase: string; eoa?: unknown }
		expect(cmd.phrase).toBe(c.expected_canonical)
		expect('eoa' in cmd).toBe(false)
	})

	it.each(DOC.cases.filter((c) => c.expect_behaviour === 'reject').map((c) => [c.id, c] as const))('rejected: %s is never sent (bad_request: not a qualifying mnemonic)', async (_id, c) => {
		const out = await sendPwaWalletSync('pwaWalletSync', 7, c.input)
		expect(out.code).toBe('bad_request')
		expect(mockSend).not.toHaveBeenCalled()
	})

	it('the nine spellings are exactly the accepted cases the raw phrase (before this change) could not send', () => {
		const rawRefused = DOC.cases
			.filter((c) => c.expect_behaviour === 'accept' && !/^[a-z]+( [a-z]+)*$/.test(c.input.trim()))
			.map((c) => c.id)
			.sort()
		expect(rawRefused).toEqual([...DIFF_W].sort())
	})

	it('a phrase that fails the checksum is bad_request, nothing sent, and only the fact is logged (no words, no address)', async () => {
		mockLog.mockClear()
		const bad = DOC.cases.find((c) => c.id === 'bad-checksum') as Vector
		const out = await sendPwaWalletSync('pwaWalletSync', 7, bad.input)
		expect(out.code).toBe('bad_request')
		expect(mockSend).not.toHaveBeenCalled()
		expect(mockLog).toHaveBeenCalledTimes(1)
		const logged = String(mockLog.mock.calls[0][1])
		expect(logged).toContain('not a qualifying mnemonic')
		for (const word of bad.input.split(' ')) expect(logged).not.toContain(word)
		expect(logged).not.toMatch(/0x[0-9a-fA-F]{40}/)
	})

	it('a derivation that throws is also bad_request and nothing is sent (not a completion, not retried)', async () => {
		jest.resetModules()
		jest.doMock('./shellLegacyIdbInit', () => ({
			...jest.requireActual('./shellLegacyIdbInit'),
			mnemonicEoa: () => {
				throw new Error('derive threw (test)')
			},
		}))
		const transport = require('./pwaWalletSyncTransport') as typeof import('./pwaWalletSyncTransport')
		mockSend.mockClear()
		const out = await transport.sendPwaWalletSync('pwaWalletSync', 7, DOC.cases[0].input)
		expect(out.code).toBe('bad_request')
		expect(mockSend).not.toHaveBeenCalled()
	})
})

describe('100 synthetic cases: canonical form and emission through the real sync function', () => {
	it('every case: canonicalPhrase equals expected_canonical', () => {
		const CASES_SYNTHETIC = loadCasesSynthetic()
		const bad = CASES_SYNTHETIC.filter((c) => canonicalPhrase(c.input) !== c.expected_canonical).map((c) => c.id)
		expect(bad).toEqual([])
	})
	it('every case: the sync emits exactly when pwa_sync_emits says so, with the expected canonical phrase and no account field', async () => {
		const bad: string[] = []
		for (const c of loadCasesSynthetic()) {
			mockSend.mockClear()
			const out = await sendPwaWalletSync('pwaWalletSync', 9, c.input)
			const emitted = mockSend.mock.calls.length === 1
			if (emitted !== c.pwa_sync_emits) {
				bad.push(c.id + ':emit')
				continue
			}
			if (emitted) {
				const cmd = mockSend.mock.calls[0][0] as { phrase: string; eoa?: unknown }
				if (cmd.phrase !== c.expected_canonical || 'eoa' in cmd || out.code !== 'ok') bad.push(c.id + ':payload')
			}
		}
		expect(bad).toEqual([])
	})
})
