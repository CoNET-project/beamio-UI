import type { TrustedRoute } from '@/utils/recipientPublicKey'

export type IncomingVoiceOfferGateResult =
	| { kind: 'busy'; trust?: Extract<TrustedRoute, { ok: true }> }
	| { kind: 'settled' }
	| { kind: 'unconfirmed' }
	| { kind: 'key_mismatch' }
	| { kind: 'relay_failed'; trust: Extract<TrustedRoute, { ok: true }> }
	| { kind: 'ring'; trust: Extract<TrustedRoute, { ok: true }> }

/**
 * Runs the post-busy caller-key and relay checks without tying their caller to
 * the inbound message queue. The caller supplies fresh state readers so a
 * cancel/end or another active call during either async check wins.
 */
export async function checkIncomingVoiceOffer(args: {
	busyAtAdmission: boolean
	isSettled: () => boolean
	isBusyNow: () => boolean
	resolveKey: () => Promise<TrustedRoute>
	checkRelays: (trust: Extract<TrustedRoute, { ok: true }>) => Promise<boolean>
}): Promise<IncomingVoiceOfferGateResult> {
	if (args.busyAtAdmission) return { kind: 'busy' }

	let trust: TrustedRoute
	try {
		trust = await args.resolveKey()
	} catch {
		return args.isSettled() ? { kind: 'settled' } : { kind: 'unconfirmed' }
	}
	if (!trust) return args.isSettled() ? { kind: 'settled' } : { kind: 'unconfirmed' }
	if (!trust.ok) {
		if (args.isSettled()) return { kind: 'settled' }
		if (args.isBusyNow()) return { kind: 'busy' }
		return trust.code === 'route_unconfirmed' || trust.code === 'network_error'
			? { kind: 'unconfirmed' }
			: { kind: 'key_mismatch' }
	}
	if (args.isSettled()) return { kind: 'settled' }
	if (args.isBusyNow()) return { kind: 'busy', trust }

	let relayOk = false
	try {
		relayOk = await args.checkRelays(trust)
	} catch {
		relayOk = false
	}
	if (args.isSettled()) return { kind: 'settled' }
	if (args.isBusyNow()) return { kind: 'busy', trust }
	return relayOk ? { kind: 'ring', trust } : { kind: 'relay_failed', trust }
}
