/** V4 signature verification lives behind the strict wire guard. */
import { verifyMessage } from 'ethers'
import { readKey } from 'openpgp'
import { acceptV4Text, chansDigest, offerV4Text, payDigest } from '../../vendor/conet-chat-sdk/dist/voice-v4.js'
import { voicePayText, voiceAuthText } from '../../vendor/conet-chat-sdk/dist/voice-v3.js'
import { acceptV4SchemaOk, offerV4SchemaOk, type V4Accept, type V4Offer } from './voiceV4Schema'

const recovered = (text: string, signature: string, want: string): boolean => {
  try { return verifyMessage(text, signature).toLowerCase() === want } catch { return false }
}
const channelValid = async (ch: V4Offer['cv'], label: 'cv'|'cV'|'ev'|'eV', owner: string, offer: V4Offer, now: number): Promise<boolean> => {
  if (ch.auth.from !== owner || ch.auth.validUntil < now || ch.auth.validUntil > offer.expiresAt) return false
  if (!recovered(voiceAuthText({callId:offer.callId,sessionId:offer.sessionId,channel:label,temp:ch.temp,tempPgpFpr:ch.tempPgpFpr,from:owner,validUntil:ch.auth.validUntil}),ch.auth.sig,owner)) return false
  if (!ch.tempPgpArmor) return ch.tempPgpFpr === ''
  try { return (await readKey({armoredKey:ch.tempPgpArmor})).getFingerprint() === ch.tempPgpFpr } catch { return false }
}
export async function verifyOfferV4(raw: unknown, localEoa: string, now = Date.now()): Promise<boolean> {
  if (!offerV4SchemaOk(raw) || raw.to !== localEoa.toLowerCase() || raw.expiresAt < now || raw.createdAt > now + 300_000) return false
  const digest = chansDigest(['cv','cV'],[raw.cv,raw.cV])
  if (!recovered(offerV4Text({...raw,chansDigest:digest}),raw.sig,raw.from)) return false
  return await channelValid(raw.cv,'cv',raw.from,raw,now) && await channelValid(raw.cV,'cV',raw.from,raw,now)
}
export async function verifyAcceptV4(raw: unknown, offer: V4Offer, now = Date.now()): Promise<boolean> {
  if (!offerV4SchemaOk(offer) || !acceptV4SchemaOk(raw,offer) || raw.createdAt > now + 300_000 || now > raw.expiresAt) return false
  if (!await verifyOfferV4(offer,offer.to,Math.min(now,offer.expiresAt))) return false
  const pays = [raw.cv_pay,raw.cV_pay,raw.ev_pay,raw.eV_pay]
  for (const p of pays) {
    if (p.notAfter < Math.floor(now / 1000) || !recovered(voicePayText(p.temp,p.notAfter,p.maxBytes,p.maxSeconds),p.sig,raw.from)) return false
  }
  if (!await channelValid(raw.ev,'ev',raw.from,offer,now) || !await channelValid(raw.eV,'eV',raw.from,offer,now)) return false
  const text = acceptV4Text({...raw,offerSig:offer.sig,chansDigest:chansDigest(['ev','eV'],[raw.ev,raw.eV]),payDigest:payDigest(pays)})
  return recovered(text,raw.sig,raw.from)
}
export const verifiedV4Offer = async (v: unknown, eoa: string, now = Date.now()): Promise<V4Offer | null> => await verifyOfferV4(v,eoa,now) ? v as V4Offer : null
export const verifiedV4Accept = async (v: unknown, offer: V4Offer, now = Date.now()): Promise<V4Accept | null> => await verifyAcceptV4(v,offer,now) ? v as V4Accept : null
