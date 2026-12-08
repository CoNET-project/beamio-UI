/** Frozen Voice V4 wire guards. Validate types and closed key sets before signatures. */
import type { V4Channel, V4Pay } from '../../vendor/conet-chat-sdk/src/voice-v4'

export type V4Offer = { type: 'voice_call_offer_v1'; proto: 4; callId: string; sessionId: string; from: string; to: string; codec: string; createdAt: number; expiresAt: number; timestamp: number; cv: V4Channel; cV: V4Channel; sig: string }
export type V4Accept = { type: 'voice_call_accept_v1'; proto: 4; callId: string; sessionId: string; from: string; to: string; createdAt: number; expiresAt: number; ev: V4Channel; eV: V4Channel; cv_pay: V4Pay; cV_pay: V4Pay; ev_pay: V4Pay; eV_pay: V4Pay; sig: string }
export type V4Control = { type: 'voice_call_ringing_v1' | 'voice_call_reject_v1' | 'voice_call_timeout_v1' | 'voice_end_v1'; proto: 4; callId: string; sessionId: string; from: string; to: string; createdAt: number; expiresAt: number; timestamp: number; reason?: 'declined' | 'busy' | 'timeout' }
const offerKeys = ['type','proto','callId','sessionId','from','to','codec','createdAt','expiresAt','timestamp','cv','cV','sig']
const acceptKeys = ['type','proto','callId','sessionId','from','to','createdAt','expiresAt','ev','eV','cv_pay','cV_pay','ev_pay','eV_pay','sig']
const channelKeys = ['sid','key','wk','temp','tempPgpFpr','tempPgpArmor','auth']
// B6: accept ev/eV carry the callee's receiving relay; offer cv/cV never do.
const acceptChannelKeys = [...channelKeys, 'relay']
const relayLabel = (v: unknown): v is string => typeof v === 'string' && /^[A-Z0-9](?:[A-Z0-9-]{0,61}[A-Z0-9])?$/.test(v)
const payKeys = ['role','temp','notAfter','maxBytes','maxSeconds','sig']
const controlKeys = ['type','proto','callId','sessionId','from','to','createdAt','expiresAt','timestamp']
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const withinSignalLimit = (v: unknown): boolean => { try { const s = JSON.stringify(v); return (typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(s).length : Buffer.byteLength(s, 'utf8')) <= 16_384 } catch { return false } }
const keys = (v: unknown, allowed: string[], required = allowed): v is Record<string, unknown> => object(v) && Object.keys(v).every(k => allowed.includes(k)) && required.every(k => Object.prototype.hasOwnProperty.call(v,k))
const id = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v)
const address = (v: unknown): v is string => typeof v === 'string' && /^0x[0-9a-f]{40}$/.test(v)
const sig = (v: unknown): v is string => typeof v === 'string' && /^0x[0-9a-f]{130}$/.test(v)
const ms = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0
const b64 = (v: unknown): v is string => {
  if (typeof v !== 'string' || /^[0-9a-fA-F]{64}$/.test(v) || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(v) || !v) return false
  try {
    const decoded = typeof atob === 'function' ? atob(v) : Buffer.from(v, 'base64').toString('binary')
    return (typeof btoa === 'function' ? btoa(decoded) : Buffer.from(decoded, 'binary').toString('base64')) === v
  } catch { return false }
}
const channel = (v: unknown, allowed: string[] = channelKeys): v is V4Channel => {
  if (!keys(v, allowed, allowed.filter(k => k !== 'tempPgpArmor' && k !== 'relay'))) return false
  if (allowed.includes('relay') && !relayLabel((v as { relay?: unknown }).relay)) return false
  const auth = v.auth
  return id(v.sid) && b64(v.key) && b64(v.wk) && address(v.temp) && typeof v.tempPgpFpr === 'string' &&
    ((v.tempPgpFpr === '' && v.tempPgpArmor === undefined) || (/^[0-9a-f]{40}$/.test(v.tempPgpFpr) && typeof v.tempPgpArmor === 'string' && v.tempPgpArmor.includes('-----BEGIN PGP PUBLIC KEY BLOCK-----'))) &&
    keys(auth,['from','validUntil','sig']) && address(auth.from) && ms(auth.validUntil) && sig(auth.sig)
}
const distinct = (ids: string[]) => new Set(ids).size === ids.length
export const rejectReasonOk = (v: unknown): v is 'declined' | 'busy' => v === 'declined' || v === 'busy'
export function offerV4SchemaOk(v: unknown): v is V4Offer {
  if (!keys(v,offerKeys) || !withinSignalLimit(v)) return false
  return v.type === 'voice_call_offer_v1' && v.proto === 4 && id(v.callId) && id(v.sessionId) && address(v.from) && address(v.to) &&
    typeof v.codec === 'string' && v.codec.length > 0 && !/[\n\r]/.test(v.codec) && ms(v.createdAt) && ms(v.expiresAt) && v.expiresAt >= v.createdAt && v.timestamp === v.createdAt &&
    channel(v.cv) && channel(v.cV) && distinct([v.callId,v.sessionId,v.cv.sid,v.cV.sid]) && sig(v.sig)
}
export function payV4SchemaOk(v: unknown): v is V4Pay {
  if (!keys(v,payKeys)) return false
  return ['cv','cV','ev','eV'].includes(String(v.role)) && address(v.temp) && ms(v.notAfter) && ms(v.maxBytes) && ms(v.maxSeconds) && sig(v.sig)
}
export function acceptV4SchemaOk(v: unknown, offer?: V4Offer): v is V4Accept {
  if (!keys(v,acceptKeys) || !withinSignalLimit(v)) return false
  if (!(v.type === 'voice_call_accept_v1' && v.proto === 4 && id(v.callId) && id(v.sessionId) && address(v.from) && address(v.to) && ms(v.createdAt) && ms(v.expiresAt) && v.createdAt <= v.expiresAt && channel(v.ev, acceptChannelKeys) && channel(v.eV, acceptChannelKeys) && distinct([v.callId,v.sessionId,v.ev.sid,v.eV.sid]) && sig(v.sig))) return false
  for (const role of ['cv','cV','ev','eV'] as const) {
    const p = v[`${role}_pay`]
    const expectedTemp = role === 'ev' ? v.ev.temp : role === 'eV' ? v.eV.temp : offer?.[role].temp
    if (!payV4SchemaOk(p) || p.role !== role || (expectedTemp !== undefined && p.temp !== expectedTemp) || p.notAfter > Math.floor(v.expiresAt / 1000)) return false
  }
  return !offer || (v.callId === offer.callId && v.sessionId === offer.sessionId && v.to === offer.from && v.from === offer.to && v.expiresAt === offer.expiresAt && distinct([offer.cv.sid,offer.cV.sid,v.ev.sid,v.eV.sid]))
}
export function controlV4SchemaOk(v: unknown): v is V4Control {
  if (!object(v) || !['voice_call_ringing_v1','voice_call_reject_v1','voice_call_timeout_v1','voice_end_v1'].includes(String(v.type))) return false
  const hasReason = v.type === 'voice_call_reject_v1' || v.type === 'voice_call_timeout_v1'
  if (!keys(v,hasReason ? [...controlKeys,'reason'] : controlKeys) || !withinSignalLimit(v)) return false
  return v.proto === 4 && id(v.callId) && id(v.sessionId) && address(v.from) && address(v.to) && ms(v.createdAt) && ms(v.expiresAt) && ms(v.timestamp) && v.expiresAt >= v.createdAt &&
    (v.type === 'voice_call_reject_v1' ? rejectReasonOk(v.reason) : v.type === 'voice_call_timeout_v1' ? v.reason === 'timeout' : true)
}
