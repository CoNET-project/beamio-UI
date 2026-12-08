/**
 * Chat call, the shell's "a native call is live" answers (contract C3, C4). The outer channel is the shell's own event or ack; only the
 * inner `live` boolean is read here, and nothing else is taken from it.
 */
import { iosShellAction, isIosShell } from '@/services/nativeRecovery'
import { hasBeamioShell, requestBeamioShell } from './beamioShellChannel'

/** The C3 event `{action:'voiceV4NativeCallLive', live}`. Null for any other event. */
export function nativeCallLiveFromEvent(detail: { action?: unknown; live?: unknown } | null | undefined): boolean | null {
	if (!detail || detail.action !== 'voiceV4NativeCallLive') return null
	return typeof detail.live === 'boolean' ? detail.live : null
}

/**
 * The answer to voiceV4NativeCallLiveQuery (C4): `{ok:true, result:{live}}`. A refusal, a timeout or an old shell's unknown_command
 * means no native call.
 */
export function nativeCallLiveFromAck(ack: { ok: boolean; result?: unknown }): boolean {
	if (!ack.ok) return false
	return (ack.result as { live?: unknown } | undefined)?.live === true
}

/** Asks the shell whether a native call is live (C4). iOS answers on the cashtreesios event, Android on its shell channel ack. */
export async function queryNativeCallLive(): Promise<boolean> {
	if (isIosShell()) return nativeCallLiveFromAck(await iosShellAction('voiceV4NativeCallLiveQuery', null))
	if (!hasBeamioShell()) return false
	return nativeCallLiveFromAck(await requestBeamioShell('voiceV4NativeCallLiveQuery', {}))
}
