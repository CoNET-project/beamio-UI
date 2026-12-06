/**
 * PWA console log helper. Does not call CashTreesWebConsole.relay or native debugLog.
 */

export type NativePwaLogLevel = 'log' | 'info' | 'warn' | 'error' | 'debug'

export function publishNativePwaLog(level: NativePwaLogLevel, message: string): void {
	const text = String(message ?? '')
	try {
		const fn = console[level]
		if (typeof fn === 'function') fn.call(console, text)
	} catch {
		// ignore
	}
}
