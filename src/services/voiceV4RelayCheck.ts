/**
 * Relay public key check wiring (B6 §3 R3-P2, A1-1, F7). The announced relayArmor of every channel must be the PGP public key of an
 * infrastructure node registered on chain (the browser's local table of that registry; a miss refreshes once, waiting at most
 * 8 seconds, inside relayArmorIsInfrastructureNode). Nothing here defines a protocol value: it only joins the existing check to the
 * offer and accept flows.
 *
 * Closed-set failures: missing relayArmor or non-string. Format-invalid string content (not PGP, private block, multi-key, oversize,
 * mailbox match, not in table) is infrastructure failure → declined / F7 / `relay_key_check_failed`.
 */
import { relayArmorIsInfrastructureNode } from './infraNodeTable'

export type RelayKeyCheck = (armor: string) => Promise<boolean>

/** ok = all armors present and infrastructure; infra_fail = check failed; closed_set = missing / non-string. */
export type RelayArmorCheckOutcome = 'ok' | 'infra_fail' | 'closed_set'

type Armored = { relayArmor?: unknown }

export type RelayMailboxExclude = {
	/** Own mailbox route public-key armor (excluded from valid relays). */
	ownMailboxArmor?: string | null
	/** Peer mailbox route public-key armor (excluded from valid relays). */
	peerMailboxArmor?: string | null
}

const isRelayArmorString = (armor: unknown): armor is string => typeof armor === 'string'

/** True when relayArmor is byte-identical to a mailbox armor, or shares its encryption keyID. */
const matchesMailboxArmor = async (relayArmor: string, mailboxArmor: string): Promise<boolean> => {
	if (relayArmor === mailboxArmor) return true
	try {
		const { validateRelayArmorFormat } = await import('./infraNodeTable')
		const [relayId, mailboxId] = await Promise.all([
			validateRelayArmorFormat(relayArmor),
			validateRelayArmorFormat(mailboxArmor),
		])
		if (!relayId || !mailboxId) return false
		return relayId.keyId === mailboxId.keyId
			|| relayId.primaryFingerprint === mailboxId.primaryFingerprint
			|| relayId.encSubkeyFingerprint === mailboxId.encSubkeyFingerprint
	} catch {
		return false
	}
}

const classifyChannels = async (
	channels: Armored[],
	isInfra: RelayKeyCheck,
	mailboxes?: RelayMailboxExclude,
): Promise<RelayArmorCheckOutcome> => {
	const armors = channels.map(channel => channel?.relayArmor)
	// Missing key or non-string → closed-set silent drop. Any string content goes to infra check.
	if (armors.some(armor => !isRelayArmorString(armor))) return 'closed_set'
	const pgpArmors = armors as string[]
	const exclude = [mailboxes?.ownMailboxArmor, mailboxes?.peerMailboxArmor]
		.filter((v): v is string => typeof v === 'string' && v.length > 0)
	try {
		const results = await Promise.all(pgpArmors.map(async armor => {
			for (const mailbox of exclude) {
				if (await matchesMailboxArmor(armor, mailbox)) return false
			}
			return isInfra(armor)
		}))
		return results.every(Boolean) ? 'ok' : 'infra_fail'
	} catch {
		return 'infra_fail'
	}
}

/** The callee's classification of an offer's cv / cV relay keys. */
export const classifyOfferRelays = (
	offer: { cv: Armored; cV: Armored },
	isInfra: RelayKeyCheck = relayArmorIsInfrastructureNode,
	mailboxes?: RelayMailboxExclude,
): Promise<RelayArmorCheckOutcome> => classifyChannels([offer.cv, offer.cV], isInfra, mailboxes)

/** The caller's classification of an accept's ev / eV relay keys. */
export const classifyAcceptRelays = (
	accept: { ev: Armored; eV: Armored },
	isInfra: RelayKeyCheck = relayArmorIsInfrastructureNode,
	mailboxes?: RelayMailboxExclude,
): Promise<RelayArmorCheckOutcome> => classifyChannels([accept.ev, accept.eV], isInfra, mailboxes)

/** The callee's check of an offer: both cv and cV relay keys. */
export const offerRelaysAreInfrastructure = async (
	offer: { cv: Armored; cV: Armored },
	isInfra: RelayKeyCheck = relayArmorIsInfrastructureNode,
	mailboxes?: RelayMailboxExclude,
): Promise<boolean> => (await classifyOfferRelays(offer, isInfra, mailboxes)) === 'ok'

/** The caller's check of an accept: both ev and eV relay keys. */
export const acceptRelaysAreInfrastructure = async (
	accept: { ev: Armored; eV: Armored },
	isInfra: RelayKeyCheck = relayArmorIsInfrastructureNode,
	mailboxes?: RelayMailboxExclude,
): Promise<boolean> => (await classifyAcceptRelays(accept, isInfra, mailboxes)) === 'ok'

/**
 * A1-1: when an offer's relay keys fail the infrastructure check, the callee does not ring and answers with the existing `declined`
 * (the page's declineIncomingVoiceOffer, which de-duplicates by callId and does not push). Returns true when the offer was refused
 * here. Closed-set failures (missing relayArmor) return false without declining — verifyOfferV4 / schema must have dropped them.
 */
export async function declineWhenRelayCheckFails(
	offer: { cv: Armored; cV: Armored },
	decline: (reason: 'declined') => unknown,
	isInfra: RelayKeyCheck = relayArmorIsInfrastructureNode,
	mailboxes?: RelayMailboxExclude,
): Promise<boolean> {
	const outcome = await classifyOfferRelays(offer, isInfra, mailboxes)
	if (outcome !== 'infra_fail') return false
	try { await decline('declined') } catch { /* the refusal stands even when the reply could not be sent */ }
	return true
}

/** Public failure token for format / table / mailbox misses after a verified frame. */
export const RELAY_KEY_CHECK_FAILED = 'relay_key_check_failed' as const
