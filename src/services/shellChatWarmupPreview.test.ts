jest.mock('./homeBridgeHandoff', () => ({ getHomeHandoffGeneration: () => 4 }))

import {
	clearShellChatWarmupPreview,
	getShellChatWarmupPreview,
	grantShellChatWarmupPreview,
	grantShellChatWarmupPreviewForOwner,
	shellChatWarmupPreviewMatches,
} from './shellChatWarmupPreview'

describe('shell chat warmup preview lease', () => {
	afterEach(clearShellChatWarmupPreview)

	it('requires a valid owner and the captured generation', () => {
		expect(grantShellChatWarmupPreview('0x1111111111111111111111111111111111111111', 4)).toBe(true)
		expect(shellChatWarmupPreviewMatches('0x1111111111111111111111111111111111111111', 4)).toBe(true)
		expect(shellChatWarmupPreviewMatches('0x2222222222222222222222222222222222222222', 4)).toBe(false)
		expect(shellChatWarmupPreviewMatches('0x1111111111111111111111111111111111111111', 5)).toBe(false)
	})

	it('replaces the owner lease and clears it', () => {
		grantShellChatWarmupPreview('0x1111111111111111111111111111111111111111', 4)
		grantShellChatWarmupPreview('0x2222222222222222222222222222222222222222', 5)
		expect(getShellChatWarmupPreview()).toEqual({ eoa: '0x2222222222222222222222222222222222222222', generation: 5 })
		clearShellChatWarmupPreview()
		expect(getShellChatWarmupPreview()).toBeNull()
	})

	it('uses only a matching public profile owner for the shell page owner; no signer-derived fallback', () => {
		const owner = '0x1111111111111111111111111111111111111111'
		expect(grantShellChatWarmupPreviewForOwner(owner, owner, owner, 4)).toBe(true)
		expect(shellChatWarmupPreviewMatches(owner, 4)).toBe(true)
		clearShellChatWarmupPreview()
		expect(grantShellChatWarmupPreviewForOwner(owner, '', owner, 4)).toBe(false)
		expect(grantShellChatWarmupPreviewForOwner(owner, owner, '0x2222222222222222222222222222222222222222', 4)).toBe(false)
		expect(grantShellChatWarmupPreviewForOwner('not-an-eoa', owner, owner, 4)).toBe(false)
	})
})
