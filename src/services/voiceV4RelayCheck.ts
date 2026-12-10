/**
 * Relay public key check wiring (B6 §3 R3-P2, A1-1, F7). The announced relayArmor of every channel must be the PGP public key of an
 * infrastructure node registered on chain (the browser's local table of that registry; a miss refreshes once, waiting at most
 * 8 seconds, inside relayArmorIsInfrastructureNode). Nothing here defines a protocol value: it only joins the existing check to the
 * offer and accept flows.
 *
 * Closed-set failures (missing relayArmor, empty string, or not a PGP public-key armor) are not infrastructure failures:
 * they belong to the schema / verify* layer (silent drop). This module must not turn them into declined or F7.
 */
import { relayArmorIsInfrastructureNode } from './infraNodeTable'

export type RelayKeyCheck = (armor: string) => Promise<boolean>

/** ok = all armors present, PGP-shaped, and infrastructure; infra_fail = check failed; closed_set = missing / not PGP-shaped. */
export type RelayArmorCheckOutcome = 'ok' | 'infra_fail' | 'closed_set'

type Armored = { relayArmor?: unknown }

const pgpShapedRelayArmor = (armor: unknown): armor is string =>
	typeof armor === 'string' && armor.includes('-----BEGIN PGP PUBLIC KEY BLOCK-----')

const classifyChannels = async (channels: Armored[], isInfra: RelayKeyCheck): Promise<RelayArmorCheckOutcome> => {
	const armors = channels.map(channel => channel?.relayArmor)
	// B6 §3 / continuation 6(b): missing or non-PGP is closed-set — silent drop upstream; never declined / F7 here.
	if (armors.some(armor => !pgpShapedRelayArmor(armor))) return 'closed_set'
	const pgpArmors = armors as string[]
	try {
		return (await Promise.all(pgpArmors.map(armor => isInfra(armor)))).every(Boolean) ? 'ok' : 'infra_fail'
	} catch {
		return 'infra_fail'
	}
}

/** The callee's classification of an offer's cv / cV relay keys. */
export const classifyOfferRelays = (
	offer: { cv: Armored; cV: Armored },
	isInfra: RelayKeyCheck = relayArmorIsInfrastructureNode,
): Promise<RelayArmorCheckOutcome> => classifyChannels([offer.cv, offer.cV], isInfra)

/** The caller's classification of an accept's ev / eV relay keys. */
export const classifyAcceptRelays = (
	accept: { ev: Armored; eV: Armored },
	isInfra: RelayKeyCheck = relayArmorIsInfrastructureNode,
): Promise<RelayArmorCheckOutcome> => classifyChannels([accept.ev, accept.eV], isInfra)

/** The callee's check of an offer: both cv and cV relay keys. */
export const offerRelaysAreInfrastructure = async (
	offer: { cv: Armored; cV: Armored },
	isInfra: RelayKeyCheck = relayArmorIsInfrastructureNode,
): Promise<boolean> => (await classifyOfferRelays(offer, isInfra)) === 'ok'

/** The caller's check of an accept: both ev and eV relay keys. */
export const acceptRelaysAreInfrastructure = async (
	accept: { ev: Armored; eV: Armored },
	isInfra: RelayKeyCheck = relayArmorIsInfrastructureNode,
): Promise<boolean> => (await classifyAcceptRelays(accept, isInfra)) === 'ok'

/**
 * A1-1: when an offer's relay keys fail the infrastructure check, the callee does not ring and answers with the existing `declined`
 * (the page's declineIncomingVoiceOffer, which de-duplicates by callId and does not push). Returns true when the offer was refused
 * here. Closed-set failures (missing relayArmor) return false without declining — verifyOfferV4 / schema must have dropped them.
 */
export async function declineWhenRelayCheckFails(
	offer: { cv: Armored; cV: Armored },
	decline: (reason: 'declined') => unknown,
	isInfra: RelayKeyCheck = relayArmorIsInfrastructureNode,
): Promise<boolean> {
	const outcome = await classifyOfferRelays(offer, isInfra)
	if (outcome !== 'infra_fail') return false
	try { await decline('declined') } catch { /* the refusal stands even when the reply could not be sent */ }
	return true
}
