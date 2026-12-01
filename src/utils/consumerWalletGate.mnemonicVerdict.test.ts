/**
 * @jest-environment node
 */
/**
 * 2026-11-30 (PWA engineering seat): the page mnemonic verdict with the REAL ethers package (no fixture for derivation).
 *
 * Three answers are kept apart: a valid phrase with its EOA; a confirmed BIP-39 invalid phrase (ethers' own structure errors: length, word,
 * checksum); and an undecidable derivation (any other fault while deriving, for example a runtime or realm error). Only the first two may
 * be read as a verdict about the phrase. An undecidable derivation is never "no mnemonic" and never "invalid".
 *
 * Vectors are the public BIP-39 test phrases. Every expected address was produced by the real ethers 6.16 package and is pinned here.
 */
import { ethers } from 'ethers'
import { mnemonicEoaVerdict, validMnemonicEoa } from './consumerWalletGate'

const rep = (word: string, n: number) => Array(n).fill(word).join(' ')
const A11 = rep('abandon', 11)
const A24_VALID = `${rep('abandon', 23)} art`
const A24_BAD_CHECKSUM = rep('abandon', 24)

const VALID: Array<[string, string, string]> = [
	['12 words, the standard vector', `${A11} about`, '0x9858effd232b4033e47d90003d41ec34ecaeda94'],
	['12 words, a second wallet', 'zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo wrong', '0xfc2077ca7f403cbeca41b1b0f62d91b5ea631b5e'],
	['12 words, a third wallet', 'letter advice cage absurd amount doctor acoustic avoid letter advice cage above', '0x3061750d3df69ef7b8d4407cb7f3f879fd9d2398'],
	['24 words', A24_VALID, '0xf278cf59f82edcf871d630f28ecc8056f25c1cdb'],
	['upper case, surrounding spaces (trimmed before derivation)', `  ${A11.toUpperCase()} ABOUT  `, '0x9858effd232b4033e47d90003d41ec34ecaeda94'],
]

const CONFIRMED_INVALID: Array<[string, string]> = [
	['bad checksum (12 words)', `${A11} abandon`],
	['bad checksum (24 words)', A24_BAD_CHECKSUM],
	['word outside the English list (undecodable synthetic phrase)', 'undecodable synthetic phrase words here'],
	['one word outside the list at index 11', `${A11} notaword`],
	['public phrase with a wrong word at index 8', 'legal winner thank year wave sausage worth useful legacy honey pretty bike'],
	['wrong word count (11 words)', A11],
]

const record = (phrase: unknown) => ({ mnemonicPhrase: phrase, profiles: [{ keyID: '0x' + '1'.repeat(40), isPrimary: true }] }) as never

afterEach(() => {
	jest.restoreAllMocks()
})

describe('mnemonicEoaVerdict with the real ethers package', () => {
	it.each(VALID)('valid: %s derives the pinned EOA', (_name, phrase, eoa) => {
		expect(mnemonicEoaVerdict(record(phrase))).toEqual({ kind: 'eoa', eoa })
		expect(validMnemonicEoa(record(phrase))).toBe(eoa)
	})

	it.each(CONFIRMED_INVALID)('confirmed BIP-39 invalid: %s', (_name, phrase) => {
		expect(mnemonicEoaVerdict(record(phrase))).toEqual({ kind: 'invalid' })
		expect(validMnemonicEoa(record(phrase))).toBe('')
	})

	it('no phrase, or a blank phrase, is no mnemonic (not invalid, not undecidable)', () => {
		expect(mnemonicEoaVerdict(record(''))).toEqual({ kind: 'none' })
		expect(mnemonicEoaVerdict(record('   '))).toEqual({ kind: 'none' })
		expect(mnemonicEoaVerdict(null)).toEqual({ kind: 'none' })
		expect(mnemonicEoaVerdict({ profiles: [] } as never)).toEqual({ kind: 'none' })
	})

	it('a runtime fault while deriving is undecidable, not invalid (plain error)', () => {
		jest.spyOn(ethers.Wallet, 'fromPhrase').mockImplementation(() => {
			throw new TypeError('synthetic derivation fault')
		})
		expect(mnemonicEoaVerdict(record(`${A11} about`))).toEqual({ kind: 'undecidable' })
		expect(validMnemonicEoa(record(`${A11} about`))).toBe('')
	})

	it('an INVALID_ARGUMENT that is not a BIP-39 structure error (BytesLike or realm fault) is undecidable, not invalid', () => {
		const realm = Object.assign(new Error('invalid BytesLike value'), { code: 'INVALID_ARGUMENT', shortMessage: 'invalid BytesLike value' })
		jest.spyOn(ethers.Wallet, 'fromPhrase').mockImplementation(() => {
			throw realm
		})
		expect(mnemonicEoaVerdict(record(`${A11} about`))).toEqual({ kind: 'undecidable' })
	})

	it('a derived address that is not a 40-hex EOA is undecidable', () => {
		jest.spyOn(ethers.Wallet, 'fromPhrase').mockImplementation(() => ({ address: '0xnot-an-address' }) as never)
		expect(mnemonicEoaVerdict(record(`${A11} about`))).toEqual({ kind: 'undecidable' })
	})
})
