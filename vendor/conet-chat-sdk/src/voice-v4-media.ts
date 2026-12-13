/** Voice V4 CVC2 codec. The SI validates L || B and forwards only B on SSE. */
export const CVC2_HEADER_BYTES = 24
export const CVC2_SEQ_OFFSET = 4
export const CVC2_MAX_BLOB = 8960
export const CVC2_MAX_PAYLOAD = 8904
export const CVC2_PAD = 256
const magic = new Uint8Array([67, 86, 67, 50])
const bs = (v: Uint8Array): BufferSource => v as unknown as BufferSource
const join = (...parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let offset = 0
  for (const p of parts) { out.set(p, offset); offset += p.length }
  return out
}
export const voiceV4Locator = (sid: string): Uint8Array => {
  if (!/^[0-9a-f]{32}$/.test(sid)) throw new Error('bad_cvc2_sid')
  return Uint8Array.from(sid.match(/../g)!, h => parseInt(h, 16))
}
const same = (a: Uint8Array, b: Uint8Array): boolean =>
  a.length === b.length && a.reduce((diff, v, i) => diff | (v ^ b[i]), 0) === 0
const aes = (raw: Uint8Array, usage: KeyUsage[]) => crypto.subtle.importKey('raw', bs(raw), { name: 'AES-GCM' }, false, usage)
const hmac = (raw: Uint8Array) => crypto.subtle.importKey('raw', bs(raw), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
const macFor = async (wk: Uint8Array, locator: Uint8Array, blob: Uint8Array): Promise<Uint8Array> =>
  new Uint8Array(await crypto.subtle.sign('HMAC', await hmac(wk), bs(join(locator, blob)))).slice(0, 16)
const validUInt = (n: number, max: number): boolean => Number.isSafeInteger(n) && n >= 0 && n <= max

/** A random 64-bit prefix plus monotone 32-bit counter avoids nonce reuse during one process lifetime. */
class NonceSequence {
  private readonly prefix = crypto.getRandomValues(new Uint8Array(8))
  private counter = 0
  next(): Uint8Array {
    if (this.counter >= 0xfffffffe) throw new Error('cvc2_nonce_exhausted')
    this.counter += 1
    const nonce = new Uint8Array(12)
    nonce.set(this.prefix)
    new DataView(nonce.buffer).setUint32(8, this.counter, false)
    return nonce
  }
}
const nonceSequences = new Map<string, { keyTag: string; sequence: NonceSequence }>()
const nonceFor = (sid: string, key: Uint8Array): Uint8Array => {
  const keyTag = Array.from(key, b => b.toString(16).padStart(2, '0')).join('')
  let held = nonceSequences.get(sid)
  if (held && held.keyTag !== keyTag) throw new Error('bad_cvc2_key_rebind')
  if (!held) { held = { keyTag, sequence: new NonceSequence() }; nonceSequences.set(sid, held) }
  return held.sequence.next()
}
/** Call teardown releases only this call's sender nonce state. Never use a sid again with the old key. */
export const forgetVoiceV4NonceSequence = (sid: string): void => { nonceSequences.delete(sid) }

export type VoiceV4Opened = {
  sid: string
  header: Uint8Array
  kind: number
  role: number
  seq: number
  captureMs: number
  frameId: number
  data: Uint8Array
}

export async function sealVoiceV4Chunk(args: {
  sid: string; key: Uint8Array; wk: Uint8Array; kind: number; role: number
  seq: number; captureMs: number; frameId: number; data: Uint8Array
  /** Test vectors only; production always obtains a fresh nonce from crypto. */
  nonce?: Uint8Array
}): Promise<Uint8Array> {
  const locator = voiceV4Locator(args.sid)
  if (args.key.length !== 32 || args.wk.length !== 32 ||
      !validUInt(args.kind, 2) || !validUInt(args.role, 1) ||
      !validUInt(args.seq, 0xfffffffe) || !validUInt(args.captureMs, Number.MAX_SAFE_INTEGER) ||
      !validUInt(args.frameId, 0xffffffff) || args.data.length > CVC2_MAX_PAYLOAD)
    throw new Error('bad_cvc2_fields')
  const needed = 12 + CVC2_HEADER_BYTES + 4 + args.data.length + 16
  const blobSize = Math.ceil(needed / CVC2_PAD) * CVC2_PAD
  if (blobSize > CVC2_MAX_BLOB) throw new Error('bad_cvc2_size')
  const plain = new Uint8Array(blobSize - 28)
  const view = new DataView(plain.buffer)
  plain[0] = 2; plain[1] = args.kind; plain[2] = args.role
  view.setUint32(4, args.seq, false)
  view.setBigUint64(8, BigInt(args.captureMs), false)
  view.setUint32(16, args.frameId, false)
  view.setUint16(20, 0, false); view.setUint16(22, 1, false)
  view.setUint32(24, args.data.length, false)
  plain.set(args.data, 28)
  const nonce = args.nonce ?? nonceFor(args.sid, args.key)
  if (nonce.length !== 12) throw new Error('bad_cvc2_nonce')
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: bs(nonce), additionalData: bs(join(magic, locator)) },
    await aes(args.key, ['encrypt']), bs(plain),
  ))
  const blob = join(nonce, ciphertext)
  return join(magic, locator, await macFor(args.wk, locator, blob), blob)
}

/** Verify the literal when it is available before handing it to a relay. */
export async function openVoiceV4Literal(literal: Uint8Array, key: Uint8Array, wk: Uint8Array, expectedSid?: string): Promise<VoiceV4Opened> {
  if (literal.length < 36 + 256 || literal.length > 36 + CVC2_MAX_BLOB ||
      (literal.length - 36) % CVC2_PAD !== 0 || !same(literal.slice(0, 4), magic)) throw new Error('bad_cvc2')
  const locator = literal.slice(4, 20)
  const sid = Array.from(locator, b => b.toString(16).padStart(2, '0')).join('')
  if (expectedSid && expectedSid !== sid) throw new Error('bad_cvc2_sid')
  const blob = literal.slice(36)
  if (!same(literal.slice(20, 36), await macFor(wk, locator, blob))) throw new Error('bad_cvc2_auth')
  return openVoiceV4Blob(blob, key, sid)
}

/** The SI's SSE data is B only; GCM authenticates B with the bound sid as AAD. */
export async function openVoiceV4Blob(blob: Uint8Array, key: Uint8Array, sid: string): Promise<VoiceV4Opened> {
  const locator = voiceV4Locator(sid)
  if (key.length !== 32 || blob.length < 256 || blob.length > CVC2_MAX_BLOB || blob.length % CVC2_PAD !== 0)
    throw new Error('bad_cvc2_blob')
  const plain = new Uint8Array(await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: bs(blob.slice(0, 12)), additionalData: bs(join(magic, locator)) },
    await aes(key, ['decrypt']), bs(blob.slice(12)),
  ))
  if (plain.length < 28 || plain[0] !== 2 || plain[3] !== 0 || plain[1] > 2 || plain[2] > 1)
    throw new Error('bad_cvc2_header')
  const view = new DataView(plain.buffer, plain.byteOffset, plain.byteLength)
  if (view.getUint16(20, false) !== 0 || view.getUint16(22, false) !== 1) throw new Error('bad_cvc2_fragment')
  const seq = view.getUint32(4, false)
  const payloadLen = view.getUint32(24, false)
  if (seq === 0xffffffff || payloadLen > CVC2_MAX_PAYLOAD || 28 + payloadLen > plain.length ||
      plain.slice(28 + payloadLen).some(b => b !== 0)) throw new Error('bad_cvc2_payload')
  const captureMs = Number(view.getBigUint64(8, false))
  if (!Number.isSafeInteger(captureMs)) throw new Error('bad_cvc2_timestamp')
  return { sid, header: plain.slice(0, CVC2_HEADER_BYTES), kind: plain[1], role: plain[2], seq,
    captureMs, frameId: view.getUint32(16, false), data: plain.slice(28, 28 + payloadLen) }
}

/** Header sequence is independent of the EOA-signed control sequence. */
export class VoiceV4ReceiveWindow {
  private seen = new Set<number>()
  private highest = -1
  canAccept(seq: number): boolean {
    return validUInt(seq, 0xfffffffe) && !this.seen.has(seq) && seq >= this.highest - 63
  }
  accept(seq: number): boolean {
    if (!this.canAccept(seq)) return false
    this.seen.add(seq); this.highest = Math.max(this.highest, seq)
    for (const n of this.seen) if (n < this.highest - 63) this.seen.delete(n)
    return true
  }
}
