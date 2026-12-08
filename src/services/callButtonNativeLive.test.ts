/**
 * The chat call button while a native call is live on this device (contract C3, C4): disabled, with the 'start' label, not 'calling'.
 */
import { callButtonView } from './callUpgradePrompt'

describe('chat call button with a live native call', () => {
	it('a live native call disables the button and keeps the start label (not calling)', () => {
		expect(callButtonView({ oldShell: false, online: true, nativeCallLive: true })).toEqual({ canPlaceCall: true, disabled: true, label: 'start' })
	})

	it('without a live native call the button is enabled as before', () => {
		expect(callButtonView({ oldShell: false, online: true, nativeCallLive: false })).toEqual({ canPlaceCall: true, disabled: false, label: 'start' })
	})

	it('a live native call also disables a new shell with no presence, and an old shell stays disabled while the call is live', () => {
		expect(callButtonView({ oldShell: false, online: false, nativeWakeable: true, nativeCallLive: true })).toEqual({ canPlaceCall: true, disabled: true, label: 'start' })
		expect(callButtonView({ oldShell: true, online: true, nativeCallLive: true })).toEqual({ canPlaceCall: true, disabled: true, label: 'start' })
	})
})
