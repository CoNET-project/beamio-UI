/**
 * @jest-environment node
 *
 * S25 D1 (synthetic values only). An `ok` plaintext answer whose text ethers rejects with its own BIP-39 structure error (length, word, checksum)
 * is `invalid`. Everything else stays `unknown`: an empty text, a runtime fault, a phrase ethers accepts (15, 18 or 21 words, upper case, double
 * space). Other reply shapes keep their meaning. The real derivation runs here (node environment).
 */
import { ethers } from 'ethers'
import { prereadFromAnswer } from './nativeRecovery'

const WORD = 'abandon'
const ok = (result: unknown) => ({ kind: 'payload', payload: { type: 'ack', ok: true, result } })
const okText = (mnemonic: string) => ok({ code: 'ok', mnemonic })
const ELEVEN = `${Array(10).fill(WORD).join(' ')} about`
const TWELVE = `${Array(11).fill(WORD).join(' ')} about`
const TWENTY4 = `${Array(23).fill(WORD).join(' ')} art`
const BAD_CHECKSUM_12 = Array(12).fill(WORD).join(' ')
const WORD_OUTSIDE_LIST_12 = `${Array(11).fill(WORD).join(' ')} zzzzzz`
const SIX_WORDS = 'undecodable synthetic phrase words here'
const FIFTEEN = ethers.Mnemonic.fromEntropy(new Uint8Array(20)).phrase
const EIGHTEEN = ethers.Mnemonic.fromEntropy(new Uint8Array(24)).phrase
const TWENTY_ONE = ethers.Mnemonic.fromEntropy(new Uint8Array(28)).phrase
const EOA_12 = ethers.Wallet.fromPhrase(TWELVE).address.toLowerCase()

describe('S25 D1: ok plaintext that is a confirmed invalid BIP-39 phrase', () => {
	it.each([
		['11 words (length)', ELEVEN],
		['12 words with a bad checksum', BAD_CHECKSUM_12],
		['12 words with a word outside the English list', WORD_OUTSIDE_LIST_12],
		['6 words (length)', SIX_WORDS],
	])('ok + %s is invalid', (_label, phrase) => {
		expect(prereadFromAnswer(okText(phrase))).toEqual({ kind: 'invalid' })
	})

	it('ok + a legal 12-word phrase is valid with the EOA it derives', () => {
		expect(prereadFromAnswer(okText(TWELVE))).toEqual({ kind: 'valid', eoa: EOA_12, phrase: TWELVE })
	})

	it('ok + a legal 24-word phrase is valid (unchanged)', () => {
		expect(prereadFromAnswer(okText(TWENTY4))).toMatchObject({ kind: 'valid' })
	})

	it.each([
		['15 words', FIFTEEN],
		['18 words', EIGHTEEN],
		['21 words', TWENTY_ONE],
	])('ok + a legal %s phrase is never invalid (it stays unknown: not 12/24, not valid here)', (_label, phrase) => {
		const out = prereadFromAnswer(okText(phrase))
		expect(out.kind).not.toBe('invalid')
		expect(out).toEqual({ kind: 'unknown' })
	})

	it('ok + a legal 12-word phrase in upper case is not invalid (kept as unknown: the normalisation gap is a retained item)', () => {
		expect(prereadFromAnswer(okText(TWELVE.toUpperCase()))).toEqual({ kind: 'unknown' })
	})

	it('ok + a legal 12-word phrase with a double space is not invalid (kept as unknown)', () => {
		expect(prereadFromAnswer(okText(TWELVE.replace(' ', '  ')))).toEqual({ kind: 'unknown' })
	})

	it('ok + an empty text or spaces only is unknown, never invalid', () => {
		expect(prereadFromAnswer(okText(''))).toEqual({ kind: 'unknown' })
		expect(prereadFromAnswer(okText('   '))).toEqual({ kind: 'unknown' })
	})

	it('ok + a runtime fault while deriving is unknown, never invalid', () => {
		const spy = jest.spyOn(ethers.Wallet, 'fromPhrase').mockImplementation(() => {
			throw new Error('synthetic realm fault')
		})
		try {
			expect(prereadFromAnswer(okText(ELEVEN))).toEqual({ kind: 'unknown' })
		} finally {
			spy.mockRestore()
		}
	})

	it('ok + a non-string mnemonic with no cipher is unknown', () => {
		expect(prereadFromAnswer(ok({ code: 'ok' }))).toEqual({ kind: 'unknown' })
	})
})

describe('S25 D1: the other reply shapes keep their meaning (none becomes invalid)', () => {
	it.each([
		['read_error with a bad phrase', ok({ code: 'read_error', mnemonic: ELEVEN }), { kind: 'unknown', reason: 'read_error' }],
		['not_ready (iOS shape)', ok({ code: 'not_ready' }), { kind: 'unknown', reason: 'not_ready' }],
		['not_ready (Android envelope)', { kind: 'payload', payload: { type: 'ack', ok: false, error: 'not_ready' } }, { kind: 'unknown', reason: 'not_ready' }],
		['envelope refusal stale_seq', { kind: 'payload', payload: { type: 'ack', ok: false, error: 'stale_seq' } }, { kind: 'unknown', reason: 'envelope_error', code: 'stale_seq' }],
		['transport timeout', { kind: 'timeout' }, { kind: 'unknown' }],
		['confirmed_missing', ok({ code: 'confirmed_missing' }), { kind: 'absent' }],
	])('%s', (_label, answer, expected) => {
		expect(prereadFromAnswer(answer as { kind: string; payload?: unknown })).toEqual(expected)
	})
})
