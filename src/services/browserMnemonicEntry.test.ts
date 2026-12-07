/** @jest-environment node */
import { browserMnemonicEntrySignal, judgeBrowser } from './accountJudgement'

// Public BIP-39 test vector only. Never use a device or user phrase in this suite.
const phrase = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
const eoa = '0x9858effd232b4033e47d90003d41ec34ecaeda94'
const keyOnly = { profiles: [{ keyID: eoa, privateKeyArmor: 'synthetic-key' }], beamio: { accountName: 'synthetic' } }

describe('browser entry uses a verified local mnemonic', () => {
	it('matching BIP-39 phrase enters the existing account, without onboarding', () => {
		expect(judgeBrowser(browserMnemonicEntrySignal({ status: 'loaded', data: { ...keyOnly, mnemonicPhrase: phrase } }))).toEqual({ account: 'has_account', action: 'enter' })
	})
	it('private key only, including a registered wallet, enters onboarding', () => {
		expect(judgeBrowser(browserMnemonicEntrySignal({ status: 'loaded', data: keyOnly }))).toEqual({ account: 'no_account', action: 'onboard' })
	})
	it('confirmed empty storage enters onboarding', () => {
		expect(judgeBrowser(browserMnemonicEntrySignal({ status: 'empty' }))).toEqual({ account: 'no_account', action: 'onboard' })
	})
	it('read failure and locked storage never enter onboarding', () => {
		expect(judgeBrowser(browserMnemonicEntrySignal({ status: 'unavailable' }))).toEqual({ account: 'undetermined', action: 'retry' })
		expect(judgeBrowser(browserMnemonicEntrySignal({ status: 'locked' }))).toEqual({ account: 'undetermined', action: 'unlock' })
	})
	it('a stored keyID that differs from the mnemonic-derived EOA does not decide the entry: the account is the derived EOA (J501 一 4, J489 W2)', () => {
		expect(judgeBrowser(browserMnemonicEntrySignal({ status: 'loaded', data: { ...keyOnly, profiles: [{ keyID: '0x1111111111111111111111111111111111111111' }], mnemonicPhrase: phrase } }))).toEqual({ account: 'has_account', action: 'enter' })
	})
	it('a checksum-invalid phrase is confirmed ineligible', () => {
		expect(judgeBrowser(browserMnemonicEntrySignal({ status: 'loaded', data: { ...keyOnly, mnemonicPhrase: 'abandon '.repeat(11) + 'abandon' } }))).toEqual({ account: 'no_account', action: 'onboard' })
	})
})
