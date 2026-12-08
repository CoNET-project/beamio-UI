/** Protected pre-connection callbacks and the current browser call. */
import type { V4Channel } from '../../vendor/conet-chat-sdk/dist/voice-v4.js'
import { knownVoiceV4Recipients, loadVoiceV4Recipients, matchingVoiceV4Recipients, rememberVoiceV4Recipients, voiceV4RawRecipientIds } from './voiceV4RecipientKeys'
import { acceptV4SchemaOk, controlV4SchemaOk, type V4Accept, type V4Control, type V4Offer } from './voiceV4Schema'
import { verifyAcceptV4 } from './voiceV4Verification'
import { createBrowserVoiceEphemeralV4 } from './voiceEphemeralV4'
import { nativeVoiceV4Bridge } from './nativeVoiceV4Bridge'
import { requestNativeVoiceBridge } from './nativeVoiceV4Handoff'
type Store=ReturnType<typeof createBrowserVoiceEphemeralV4>
type Current={offer:V4Offer;own:[V4Channel,V4Channel];store:Store;local:string;peer:string;generation:number;accept?:V4Accept}
let current:Current|null=null
let generation=0
export async function retainOutgoingV4(offer:V4Offer,store:Store,now=Date.now()):Promise<boolean>{
  return retain({offer,own:[offer.cv,offer.cV],store,local:offer.from,peer:offer.to,generation:++generation}, now)
}
export async function retainIncomingV4(offer:V4Offer,accept:V4Accept,store:Store):Promise<boolean>{
  return retain({offer,own:[accept.ev,accept.eV],store,local:accept.from,peer:offer.from,generation:++generation}, Date.now())
}
async function retain(call: Current, now: number): Promise<boolean> {
  current = call
  const remembered = await rememberVoiceV4Recipients(call.local, call.own, call.offer.expiresAt, now)
  if (current !== call) return false
  if (!remembered) current = null
  return remembered
}
export function forgetOutgoingV4(callId:string):void{
  if(current?.offer.callId===callId){current=null;generation++}
}
export const VOICE_V4_SIGNAL_AVAILABLE = 'beamio-voice-v4-signal-available'

export function publishBrowserV4Accept(accept: V4Accept): void {
  if (!current || current.offer.callId !== accept.callId || current.offer.sessionId !== accept.sessionId ||
      current.local !== accept.to || current.peer !== accept.from) return
  current.accept = accept
  window.dispatchEvent(new Event(VOICE_V4_SIGNAL_AVAILABLE))
}

export function pendingBrowserV4Accept(callId?: string, sessionId?: string): V4Accept | undefined {
  if (current?.offer.callId === callId && current?.offer.sessionId === sessionId) return current?.accept
}

/**
 * The offer this device retained for these handles, while this device is one of its two parties (J1017 / J1025 四: either
 * party verifies the peer's accept-to-active cancel against it). The caller keeps its outgoing offer; the callee keeps its
 * accepted incoming offer after the page forgets it at accept (chat.tsx), so a cancel from the caller still verifies.
 * Both handles must match. An offer retained for another call, or for a device that is neither party, is never returned.
 */
export function retainedV4OfferForCall(callId: string, sessionId: string): V4Offer | null {
  if (!current) return null
  const { offer, local, peer } = current
  const oneOfParties = (local === offer.from && peer === offer.to) || (local === offer.to && peer === offer.from)
  if (!oneOfParties) return null
  return offer.callId === callId && offer.sessionId === sessionId ? offer : null
}

type ProtectedV4Disposition = {kind:'chat' | 'retired' | 'rejected'} | {kind:'signal'; signal:V4Accept | V4Control}

export type ClassifyProtectedV4Options = {
  /** True when this callId/sessionId is already answered on this device (5A pre-connect gate). */
  isCallAnswered?: (callId: string, sessionId: string) => boolean
  /**
   * The account's own PGP key IDs (primary and subkeys). Without them, or when they cannot be read (undefined), an armor
   * addressed to no known key keeps the chat classification.
   */
  accountKeyIds?: () => Promise<ReadonlySet<string> | undefined>
}

const ZERO_KEY_ID = '0000000000000000'
const KEY_ID_HEX = /^[0-9a-f]{16}$/

/**
 * An armor addressed only to keys that are neither the account's nor retained is a temporary-key frame whose key is no
 * longer retained (for example a ringing, reject, timeout or end frame that arrives after its recipient record has lapsed). It is rejected here,
 * not stored as chat. Anything less certain keeps the chat classification: no account key set, an anonymous (wildcard)
 * recipient, a non-hex ID, or an ID that belongs to the account or to a retained key.
 */
async function isUnretainedTemporaryFrame(
  rawIds: readonly string[] | undefined, known: ReadonlyMap<string, number>, opts?: ClassifyProtectedV4Options,
): Promise<boolean> {
  if (!opts?.accountKeyIds || !rawIds?.length) return false
  if (!rawIds.every(id => KEY_ID_HEX.test(id) && id !== ZERO_KEY_ID)) return false
  let accountIds: ReadonlySet<string> | undefined
  try {
    accountIds = await opts.accountKeyIds()
  } catch {
    return false
  }
  if (!accountIds?.size) return false
  return rawIds.every(id => !accountIds.has(id) && !known.has(id))
}

const CONTROL_PRE_CONNECT_TYPES = new Set([
  'voice_call_ringing_v1',
  'voice_call_reject_v1',
  'voice_call_timeout_v1',
])

/** Match temporary PKESK metadata before trying any live call's private key. */
export async function classifyProtectedV4(
  armor: unknown, outerSigner: string | null, localAccount: string, now=Date.now(),
  opts?: ClassifyProtectedV4Options,
): Promise<ProtectedV4Disposition> {
  if (typeof armor !== 'string' || !armor.trimStart().startsWith('-----BEGIN PGP MESSAGE-----')) return {kind:'chat'}
  // One read of the PKESK recipient IDs serves the read-failure branch and every check below.
  const rawIds = await voiceV4RawRecipientIds(armor)
  const ids = (rawIds ?? []).filter(id => id !== ZERO_KEY_ID)
  let knownAtStart: ReadonlyMap<string, number> | undefined
  try {
    knownAtStart = await loadVoiceV4Recipients(localAccount, now)
  } catch {
    // A failed read cannot prove that a real OpenPGP body is ordinary chat.
    return {kind:ids.length ? 'rejected' : 'chat'}
  }
  if (knownAtStart && await isUnretainedTemporaryFrame(rawIds, knownAtStart, opts)) return {kind:'rejected'}
  if (!knownAtStart?.size) return {kind:'chat'}
  if (!ids.some(id => knownAtStart.has(id))) return {kind:'chat'}
  const knownDisposition = (): ProtectedV4Disposition => {
    const known = knownVoiceV4Recipients(localAccount, now)
    // A retired generation is acknowledged only within its original account scope.
    return known === knownAtStart && ids.some(id => known.has(id)) ? {kind:'retired'} : {kind:'rejected'}
  }
  const incoming = knownDisposition()
  if (incoming.kind === 'rejected') return incoming
  // The outer recovered address may arrive in EIP-55 checksum form (ethers.verifyMessage). The inner `from`/`to` are
  // lowercase by schema (voiceV4Schema address()), so the outer address is lowercased once here and compared as such.
  const outer = outerSigner ? outerSigner.toLowerCase() : null
  if (!outer) return {kind:'rejected'}

  const snapshot = current
  const native = !snapshot ? nativeVoiceV4Bridge.callerBinding() : null
  const owner = snapshot?.local ?? native?.eoa
  const offer = snapshot?.offer ?? native?.offer
  if (!offer || owner !== localAccount || now > offer.expiresAt) return incoming
  const own = snapshot?.own ?? [offer.cv, offer.cV]
  const matching = await matchingVoiceV4Recipients(own, ids)
  const stillCurrent = () => snapshot
    ? current === snapshot && snapshot.generation === generation
    : !!native && nativeVoiceV4Bridge.currentOffer(native.callId,native.sessionId,native.eoa,native.generation) === offer
  if (!stillCurrent() || matching.length === 0) return knownDisposition()
  if (matching.length !== 1 || outer !== (snapshot?.peer ?? offer.to)) return {kind:'rejected'}

  let text: string | undefined
  if (snapshot) {
    const {sid} = matching[0]
    if (!snapshot.store.has(sid)) return knownDisposition()
    const result = await snapshot.store.decryptInner({sid,armor}).catch(() => null)
    if (!stillCurrent() || !snapshot.store.has(sid)) return knownDisposition()
    if (result?.ok) text = result.plaintext
  } else if (native) {
    const ack = await requestNativeVoiceBridge('voiceV4DecryptInner',
      {callId:native.callId,sessionId:native.sessionId,eoa:native.eoa,generation:native.generation,armor},native.generation).catch(()=>null)
    if (!stillCurrent()) return knownDisposition()
    if (ack?.ok && ack.generation === native.generation && typeof ack.result?.plaintext === 'string') text = ack.result.plaintext
  }

  if (!text) return {kind:'rejected'}
  let raw: unknown
  try { raw = JSON.parse(text) } catch { return {kind:'rejected'} }
  if (acceptV4SchemaOk(raw,offer)) {
    const verified = localAccount === offer.from && raw.from === outer && await verifyAcceptV4(raw,offer,now)
    if (!stillCurrent()) return knownDisposition()
    if (verified) return {kind:'signal',signal:raw}
  } else if (controlV4SchemaOk(raw) && raw.from === outer && raw.to === localAccount &&
    raw.callId === offer.callId && raw.sessionId === offer.sessionId && now <= raw.expiresAt) {
    // 5A: same future-skew window as offer/accept (created ≤ now + 300s).
    if (raw.createdAt > now + 300_000) return {kind:'rejected'}
    // 5A: ringing / reject / timeout only while this call is still unanswered.
    if (CONTROL_PRE_CONNECT_TYPES.has(raw.type) && opts?.isCallAnswered?.(raw.callId, raw.sessionId) === true) {
      return {kind:'rejected'}
    }
    return {kind:'signal',signal:raw}
  }
  return {kind:'rejected'}
}
