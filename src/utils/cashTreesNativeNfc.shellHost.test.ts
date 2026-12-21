/**
 * @jest-environment jsdom
 */
// The shell values the chat page reads before it warms up the microphone (chat.tsx prewarmAudio, micPrewarm.ts):
// the iOS shell is the only one that skips the warm-up; the Android shell and the browser keep it.
import { getCashTreesNativeNfcHost, isCashTreesNativeWebView } from './cashTreesNativeNfc'

type Win = Window & { CashTreesAndroid?: unknown; webkit?: unknown }

afterEach(() => {
	delete (window as Win).CashTreesAndroid
	delete (window as Win).webkit
})

describe('shell values used by the mic warm-up argument', () => {
	it('browser: no host, not a shell, so the warm-up runs', () => {
		expect(getCashTreesNativeNfcHost()).toBeNull()
		expect(isCashTreesNativeWebView()).toBe(false)
		expect(getCashTreesNativeNfcHost() === 'ios').toBe(false)
	})

	it('Android shell: host android, isCashTreesNativeWebView is true, but the warm-up argument is false (the Android shell keeps it)', () => {
		;(window as Win).CashTreesAndroid = { getNfcStatus: () => 'none' }
		expect(getCashTreesNativeNfcHost()).toBe('android')
		expect(isCashTreesNativeWebView()).toBe(true)
		expect(getCashTreesNativeNfcHost() === 'ios').toBe(false)
	})

	it('iOS shell: host ios, the warm-up argument is true (the warm-up is skipped)', () => {
		;(window as Win).webkit = { messageHandlers: { CashTreesIOS: {} } }
		expect(getCashTreesNativeNfcHost()).toBe('ios')
		expect(isCashTreesNativeWebView()).toBe(true)
		expect(getCashTreesNativeNfcHost() === 'ios').toBe(true)
	})
})
