/**
 * Shell accept relay gate (D556c item 3 / D559b §2.3): before the shell forwards a verified
 * voice_call_accept_v1 to nativeVoiceV4Bridge.acceptReceived, the caller's PWA runs
 * classifyAcceptRelays. On infrastructure failure it must not forward: send one F7 frame via
 * sendPreconnectCancelOnce({shell:true,f7:true}), then end the local call as connection_lost.
 * Closed-set failures (missing relayArmor) block silently — no F7, no connection_lost end.
 * No new shell↔PWA interface.
 */
import { classifyAcceptRelays, type RelayMailboxExclude } from './voiceV4RelayCheck'
import {
	sendPreconnectCancelOnce,
	type PreconnectCancelCallRow,
	type PreconnectCancelChats,
	type PreconnectCancelOffer,
	type PreconnectCancelResolvePeer,
	type PreconnectCancelSend,
} from './preconnectCancelSend'

export type ShellAcceptRelayGateResult = 'forward' | 'blocked'

export type ShellAcceptForRelayGate = { ev: { relayArmor?: unknown }; eV: { relayArmor?: unknown } }

/**
 * Returns 'forward' when both accept relay keys pass the infrastructure check.
 * Returns 'blocked' after attempting one F7 send and ending the local call as connection_lost
 * when the check is an infrastructure failure. Closed-set failures return 'blocked' with no F7.
 */
export async function gateShellAcceptRelaysBeforeForward<N>(args: {
	accept: ShellAcceptForRelayGate
	offer: PreconnectCancelOffer
	privateKey: string
	chats: PreconnectCancelChats
	nodes: N
	callRows: ReadonlyArray<PreconnectCancelCallRow> | null
	send: PreconnectCancelSend<N>
	resolvePeer: PreconnectCancelResolvePeer
	endLocalAsConnectionLost: () => void
	/** Re-check the accepted call binding after the async relay lookup, before F7 or forwarding. */
	isStillBound?: () => boolean
	/** Authenticated own and peer mailbox route armors excluded from valid relays. */
	mailboxes?: RelayMailboxExclude
	/** Test seam; production omits and uses the default table check. */
	isInfra?: (armor: string) => Promise<boolean>
}): Promise<ShellAcceptRelayGateResult> {
	const peerMailboxArmor = args.mailboxes?.peerMailboxArmor !== undefined
		? args.mailboxes.peerMailboxArmor
		: args.offer.to
			? await args.resolvePeer(args.chats, args.offer.to, args.privateKey, { hostSigned: !args.privateKey })
				.then(m => m.peerRoute, () => '')
			: ''
	const mailboxes: RelayMailboxExclude | undefined =
		args.mailboxes?.ownMailboxArmor || peerMailboxArmor
			? { ownMailboxArmor: args.mailboxes?.ownMailboxArmor, peerMailboxArmor }
			: undefined
	const outcome = await classifyAcceptRelays(args.accept, args.isInfra, mailboxes)
	if (args.isStillBound && !args.isStillBound()) return 'blocked'
	if (outcome === 'ok') return 'forward'
	// Missing / non-PGP relayArmor: closed-set silent drop (continuation 6(b)). Do not F7 or end as connection_lost.
	if (outcome === 'closed_set') return 'blocked'
	try {
		await sendPreconnectCancelOnce({
			offer: args.offer,
			privateKey: args.privateKey,
			chats: args.chats,
			nodes: args.nodes,
			callRows: args.callRows,
			shell: true,
			f7: true,
			send: args.send,
			resolvePeer: args.resolvePeer,
		})
	} catch {
		/* F7 is best-effort; local end still proceeds. */
	}
	args.endLocalAsConnectionLost()
	return 'blocked'
}
