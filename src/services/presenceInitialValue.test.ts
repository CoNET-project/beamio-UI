/**
 * the first presence value of a chat header is UNKNOWN (null) when neither the contact record nor the chat holds a boolean.
 * It is never `!!undefined` (false). A cached boolean is kept. Explicit offline (both false) and busy still lock the button.
 */
import { callButtonView, initialPresenceValue } from './callUpgradePrompt'

describe('initial presence value', () => {
	it('no contact record and no chat boolean: unknown, not offline', () => {
		expect(initialPresenceValue(undefined, undefined)).toBeNull()
	})

	it('a cached boolean on the contact record is kept', () => {
		expect(initialPresenceValue(true, undefined)).toBe(true)
		expect(initialPresenceValue(false, true)).toBe(false)
	})

	it('a cached boolean on the chat is kept when the contact record has none', () => {
		expect(initialPresenceValue(undefined, false)).toBe(false)
	})

	it('before the first probe, unknown does not lock the dial', () => {
		const v = callButtonView({ oldShell: false, online: initialPresenceValue(undefined, undefined), nativeWakeable: initialPresenceValue(undefined, undefined) })
		expect(v.disabled).toBe(false)
	})

	it('a cached false with both values confirmed offline still locks', () => {
		expect(callButtonView({ oldShell: false, online: initialPresenceValue(false, undefined), nativeWakeable: false }).disabled).toBe(true)
	})

	it('busy still disables the button with unknown presence', () => {
		expect(callButtonView({ oldShell: false, online: null, nativeWakeable: null, callBusy: true }).disabled).toBe(true)
	})
})
