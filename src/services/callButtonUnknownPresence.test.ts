/**
 * a presence read that fails is UNKNOWN (null), not offline. An unknown presence never locks the call button.
 * Explicit offline (both values read and false) and a real busy state keep their meaning.
 */
import { callButtonView } from './callUpgradePrompt'

describe('callButtonView with unknown presence ', () => {
	it('unknown online and unknown wakeable do not lock the dial button', () => {
		const v = callButtonView({ oldShell: false, online: null, nativeWakeable: null })
		expect(v.disabled).toBe(false)
		expect(v.canPlaceCall).toBe(true)
		expect(v.label).toBe('start')
	})

	it('unknown online with a read offline wakeable does not lock the dial button', () => {
		expect(callButtonView({ oldShell: false, online: null, nativeWakeable: false }).disabled).toBe(false)
	})

	it('read offline on both is still explicit offline: disabled as unavailable', () => {
		const v = callButtonView({ oldShell: false, online: false, nativeWakeable: false })
		expect(v.disabled).toBe(true)
		expect(v.label).toBe('unavailable')
	})

	it('a confirmed online peer can be dialled as before', () => {
		expect(callButtonView({ oldShell: false, online: true, nativeWakeable: false }).disabled).toBe(false)
	})

	it('a real busy state still disables the button', () => {
		expect(callButtonView({ oldShell: false, online: null, nativeWakeable: null, callBusy: true }).disabled).toBe(true)
		expect(callButtonView({ oldShell: false, online: null, nativeWakeable: null, nativeCallLive: true }).disabled).toBe(true)
	})
})
