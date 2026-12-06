/**
 * PWA console log helper; uses console only, no native log bridge.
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
