/**
 * Shell accept relay gate (D556c item 3 / D559b §2.3): before the shell forwards a verified
 * voice_call_accept_v1 to nativeVoiceV4Bridge.acceptReceived, the caller's PWA runs
 * acceptRelaysAreInfrastructure. On failure it must not forward: send one F7 frame via
 * sendPreconnectCancelOnce({shell:true,f7:true}), then end the local call as connection_lost.
 * No new shell↔PWA interface.
 */
import { acceptRelaysAreInfrastructure } from './voiceV4RelayCheck'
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
 * Returns 'blocked' after attempting one F7 send and always ending the local call as connection_lost.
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
	/** Test seam; production omits and uses the default table check. */
	isInfra?: (armor: string) => Promise<boolean>
}): Promise<ShellAcceptRelayGateResult> {
	const ok = args.isInfra
		? await acceptRelaysAreInfrastructure(args.accept, args.isInfra)
		: await acceptRelaysAreInfrastructure(args.accept)
	if (ok) return 'forward'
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
