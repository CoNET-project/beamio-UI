import { shellPageOwnerFromProfile } from './shellPageOwner'

describe('shell page owner from the public profile', () => {
	it('accepts a valid EOA and normalizes it to lowercase', () => {
		expect(shellPageOwnerFromProfile('0xAbCdEf0123456789abcdef0123456789ABCDEF01')).toBe('0xabcdef0123456789abcdef0123456789abcdef01')
	})

	it('returns an empty owner for anything that is not a 20-byte hex address (no signer-derived fallback)', () => {
		expect(shellPageOwnerFromProfile('')).toBe('')
		expect(shellPageOwnerFromProfile(undefined)).toBe('')
		expect(shellPageOwnerFromProfile('not-an-eoa')).toBe('')
		expect(shellPageOwnerFromProfile('0x123')).toBe('')
	})
})
