/**
 * Pre-connect cancel (Chat call protocol §5A): the caller's decision to send, the send itself, and the callee's
 * cancel filter while an accept is in flight. Extracted from chat.tsx so each rule is testable without rendering the page.
 *
 * The send and the peer-material lookup are passed in by the page (no import of the chat service here), so this module is
 * not an entry point to the chat page (identityEntryGuard). The fixes are described at each function.
 * Nothing else changes: no bridge command, field, reply code, event, storage key, screen or copy is added.
 */
import { browserVoiceAccessGeneration } from '@/services/browserVoiceAccess'
import { ethers } from 'ethers'
import { shellPublicEoaOrEmpty } from './nativeIdentityPublic'
import {
	claimPreconnectCancelSend,
	makeF7EndSignal,
	makePreconnectCancelSignal,
	releasePreconnectCancelSend,
	sameCallId,
} from '@/utils/voiceCallSession'

export type PreconnectCancelOffer = { callId?: string; sessionId?: string; to?: string; expiresAt?: number }
export type PreconnectCancelChats = Array<{ address?: string; chatData?: { publicArmored?: string; routersArmoreds?: string; verifiedFingerprint?: string } }> | undefined
export type PreconnectCancelCallRow = { callId?: string; sessionId?: string; direction?: string }

/** The browser end that reaches the caller's end path (chat.tsx closeBrowserViewRef). */
export type PreconnectCancelBrowserEnd = { cause?: string; notifyPeer?: boolean; status?: string }

/** The page's peer-material lookup (chat.tsx passes resolvePeerVoiceMaterialAsync). */
export type PreconnectCancelResolvePeer = (
	chats: PreconnectCancelChats,
	peerAddress: string,
	privateKey: string,
	opts?: { hostSigned?: boolean },
) => Promise<{ peerPgp: string; peerRoute: string }>

/** The page's send (chat.tsx passes sendMessage). */
export type PreconnectCancelSend<N> = (
	pgpPublic: string,
	text: string,
	privateKeyArmor: string,
	entryNodes: N,
	opts: { beamioNoPush?: boolean; pageDirect?: boolean; recipientRouteArmored?: string },
) => Promise<boolean>

/**
 * Whether the caller's end path sends the cancel (chat.tsx endVoiceCall).
 * A browser end is not excluded outright. A page hang-up that notifies the peer, or a ring timeout
 * (status timed_out), sends. A connection loss before active sends too, as the shell path does.
 * Account change and other local detaches (no notify, no status) still send nothing.
 */
export function preconnectCancelDue(input: {
	browserEnd?: PreconnectCancelBrowserEnd | null
	proto?: number
	wasConnected: boolean
	notifyPeer: boolean
	requestedStatus?: string
}): boolean {
	if (input.proto !== 4 || input.wasConnected) return false
	if (input.browserEnd) {
		// J1017 failSetup: a browser setup failure before active notifies the peer. wasConnected above keeps active calls out.
		if (input.browserEnd.cause === 'voice_accept_or_relay_failed') return true
		// A connection loss before active, including voice_temp_reused ending the setup as connection_lost, notifies the peer,
		// as the shell path does (preconnectCancelTerminalDecision). wasConnected above is the voiceV4Active judgment
		// (browserEnd.wasActive), so active calls stay out. An unannounced relay still sends nothing.
		if (input.browserEnd.cause === 'connection_lost') return true
		return input.browserEnd.cause === 'local_hangup'
			&& (input.browserEnd.notifyPeer === true || input.browserEnd.status === 'timed_out')
	}
	return input.notifyPeer || input.requestedStatus === 'timed_out'
}

/**
 * The browser caller's cancel for a hang-up or ring timeout before the answer. chat.tsx calls this before the browser
 * early return, which would otherwise skip the pre-connect cancel on the hang-up path. Same judgment (preconnectCancelDue
 * with no browser end) and the same once-per-call send. A thrown send resolves to false; the claim is freed in that case.
 */
export async function sendBrowserPreAnswerCancel<N>(args: {
	offer: (PreconnectCancelOffer & { proto?: number }) | null | undefined
	toAddress: string
	proto?: number
	wasConnected: boolean
	notifyPeer: boolean
	requestedStatus?: string
	privateKey: string
	chats: PreconnectCancelChats
	nodes: N
	callRows: ReadonlyArray<PreconnectCancelCallRow> | null
	shell: boolean
	send: PreconnectCancelSend<N>
	resolvePeer: PreconnectCancelResolvePeer
}): Promise<boolean> {
	const offer = args.offer
	if (!offer) return false
	if (!preconnectCancelDue({ browserEnd: undefined, proto: args.proto, wasConnected: args.wasConnected, notifyPeer: args.notifyPeer, requestedStatus: args.requestedStatus })) return false
	try {
		return await sendPreconnectCancelOnce({
			offer: { ...offer, to: args.toAddress }, privateKey: args.privateKey, chats: args.chats, nodes: args.nodes,
			callRows: args.callRows, shell: args.shell, send: args.send, resolvePeer: args.resolvePeer,
		})
	} catch {
		return false
	}
}

/**
 * Sends one plaintext voice_end_v1 for an unanswered call the caller placed, once per call and session.
 * Fixed:
 * - the peer's route from the same material as the dial is passed as recipientRouteArmored (no cached-table dependency);
 * - a shell with no page key sends with the host's public address and host signing (no page key needed);
 * - a failed send (false, or a thrown error) releases the claim so a later hang-up may send again.
 * Returns whether the send was accepted.
 */
export async function sendPreconnectCancelOnce<N>(args: {
	offer: PreconnectCancelOffer
	privateKey: string
	chats: PreconnectCancelChats
	nodes: N
	callRows: ReadonlyArray<PreconnectCancelCallRow> | null
	shell: boolean
	send: PreconnectCancelSend<N>
	resolvePeer: PreconnectCancelResolvePeer
	/** F7 (relay key check failed): the frame lives 15 minutes from its own createdAt instead of taking the offer's expiresAt. */
	f7?: boolean
}): Promise<boolean> {
	const { offer, privateKey, chats, nodes, callRows, shell, send, resolvePeer } = args
	if (!privateKey && !shell) return false
	const callId = String(offer.callId || '').trim()
	const sessionId = String(offer.sessionId || '').trim()
	const peer = String(offer.to || '').trim()
	const expiresAt = Number(offer.expiresAt)
	if (!callId || !sessionId || !peer || !Number.isFinite(expiresAt) || expiresAt <= 0) return false
	// A call this account did not place (no outgoing row) is never cancelled, unless the caller is already known.
	if (callRows && !callRows.some(row => sameCallId(row.callId, callId) && sameCallId(row.sessionId, sessionId) && row.direction === 'outgoing')) return false
	const from = shell ? shellPublicEoaOrEmpty() : new ethers.Wallet(privateKey).address
	if (!from) return false
	if (!claimPreconnectCancelSend(callId, sessionId)) return false
	const accessGeneration = browserVoiceAccessGeneration()
	let sent = false
	try {
		const { peerPgp, peerRoute } = await resolvePeer(chats, peer, privateKey, { hostSigned: shell && !privateKey })
		// J1025 二: only to the relay the peer has announced. No announced relay means no send, never a guessed address.
		if (peerPgp && peerRoute && (shell || accessGeneration === browserVoiceAccessGeneration())) {
			const signal = args.f7 ? makeF7EndSignal({ callId, sessionId, from, to: peer }) : makePreconnectCancelSignal({ callId, sessionId, from, to: peer, expiresAt })
			sent = await send(peerPgp, JSON.stringify(signal), privateKey, nodes, {
				beamioNoPush: true,
				pageDirect: true,
				recipientRouteArmored: peerRoute,
			})
		}
	} catch (error) {
		releasePreconnectCancelSend(callId, sessionId)
		throw error
	}
	if (!sent) releasePreconnectCancelSend(callId, sessionId)
	return sent
}

/**
 * Whether a pre-connect cancel for `detail` ends the current call state (chat.tsx onIncomingCancelled).
 * Ringing: as before, the cancel applies (endVoiceCall itself closes only the call it names).
 * Accepting: fixed: only the call being accepted, by both ids, is affected. A cancel of another call leaves it alone.
 * Connected (J1025 一): an accepted call that is not active yet is affected by the cancel of that same call only.
 * The page passes `connected` only for an accepted call before active; an active call is never passed here.
 * Dialing (J1017 Q2c): the caller's own browser dial that its accept has not reached yet (ringing, not answered, not active).
 * The callee sends its cancel only after it accepted, so that cancel of the same call ends this dial, not the 60 s clock.
 */
export function incomingCancelApplies(
	state: {
		ringing: boolean
		accepting: boolean
		acceptingIds: { callId: string; sessionId: string } | null
		connected?: { callId: string; sessionId: string } | null
		dialing?: { callId: string; sessionId: string } | null
	},
	detail: { callId: string; sessionId: string },
): boolean {
	if (state.ringing) return true
	const sameCall = (ids: { callId: string; sessionId: string } | null | undefined) =>
		!!ids && sameCallId(ids.callId, detail.callId) && sameCallId(ids.sessionId, detail.sessionId)
	if (state.accepting && sameCall(state.acceptingIds)) return true
	if (sameCall(state.dialing)) return true
	return sameCall(state.connected)
}

/**
 * Whether the chat page's shell active key (`eoa:callId:sessionId:generation`, chat.tsx nativeV4ActiveAppliedRef, set when the
 * native host reports active) belongs to these handles (J1017 / J1025 一). Both handles must match. The key is not reset when
 * the call ends, so the page's end decision still sees a call that was active. The answered row is not the active signal:
 * it is set at accept, before active.
 */
export function nativeV4ActiveKeyIsCall(key: string, callId: unknown, sessionId: unknown): boolean {
	const parts = String(key || '').split(':')
	if (parts.length !== 4 || !callId || !sessionId) return false
	return sameCallId(parts[1], callId) && sameCallId(parts[2], sessionId)
}

/**
 * The page's pre-active end decision on the shell's terminal event (chat.tsx onTerminal; J1017 ih (b), B6 §7).
 * Sends the pre-connect cancel (voice_end_v1) for a local hang-up or a connection loss before active (Android connection_lost, J1127 pc1), and for a setup failure
 * (voice_accept_or_relay_failed, which the active key does not limit). Nothing is sent for any other cause, for a terminal
 * that is not this V4 call, or for any cause after active (the active key names the call).
 * callerKnown is the page's answered state (J1127 2b): an accepted callee is known to be the callee, so its incoming row does not filter the cancel.
 */
export function preconnectCancelTerminalDecision(input: {
	cause: string
	sameCall: boolean
	activeKeyIsCall: boolean
	answered?: boolean
}): { send: boolean; callerKnown: boolean } {
	const callerKnown = input.answered === true
	if (!input.sameCall) return { send: false, callerKnown }
	if (input.cause === 'voice_accept_or_relay_failed') return { send: true, callerKnown }
	if (input.activeKeyIsCall) return { send: false, callerKnown }
	return { send: input.cause === 'local_hangup' || input.cause === 'connection_lost', callerKnown }
}

/**
 * The app layer's pre-connect cancel for a call the chat page does not hold (App voiceV4Terminal). Used only when
 * this device is the answering side and the accept has been sent, and the chat page has not decided on the call.
 * The rules before the shared decision: a page-held call is left to the page; the offer must be V4 and addressed to
 * this account; an accept that has not started is not this layer's to end. Everything else is preconnectCancelTerminalDecision
 * with sameCall true and answered true. The peer is the caller (offer.from); the caller side is never handled here.
 */
export function appPreconnectCancelDecision(input: {
	pageHeld: boolean
	cause: string
	offer: { proto?: number; from?: string; to?: string } | null
	activeBeforeTerminal: boolean
	answerStarted: boolean
	localAddress: string
}): { send: boolean; peer: string } {
	const none = { send: false, peer: '' }
	if (input.pageHeld || !input.answerStarted) return none
	const offer = input.offer
	if (!offer || offer.proto !== 4) return none
	const local = String(input.localAddress || '').trim().toLowerCase()
	const to = String(offer.to || '').trim().toLowerCase()
	const peer = String(offer.from || '').trim()
	if (!local || to !== local || !peer) return none
	const decision = preconnectCancelTerminalDecision({
		cause: input.cause,
		sameCall: true,
		activeKeyIsCall: input.activeBeforeTerminal,
		answered: true,
	})
	return decision.send ? { send: true, peer } : none
}
