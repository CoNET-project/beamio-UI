import type { VoiceV4Active, VoiceV4CallIdentity, VoiceV4Terminal } from '../../vendor/conet-chat-sdk/dist/voice-v4-runtime.js'
import { publishMinimizedVoiceCallWindow, type MinimizedVoiceCallWindowState } from '@/utils/minimizedVoiceCallWindow'

export type BrowserCallEnd = {
	cause: VoiceV4Terminal['cause'] | 'local_hangup' | 'system_hangup' | 'account_changed' | 'page_reload' | 'transport_stopped' | 'setup_failed'
	notifyPeer: boolean
	status?: PhoneCallRecord['status']
	identity?: VoiceV4CallIdentity
	/** Whether the call had completed setup (voiceV4Active) when it ended. Set by finishBrowserVoiceCall (J1025 一). */
	wasActive?: boolean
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

/** J1025 一: calls whose setup completed (voiceV4Active), keyed by callId and sessionId. Cleared when the call ends. */
const activeCalls = new Set<string>()
const activeKey = (callId: string, sessionId: string): string => `${callId}|${sessionId}`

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
	// A finished call is no longer active (J1025 一). Read first, so the close below still knows it was active.
	const wasActive = !!call.identity && activeCalls.has(activeKey(call.identity.callId, call.identity.sessionId))
	if (call.identity) activeCalls.delete(activeKey(call.identity.callId, call.identity.sessionId))
	// Retire the generation before a callback can re-enter or a later event can be delivered.
	current = null
	try { call.media.stop() } catch { /* still close and forget the call */ }
	try { call.media.close({...end, identity: call.identity, wasActive}) } catch { /* still close and forget the call */ }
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

/**
 * The page has verified an after-connect peer end (four conditions, voiceCallSession). It ends the bound browser
 * call as an authenticated peer end. The shell never reaches this path (its host owns the terminal). False for any other call.
 */
export function endBrowserVoiceCallByPeerEnd(callId: string, sessionId: string): boolean {
	const call = current
	const id = call?.identity
	if (!call || !id || id.callId !== callId || id.sessionId !== sessionId) return false
	return finishBrowserVoiceCall(call.lease, {cause: 'authenticated_peer_end', notifyPeer: false, status: 'ended'})
}

/**
 * J1025 一: records the worker's voiceV4Active for the bound call only (same identity checks as the terminal path).
 * Returns false, and records nothing, for any other call or generation.
 */
export function acceptBrowserVoiceActive(event: VoiceV4Active): boolean {
	const id = current?.identity
	if (!id || event.eoa !== id.eoa || event.callId !== id.callId || event.sessionId !== id.sessionId ||
		event.generation !== id.generation) return false
	const key = activeKey(id.callId, id.sessionId)
	if (!activeCalls.has(key)) {
		activeCalls.add(key)
		notify()
	}
	return true
}

/** Whether the browser call with these handles has completed setup (active). Null or empty handles are never active. */
export function isBrowserVoiceCallActive(callId?: string, sessionId?: string): boolean {
	return !!callId && !!sessionId && activeCalls.has(activeKey(callId, sessionId))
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
