import type { VoiceV4CallIdentity, VoiceV4Terminal } from '../../vendor/conet-chat-sdk/dist/voice-v4-runtime.js'
import { publishMinimizedVoiceCallWindow, type MinimizedVoiceCallWindowState } from '@/utils/minimizedVoiceCallWindow'

export type BrowserCallEnd = {
	cause: VoiceV4Terminal['cause'] | 'local_hangup' | 'system_hangup' | 'account_changed' | 'page_reload' | 'transport_stopped' | 'setup_failed'
	notifyPeer: boolean
	status?: PhoneCallRecord['status']
	identity?: VoiceV4CallIdentity
}
type LocalMedia = { stop: () => void; close: (end: BrowserCallEnd) => void }
type Controller = { end: (notifyPeer: boolean) => Promise<void> }
export type BrowserVoiceCall = { readonly eoa: string }

let current: {
	lease: BrowserVoiceCall
	identity?: VoiceV4CallIdentity
	media: LocalMedia
	controller?: Controller
} | null = null

const listeners = new Set<() => void>()
export function subscribeBrowserVoiceCall(listener: () => void): () => void {
	listeners.add(listener)
	return () => { listeners.delete(listener) }
}
export const hasBrowserVoiceCall = (): boolean => current !== null
const notify = () => { listeners.forEach(listener => listener()) }

export function beginBrowserVoiceCall(eoa: string, media: LocalMedia): BrowserVoiceCall | null {
	const account = eoa.toLowerCase()
	if (current || !/^0x[0-9a-f]{40}$/.test(account)) return null
	const lease = {eoa: account}
	current = {lease, media}
	notify()
	return lease
}

export function bindBrowserVoiceCall(lease: BrowserVoiceCall, identity: VoiceV4CallIdentity): boolean {
	if (current?.lease !== lease || identity.eoa !== lease.eoa || current.identity) return false
	current.identity = {...identity}
	return true
}

export function attachBrowserVoiceController(lease: BrowserVoiceCall, controller: Controller): boolean {
	if (current?.lease !== lease || current.controller) return false
	current.controller = controller
	return true
}

export function setBrowserVoiceWindow(lease: BrowserVoiceCall, view: MinimizedVoiceCallWindowState | null): void {
	if (current?.lease === lease) publishMinimizedVoiceCallWindow(view)
}

export function finishBrowserVoiceCall(lease: BrowserVoiceCall, end: BrowserCallEnd): boolean {
	const call = current
	if (call?.lease !== lease) return false
	// Retire the generation before a callback can re-enter or a later event can be delivered.
	current = null
	try { call.media.stop() } catch { /* still close and forget the call */ }
	try { call.media.close({...end, identity: call.identity}) } catch { /* still close and forget the call */ }
	publishMinimizedVoiceCallWindow(null)
	if (call.controller) {
		const controller = call.controller
		if (end.notifyPeer) void Promise.resolve().then(() => controller.end(true)).catch(() => {})
		else void controller.end(false).catch(() => {})
	}
	notify()
	return true
}

export function acceptBrowserVoiceTerminal(event: VoiceV4Terminal): boolean {
	const call = current
	const id = call?.identity
	if (!call || !id || (event.cause !== 'authenticated_peer_end' && event.cause !== 'connection_lost' &&
		event.cause !== 'voice_accept_or_relay_failed') ||
		event.eoa !== id.eoa || event.callId !== id.callId || event.sessionId !== id.sessionId ||
		event.generation !== id.generation) return false
	return finishBrowserVoiceCall(call.lease, {cause: event.cause, notifyPeer: false, status: 'ended'})
}

export function switchBrowserVoiceAccount(eoa: string): void {
	if (current && current.lease.eoa !== eoa.toLowerCase()) {
		finishBrowserVoiceCall(current.lease, {cause: 'account_changed', notifyPeer: false})
	}
}

export function closeBrowserVoiceCall(cause: 'page_reload' | 'transport_stopped', eoa?: string): void {
	if (current && (eoa === undefined || current.lease.eoa === eoa.toLowerCase())) {
		finishBrowserVoiceCall(current.lease, {cause, notifyPeer: false})
	}
}
