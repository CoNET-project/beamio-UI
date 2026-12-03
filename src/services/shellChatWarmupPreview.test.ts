jest.mock('./homeBridgeHandoff', () => ({ getHomeHandoffGeneration: () => 4 }))

import {
	clearShellChatWarmupPreview,
	getShellChatWarmupPreview,
	grantShellChatWarmupPreview,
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
})
