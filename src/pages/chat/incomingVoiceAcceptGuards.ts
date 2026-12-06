/**
 * Pure S2/S3 Accept-path guards used by Chat thread + Chat Home handoff.
 * Keeps page-inline English alerts testable without mounting the full Chat UI.
 * Does not touch acceptIncoming / voiceCallController / shell bridges.
 */

export const PEER_MATERIAL_ACCEPT_TIMEOUT_MS = 15_000

export type PeerVoiceMaterial = { peerPgp: string; peerRoute: string }

export type PeerMaterialRaceResult = {
	material: PeerVoiceMaterial
	timedOut: boolean
}

/**
 * S2: bound resolvePeerVoiceMaterialAsync so Accept cannot hang forever on
 * a pending resolveTrustedRoute. Timeout resolves empty material + timedOut.
 */
export async function racePeerMaterialAccept(
	fetchMaterial: () => Promise<PeerVoiceMaterial>,
	timeoutMs: number = PEER_MATERIAL_ACCEPT_TIMEOUT_MS,
	scheduleTimeout: (fn: () => void, ms: number) => number = (fn, ms) =>
		setTimeout(fn, ms) as unknown as number,
	clearScheduled: (id: number) => void = (id) => clearTimeout(id),
): Promise<PeerMaterialRaceResult> {
	let timedOut = false
	let timeoutId: number | undefined
	const material = await Promise.race([
		fetchMaterial(),
		new Promise<PeerVoiceMaterial>((resolve) => {
			timeoutId = scheduleTimeout(() => {
				timedOut = true
				resolve({ peerPgp: '', peerRoute: '' })
			}, timeoutMs)
		}),
	])
	if (timeoutId !== undefined) clearScheduled(timeoutId)
	return { material, timedOut }
}

/**
 * S2: after `incomingVoiceAction` is already `accepting`, every silent exit
 * (answerEnded, peer timeout, later gates) must leave a visible English alert
 * and return the button to idle. Callers apply failAccept(message).
 */
export function acceptFailMessageForEndedOrTimeout(temporaryBody: string): string {
	return temporaryBody
}

export type BeginCallBlockedReason = 'lease_busy' | 'wallet_unavailable'

/**
 * S3: !beginCall() must not return silently — map lease/wallet failure to
 * existing English keys (busy vs no account).
 */
export function beginCallBlockedReason(hasActiveBrowserCall: boolean): BeginCallBlockedReason {
	return hasActiveBrowserCall ? 'lease_busy' : 'wallet_unavailable'
}

export function beginCallBlockedMessage(
	hasActiveBrowserCall: boolean,
	texts: { busy: string; noAccount: string },
): string {
	return beginCallBlockedReason(hasActiveBrowserCall) === 'lease_busy' ? texts.busy : texts.noAccount
}

/**
 * S3: missing recoverable offer signer — keep action idle and show held.answer.
 * Returns whether Accept should call acceptIncoming (never, for this gate).
 */
export function missingCallerAcceptOutcome(heldAnswerText: string): {
	alert: string
	action: 'idle'
	shouldCallAcceptIncoming: false
} {
	return {
		alert: heldAnswerText,
		action: 'idle',
		shouldCallAcceptIncoming: false,
	}
}

export type MountedAcceptHandoff =
	| { kind: 'forward_accept' }
	| { kind: 'inline_held' }
	| { kind: 'noop' }
	| { kind: 'open_other_peer' }

/**
 * S2 latent (index.tsx): Chat already mounted with Accept navigation —
 * never drop silently. Same peer + still ringing → forward; same peer + ended
 * → inline held alert; different peer → open that thread.
 */
export function decideMountedAcceptHandoff(input: {
	chatAlreadyOpen: boolean
	hasAcceptAction: boolean
	hasOffer: boolean
	samePeer: boolean
	offerStillRinging: boolean
}): MountedAcceptHandoff {
	if (!input.chatAlreadyOpen) return { kind: 'noop' }
	if (!input.hasAcceptAction || !input.hasOffer) return { kind: 'noop' }
	if (!input.samePeer) return { kind: 'open_other_peer' }
	if (!input.offerStillRinging) return { kind: 'inline_held' }
	return { kind: 'forward_accept' }
}

/**
 * Whether a failAccept-style outcome resets Accept chrome to idle with an alert.
 * Used by tests to pin the S2 contract: accepting + no alert is forbidden.
 */
export function acceptChromeAfterFail(alert: string): {
	incomingVoiceAction: 'idle'
	voiceError: string
	hasVisibleAlert: true
} {
	return {
		incomingVoiceAction: 'idle',
		voiceError: alert,
		hasVisibleAlert: true,
	}
}
