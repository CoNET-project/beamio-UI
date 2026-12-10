/**
 * Relay public key check wiring (B6 §3 R3-P2, A1-1, F7). The announced relayArmor of every channel must be the PGP public key of an
 * infrastructure node registered on chain (the browser's local table of that registry; a miss refreshes once, waiting at most
 * 8 seconds, inside relayArmorIsInfrastructureNode). Nothing here defines a protocol value: it only joins the existing check to the
 * offer and accept flows.
 */
import { relayArmorIsInfrastructureNode } from './infraNodeTable'

export type RelayKeyCheck = (armor: string) => Promise<boolean>

type Armored = { relayArmor?: unknown }

const checkAll = async (channels: Armored[], isInfra: RelayKeyCheck): Promise<boolean> => {
  const armors = channels.map(channel => channel?.relayArmor)
  if (armors.some(armor => typeof armor !== 'string' || !armor)) return false
  try {
    return (await Promise.all((armors as string[]).map(armor => isInfra(armor)))).every(Boolean)
  } catch {
    return false
  }
}

/** The callee's check of an offer: both cv and cV relay keys. */
export const offerRelaysAreInfrastructure = (offer: { cv: Armored; cV: Armored }, isInfra: RelayKeyCheck = relayArmorIsInfrastructureNode): Promise<boolean> =>
  checkAll([offer.cv, offer.cV], isInfra)

/** The caller's check of an accept: both ev and eV relay keys. */
export const acceptRelaysAreInfrastructure = (accept: { ev: Armored; eV: Armored }, isInfra: RelayKeyCheck = relayArmorIsInfrastructureNode): Promise<boolean> =>
  checkAll([accept.ev, accept.eV], isInfra)

/**
 * A1-1: when an offer's relay keys fail the check, the callee does not ring and answers with the existing `declined` (the page's
 * declineIncomingVoiceOffer, which de-duplicates by callId and does not push). Returns true when the offer was refused here.
 */
export async function declineWhenRelayCheckFails(
  offer: { cv: Armored; cV: Armored },
  decline: (reason: 'declined') => unknown,
  isInfra: RelayKeyCheck = relayArmorIsInfrastructureNode,
): Promise<boolean> {
  if (await offerRelaysAreInfrastructure(offer, isInfra)) return false
  try { await decline('declined') } catch { /* the refusal stands even when the reply could not be sent */ }
  return true
}
