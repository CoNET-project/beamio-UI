/**
 * @jest-environment node
 */
// Signing key choice for a voice send: the shell's held key, then the in-memory account, then the page copy.
// Every candidate must derive the draft's wallet; a locked chat yields no key. Synthetic values only.
import { pickVoiceSigningArmor, type VoiceSigningSources } from './voiceSendSigningKey'

const WALLET = '0xaaaa000000000000000000000000000000000001'
const OTHER = '0xcccc000000000000000000000000000000000003'
const ADDRESS_OF: Record<string, string> = { 'ARMOR-W': WALLET, 'ARMOR-W2': WALLET, 'ARMOR-O': OTHER }
const eoaOf = (armor: string): string => {
	if (armor === 'BROKEN') throw new Error('malformed key material')
	const address = ADDRESS_OF[armor]
	if (!address) throw new Error('unknown armor')
	return address
}
const base = (over: Partial<VoiceSigningSources> = {}): VoiceSigningSources => ({
	wallet: WALLET,
	locked: false,
	shellKey: () => '',
	memoryProfile: null,
	pageProfile: null,
	eoaOf,
	...over,
})

describe('voice send signing key choice', () => {
	it('takes the key held by the shell session when the copies on the page have none', () => {
		const armor = pickVoiceSigningArmor(base({ shellKey: (w) => (w === WALLET ? 'ARMOR-W' : '') }))
		expect(armor).toBe('ARMOR-W')
	})

	it('takes the in-memory account key when the page copy has none', () => {
		const armor = pickVoiceSigningArmor(base({ memoryProfile: { keyID: WALLET.toUpperCase(), privateKeyArmor: 'ARMOR-W' } }))
		expect(armor).toBe('ARMOR-W')
	})

	it('takes the page copy key when the in-memory account has none', () => {
		const armor = pickVoiceSigningArmor(base({ pageProfile: { keyID: WALLET, privateKeyArmor: 'ARMOR-W' } }))
		expect(armor).toBe('ARMOR-W')
	})

	it('prefers the shell session key over the profile copies', () => {
		const armor = pickVoiceSigningArmor(base({
			shellKey: () => 'ARMOR-W2',
			memoryProfile: { keyID: WALLET, privateKeyArmor: 'ARMOR-W' },
		}))
		expect(armor).toBe('ARMOR-W2')
	})

	it('gives no key when the derived address does not match the draft wallet', () => {
		expect(pickVoiceSigningArmor(base({ shellKey: () => 'ARMOR-O' }))).toBe('')
		expect(pickVoiceSigningArmor(base({ memoryProfile: { keyID: WALLET, privateKeyArmor: 'ARMOR-O' } }))).toBe('')
	})

	it('gives no key from a profile whose keyID belongs to another account', () => {
		const armor = pickVoiceSigningArmor(base({ memoryProfile: { keyID: OTHER, privateKeyArmor: 'ARMOR-W' } }))
		expect(armor).toBe('')
	})

	it('gives no key while the chat is locked, even when a key is held', () => {
		const sources = base({
			locked: true,
			shellKey: () => 'ARMOR-W',
			memoryProfile: { keyID: WALLET, privateKeyArmor: 'ARMOR-W' },
			pageProfile: { keyID: WALLET, privateKeyArmor: 'ARMOR-W' },
		})
		expect(pickVoiceSigningArmor(sources)).toBe('')
	})

	it('treats a throwing candidate as a mismatch and falls through to the next one', () => {
		const armor = pickVoiceSigningArmor(base({
			shellKey: () => { throw new Error('shell unavailable') },
			pageProfile: { keyID: WALLET, privateKeyArmor: 'ARMOR-W' },
		}))
		expect(armor).toBe('ARMOR-W')
	})

	it('never returns malformed key material as a fallback', () => {
		const armor = pickVoiceSigningArmor(base({ shellKey: () => 'BROKEN', memoryProfile: { keyID: WALLET, privateKeyArmor: 'BROKEN' } }))
		expect(armor).toBe('')
	})

	it('gives no key when no candidate exists', () => {
		expect(pickVoiceSigningArmor(base())).toBe('')
	})
})
