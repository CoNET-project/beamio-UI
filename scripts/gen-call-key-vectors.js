#!/usr/bin/env node
'use strict'
/**
 * Generates the call-key verdict vectors (v3) and their checksums. One rule for the PWA and both native SDKs.
 *
 *   node scripts/gen-call-key-vectors.js --init-keys [--keys <file>]
 *     Creates the synthetic public key file once. Refuses to overwrite an existing file (exit 1).
 *     Private keys are generated in memory and never written. Variants that need a private key (a revoked
 *     subkey, an expired subkey, a spliced or tampered binding signature) are made here, and only their
 *     public armor is kept.
 *
 *   node scripts/gen-call-key-vectors.js --append-key <name> [--keys <file>]
 *     Adds one public key (a builder in APPEND_KEYS) to an existing key file. Before the file is written, every
 *     existing entry is compared with its value before the append; any change refuses the write. The file is
 *     replaced by rename, so a failed run leaves the old file in place. Refuses a name already in the file.
 *
 *   node scripts/gen-call-key-vectors.js [--keys <file>] [--out-dir <dir>]
 *     Reads the key file, derives every expected value with the openpgp release the PWA locks (6.3.0),
 *     and writes firstContactChainTrust.v3.json and SHA256SUMS. No timestamps and a fixed key order:
 *     two runs produce identical bytes.
 *
 * Verdicts: pass_same, pass_first_contact, pass_changed, deny_mismatch, unconfirmed (no sdkStricter field).
 * A read that reaches a result is judged on its key. Anything that is not exactly one valid encryption
 * subkey is ambiguous and is denied. A read that does not reach a result is unconfirmed.
 *
 * Every key is synthetic and public. Never use these values for accounts or production.
 */
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const openpgp = require('openpgp')

const ROOT = path.resolve(__dirname, '..')
const DEFAULT_DIR = path.join(ROOT, 'src/services/vectors')
const KEYS_NAME = 'callKeyVectorKeys.v3.json'
const V2_NAME = 'firstContactChainTrust.v2.json'
const V3_NAME = 'firstContactChainTrust.v3.json'
const SUMS_NAME = 'SHA256SUMS'
const V2_SHA256 = 'eddb139cec377d00a9753b691659b3e56475eece791fd71fcce9c19405ead79e'

const WL = { chainId: 224422, contract: '0x684b0ac760cEE9c9b85de36d69746420648Cf9e2' }
const OTHER_CONTRACT = '0x' + '44'.repeat(20)
const CONTACT = '0x' + 'ab12'.repeat(10)
const OTHER_ADDRESS = '0x' + '33'.repeat(20)
const ROUTE = 'ROUTE-SYNTHETIC-1'
const BOGUS_ARMOR = '-----BEGIN PGP PUBLIC KEY BLOCK-----\n\nAAAA\n-----END PGP PUBLIC KEY BLOCK-----\n'

// Every key is created at a fixed past date, so each expectation is the same on any later day.
const REF_DATE = new Date('2026-12-07T00:00:00.000Z')
const OLD_DATE = new Date('2019-01-01T00:00:00.000Z')
const EXPIRED_DATE = new Date('2020-01-01T00:00:00.000Z')
const KEY_DATE = new Date('2026-06-01T00:00:00.000Z')
const KEY_DATE_2 = new Date('2026-06-02T00:00:00.000Z')
const KEY_DATE_3 = new Date('2026-06-03T00:00:00.000Z')
const REVOKE_DATE = new Date('2026-06-04T00:00:00.000Z')
const ONE_DAY = 86400

const VERDICT = {
  same: 'pass_same',
  first: 'pass_first_contact',
  changed: 'pass_changed',
  deny: 'deny_mismatch',
  unconfirmed: 'unconfirmed',
}

const ENCRYPTION_ALGORITHMS = new Set(
  ['ecdh', 'x25519', 'rsaEncryptSign', 'rsaEncrypt', 'elgamal'].map((n) => openpgp.enums.publicKey[n]).filter((v) => v !== undefined),
)

// The verifiable set (the call-key rule; the PWA and both SDKs refuse the same keys): the primary key is EdDSA on Ed25519; every subkey is ECDH
// on Curve25519 (encrypting), so an EdDSA signing subkey is outside the set; every self-certification and binding signature uses SHA-2.
const SHA2_HASHES = new Set([openpgp.enums.hash.sha256, openpgp.enums.hash.sha384, openpgp.enums.hash.sha512])

function curveOf(packet) {
  return packet.publicParams && packet.publicParams.oid ? packet.publicParams.oid.getName() : ''
}

function verifiableKey(key) {
  const p = key.keyPacket
  if (p.algorithm !== openpgp.enums.publicKey.eddsaLegacy || curveOf(p) !== 'ed25519Legacy') return false
  if (key.users.length === 0) return false
  for (const u of key.users) {
    if (u.selfCertifications.length === 0 || !u.selfCertifications.every((s) => SHA2_HASHES.has(s.hashAlgorithm))) return false
  }
  for (const s of key.subkeys) {
    const sp = s.keyPacket
    const curve = curveOf(sp)
    const allowed = sp.algorithm === openpgp.enums.publicKey.ecdh && curve === 'curve25519Legacy'
    if (!allowed) return false
    if (s.bindingSignatures.length === 0 || !s.bindingSignatures.every((b) => SHA2_HASHES.has(b.hashAlgorithm))) return false
  }
  return true
}

function fail(message) {
  throw new Error(message)
}

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex')
}

// Object keys sorted at every level; undefined values dropped. The only serialiser used for the output files.
function stableStringify(value) {
  const sorted = (v) => {
    if (Array.isArray(v)) return v.map(sorted)
    if (v && typeof v === 'object') {
      const out = {}
      for (const k of Object.keys(v).sort()) if (v[k] !== undefined) out[k] = sorted(v[k])
      return out
    }
    return v
  }
  return JSON.stringify(sorted(value), null, 2) + '\n'
}

const user = (tag) => [{ name: 'vector ' + tag }]
const make = async (options) => (await openpgp.generateKey({ format: 'object', ...options })).privateKey
const armorOf = (key) => key.toPublic().armor()

// ---- key file -----------------------------------------------------------------------------------------------------------------

async function initKeys(keysPath) {
  if (fs.existsSync(keysPath)) fail(`refusing to overwrite an existing key file: ${keysPath}`)
  const keys = {}
  const add = (name, note, armor) => {
    keys[name] = { note, armor }
  }
  const acct = (tag, date) => ({ type: 'ecc', curve: 'curve25519', userIDs: user(tag), date })

  add('acctA', 'Normal account key with the PWA generation parameters (type ecc, curve curve25519, default subkeys: one encryption subkey).', armorOf(await make(acct('account A', KEY_DATE))))
  add('acctB', 'Second normal account key, same parameters.', armorOf(await make(acct('account B', KEY_DATE_2))))
  add('acctC', 'Third normal account key, same parameters.', armorOf(await make(acct('account C', KEY_DATE_3))))
  add('rsaOnly', 'RSA primary with no subkey (primary flags: certify and sign only).', armorOf(await make({ type: 'rsa', rsaBits: 2048, userIDs: user('rsa only'), date: KEY_DATE, subkeys: [] })))
  add('edOnly', 'Ed25519 primary (sign only), with no subkey.', armorOf(await make({ ...acct('ed only', KEY_DATE), subkeys: [] })))
  add('signOnly', 'Primary with one signing subkey and no encryption subkey.', armorOf(await make({ ...acct('sign only', KEY_DATE), subkeys: [{ sign: true, date: KEY_DATE }] })))
  add('signNewest', 'Older encryption subkey, newer subkey that can only sign.', armorOf(await make({ ...acct('sign newest', KEY_DATE), subkeys: [{ date: KEY_DATE }, { sign: true, date: KEY_DATE_2 }] })))

  const revoked = await make({ ...acct('revoked newest', KEY_DATE), subkeys: [{ date: KEY_DATE }, { date: KEY_DATE_2 }] })
  revoked.subkeys[1] = await revoked.subkeys[1].revoke(revoked.keyPacket, undefined, REVOKE_DATE)
  add('revokedNew', 'Older valid encryption subkey, newer encryption subkey revoked.', armorOf(revoked))

  add(
    'expiredNew',
    'Older valid encryption subkey, newer encryption subkey generated already expired (creation back-dated, one-day lifetime).',
    armorOf(await make({ ...acct('expired newest', OLD_DATE), subkeys: [{ date: OLD_DATE }, { date: EXPIRED_DATE, keyExpirationTime: ONE_DAY }] })),
  )
  add(
    'multiNewer',
    'Two valid encryption subkeys with different creation times (older first in the packet order).',
    armorOf(await make({ ...acct('multi newer', OLD_DATE), subkeys: [{ date: OLD_DATE }, { date: KEY_DATE }] })),
  )

  const same = await make({ ...acct('multi same', KEY_DATE), subkeys: [{ date: KEY_DATE }, { date: KEY_DATE }] })
  add('multiSameA', 'Two valid encryption subkeys with the same creation time and algorithm; packet order as generated.', armorOf(same))
  const reversed = same.toPublic()
  reversed.subkeys.reverse()
  add('multiSameB', 'The same two subkeys in the reverse packet order.', reversed.armor())

  const donor = await make(acct('spliced donor', KEY_DATE))
  const spliced = await make({ ...acct('spliced primary', KEY_DATE), subkeys: [] })
  spliced.subkeys.push(donor.subkeys[0])
  add('bindSpliced', 'Primary of one key with the encryption subkey packet of another key: the binding signature does not verify.', armorOf(spliced))

  const tampered = await make(acct('tampered', KEY_DATE))
  const tamperedPublic = tampered.toPublic()
  // The two-octet hash prefix of the binding signature packet is written as stored: flipping one of its bytes breaks the signature.
  const binding = tamperedPublic.subkeys[0].bindingSignatures[0]
  binding.signedHashValue[0] ^= 0x01
  add('bindTampered', 'The encryption subkey binding signature with one byte flipped (its hash prefix).', tamperedPublic.armor())

  const doc = {
    schema: 'beamio.callKeyVectorKeys.v3',
    generator: 'scripts/gen-call-key-vectors.js',
    warning: 'SYNTHETIC PUBLIC KEYS ONLY. Private keys were generated in memory and never written. Never use for accounts or production.',
    keys,
  }
  fs.mkdirSync(path.dirname(keysPath), { recursive: true })
  fs.writeFileSync(keysPath, stableStringify(doc), { flag: 'wx' })
  process.stdout.write(`wrote ${Object.keys(keys).length} public keys\n`)
}

// Keys added to an existing file with --append-key. Each builder returns the public armor of one new key; the private key is discarded.
const APPEND_KEYS = {
  rsaSubkey: {
    note: 'RSA-2048 primary with one RSA-2048 encryption subkey (non-Ed25519 algorithms). The chain record names the subkey.',
    build: async () =>
      armorOf(
        await make({
          type: 'rsa',
          rsaBits: 2048,
          userIDs: user('rsa subkey'),
          date: KEY_DATE,
          subkeys: [{ type: 'rsa', rsaBits: 2048, date: KEY_DATE }],
        }),
      ),
  },
  // The two keys outside the verifiable set that openpgp 6.3.0 can make in the intended form. Each builder reads its key back and refuses
  // to write it unless the key has the intended algorithm or curve, so a key the library cannot make in that form is never written.
  // Not built: SHA-1 self-certification and SHA-1 binding signature. openpgp signs with the strongest hash its getPreferredHashAlgo selects
  // (the config preferredHashAlgorithm is not forced), so both came out SHA-512 (hash id 10). Recorded as a coverage gap in the receipt.
  p256Subkey: {
    note: 'Ed25519 primary and an ECDH encryption subkey on NIST P-256, not Curve25519 (outside the verifiable set).',
    build: async () => {
      const armor = armorOf(
        await make({ type: 'ecc', curve: 'curve25519', userIDs: user('p256 subkey'), date: KEY_DATE, subkeys: [{ type: 'ecc', curve: 'nistP256', date: KEY_DATE }] }),
      )
      const key = await openpgp.readKey({ armoredKey: armor })
      requireShape(
        key.subkeys.length === 1 &&
          key.subkeys[0].keyPacket.algorithm === openpgp.enums.publicKey.ecdh &&
          key.subkeys[0].keyPacket.publicParams.oid.getName() !== 'curve25519Legacy',
        'p256Subkey',
      )
      return armor
    },
  },
  rfc9580Shape: {
    note: 'RFC 9580 shape: Ed25519 primary (algorithm 27) and X25519 encryption subkey (algorithm 25), not the EdDSA 22 and ECDH 18 form (outside the verifiable set).',
    build: async () => {
      const armor = armorOf(await make({ type: 'curve25519', userIDs: user('rfc9580 shape'), date: KEY_DATE }))
      const key = await openpgp.readKey({ armoredKey: armor })
      requireShape(key.keyPacket.algorithm === 27 && key.subkeys.length === 1 && key.subkeys[0].keyPacket.algorithm === 25, 'rfc9580Shape')
      return armor
    },
  },
}

// Throws unless a builder's key has the intended form. Nothing is written when it throws. `detail` says what was observed.
function requireShape(ok, name, detail = '') {
  if (!ok) fail(`builder ${name}: the generated key does not have the intended form; refused, nothing written${detail ? ` (${detail})` : ''}`)
}

// Adds one key to an existing key file. The file is serialised with stableStringify, which must reproduce the existing bytes first; every
// existing entry must then equal its value before the append. Only after both checks is the file replaced, by rename.
async function appendKey(keysPath, name) {
  const spec = APPEND_KEYS[name] || fail(`unknown key name for --append-key: ${name}`)
  if (!fs.existsSync(keysPath)) fail(`no key file to append to: ${keysPath}`)
  const before = fs.readFileSync(keysPath, 'utf8')
  const doc = JSON.parse(before)
  if (stableStringify(doc) !== before) fail('the key file is not in canonical form; refusing to append')
  if (doc.keys[name]) fail(`key already present: ${name}`)
  const oldCount = Object.keys(doc.keys).length
  doc.keys[name] = { note: spec.note, armor: await spec.build() }
  const text = stableStringify(doc)
  const previous = JSON.parse(before).keys
  const next = JSON.parse(text).keys
  for (const k of Object.keys(previous)) {
    if (JSON.stringify(previous[k]) !== JSON.stringify(next[k])) fail(`existing key changed: ${k}`)
  }
  if (Object.keys(next).length !== oldCount + 1) fail('unexpected key count after append')
  const tmp = `${keysPath}.tmp-${process.pid}`
  fs.writeFileSync(tmp, text, { flag: 'wx' })
  fs.renameSync(tmp, keysPath)
  process.stdout.write(`appended ${name}; ${oldCount} existing entries unchanged; ${oldCount + 1} keys now\n`)
}

// ---- analysis of each key (read only, with the openpgp release the PWA locks) -----------------------------------------------

async function subkeyFacts(primary, sub) {
  const fact = {
    fp: sub.keyPacket.getFingerprint().toLowerCase(),
    algorithm: sub.keyPacket.algorithm,
    encryption: ENCRYPTION_ALGORITHMS.has(sub.keyPacket.algorithm),
    bindingValid: false,
    revoked: false,
    expired: false,
  }
  let bind = null
  try {
    bind = await sub.verify(REF_DATE)
    fact.bindingValid = true
  } catch {
    fact.bindingValid = false
  }
  const latest = bind || sub.bindingSignatures[sub.bindingSignatures.length - 1]
  if (latest) {
    try {
      fact.revoked = await sub.isRevoked(latest, primary.keyPacket, REF_DATE)
    } catch {
      fact.revoked = false
    }
    // Read from the binding signature itself: verify() also throws for an expired subkey, which must still be reported as expired.
    const lifetime = latest.keyExpirationTime || 0
    fact.expired = lifetime > 0 && sub.keyPacket.created.getTime() + lifetime * 1000 <= REF_DATE.getTime()
  }
  fact.valid = fact.bindingValid && !fact.revoked && !fact.expired
  return fact
}

async function analyse(armor) {
  const key = await openpgp.readKey({ armoredKey: armor.trim() })
  const primaryFp = key.getFingerprint().toLowerCase()
  const subs = []
  for (const sub of key.subkeys) subs.push(await subkeyFacts(key, sub))
  let encFp = ''
  try {
    encFp = (await key.getEncryptionKey(undefined, REF_DATE)).getFingerprint().toLowerCase()
  } catch {
    encFp = ''
  }
  // Exactly one subkey, valid and able to encrypt: the only key a first-contact trust can name. Anything else is ambiguous.
  const clean = subs.length === 1 && subs[0].valid && subs[0].encryption ? subs[0].fp : null
  return { armor, primaryFp, primaryAlgorithm: key.keyPacket.algorithm, subs, encFp, clean, verifiable: verifiableKey(key) }
}

function checkFixtures(info) {
  const need = (cond, what) => {
    if (!cond) fail(`fixture check failed: ${what}`)
  }
  for (const n of ['acctA', 'acctB', 'acctC']) need(info[n].clean !== null && info[n].encFp === info[n].clean, `${n}: one valid encryption subkey, which encrypts`)
  // openpgp keeps the primary key flags to certify and sign, so a generated primary never encrypts, RSA or not.
  need(info.rsaOnly.subs.length === 0 && info.rsaOnly.encFp === '', 'rsaOnly: no subkey, and the RSA primary carries no encryption flag')
  need(info.edOnly.subs.length === 0 && info.edOnly.encFp === '', 'edOnly: no subkey, the Ed25519 primary cannot encrypt')
  need(info.signOnly.subs.length === 1 && !info.signOnly.subs[0].encryption && info.signOnly.encFp === '', 'signOnly: one subkey, sign only')
  need(info.signOnly.verifiable === false && info.signNewest.verifiable === false, 'signOnly and signNewest: an EdDSA signing subkey is outside the verifiable set')
  need(
    info.signNewest.subs.length === 2 && !info.signNewest.subs[1].encryption && info.signNewest.subs[0].valid && info.signNewest.encFp === info.signNewest.subs[0].fp,
    'signNewest: newest subkey sign only, older one encrypts',
  )
  need(info.revokedNew.subs.length === 2 && info.revokedNew.subs[1].revoked && info.revokedNew.subs[0].valid, 'revokedNew: newest subkey revoked, older valid')
  need(info.expiredNew.subs.length === 2 && info.expiredNew.subs[1].expired && info.expiredNew.subs[0].valid, 'expiredNew: newest subkey expired, older valid')
  need(info.multiNewer.subs.length === 2 && info.multiNewer.subs.every((s) => s.valid && s.encryption), 'multiNewer: two valid encryption subkeys')
  need(info.multiSameA.subs.length === 2 && info.multiSameA.subs.every((s) => s.valid && s.encryption), 'multiSameA: two valid encryption subkeys')
  need(
    info.multiSameB.subs.length === 2 && info.multiSameB.subs[0].fp === info.multiSameA.subs[1].fp && info.multiSameB.subs[1].fp === info.multiSameA.subs[0].fp,
    'multiSameB: the same two subkeys in reverse order',
  )
  need(info.bindSpliced.subs.length === 1 && !info.bindSpliced.subs[0].bindingValid && info.bindSpliced.encFp === '', 'bindSpliced: binding does not verify')
  need(info.bindTampered.subs.length === 1 && !info.bindTampered.subs[0].bindingValid && info.bindTampered.encFp === '', 'bindTampered: binding does not verify')
  const r = info.rsaSubkey
  need(r !== undefined, 'rsaSubkey: present (add it with --append-key rsaSubkey)')
  need(r.primaryAlgorithm === openpgp.enums.publicKey.rsaEncryptSign, 'rsaSubkey: the primary key is RSA')
  need(r.subs.length === 1 && r.subs[0].valid && r.subs[0].encryption, 'rsaSubkey: exactly one valid encryption subkey')
  need(r.subs[0].algorithm === openpgp.enums.publicKey.rsaEncryptSign, 'rsaSubkey: the subkey is RSA')
  need(r.clean === r.subs[0].fp && r.encFp === r.clean, 'rsaSubkey: the subkey is the key that encrypts')
  need(r.verifiable === false, 'rsaSubkey: RSA is outside the verifiable set, so the case is refused')
  for (const n of ['acctA', 'acctB', 'acctC']) need(info[n].verifiable === true, `${n}: the algorithms are in the verifiable set`)
  for (const n of ['p256Subkey', 'rfc9580Shape']) {
    need(info[n] !== undefined && info[n].verifiable === false, `${n}: present (add it with --append-key ${n}) and outside the verifiable set`)
  }
}

// ---- cases ----------------------------------------------------------------------------------------------------------------

// rec: how the chain record names a key. { sub: i } is the 16-hex id of subkey i (armor order); options: full, tail, head, spaced.
// { primary: true } names the primary key; { primaryHigh: true } the high 64 bits of the primary fingerprint; { literal } is used as is; { of } reads another key.
// src: 'none' (no source), or fields merged over the whitelisted source for this contact.
const CASES = [
  { id: 'FC-01', v2: 'FC-01', d: 'Normal account key (PWA generation parameters): the record names its only encryption subkey; no pin: first contact', key: 'acctA', rec: { sub: 0 } },
  { id: 'FC-02', v2: 'FC-02', d: 'Second normal account key, same rule', key: 'acctB', rec: { sub: 0 } },
  { id: 'FC-03', v2: 'FC-03', d: 'Third normal account key, same rule', key: 'acctC', rec: { sub: 0 } },
  { id: 'FC-04', v2: 'FC-04', d: 'Record id in lower case, with 0x and spaces around it', key: 'acctA', rec: { sub: 0, spaced: true } },
  { id: 'FC-05', v2: 'FC-05', d: 'Contract address in lower case', key: 'acctA', rec: { sub: 0 }, src: { contract: WL.contract.toLowerCase() } },
  { id: 'FC-06', v2: 'FC-06', d: 'Queried address in upper case (after 0x)', key: 'acctA', rec: { sub: 0 }, src: { queriedAddress: '0x' + CONTACT.slice(2).toUpperCase() } },
  { id: 'FC-08', v2: 'FC-08', d: 'Record carries the full encryption-subkey fingerprint', key: 'acctA', rec: { sub: 0, full: true } },
  { id: 'FC-09', v2: 'FC-09', d: 'No encryption subkey; the primary (RSA, flags certify and sign) cannot encrypt. The v2 "primary encrypts" rule is withdrawn: deny', key: 'rsaOnly', rec: { primary: true } },
  { id: 'FC-10', v2: 'FC-10', d: 'Regression 0.53.55: the record carries the PRIMARY key id; the key that encrypts is the subkey', key: 'acctA', rec: { primary: true } },
  { id: 'FC-11', v2: 'FC-11', d: 'Record id is the high 64 bits of the primary fingerprint', key: 'acctA', rec: { primaryHigh: true } },
  { id: 'FC-12', v2: 'FC-12', d: "Record id belongs to another account's subkey", key: 'acctA', rec: { of: 'acctB', sub: 0 } },
  { id: 'FC-14', v2: 'FC-14', d: '8-hex record id (tail of the subkey fingerprint)', key: 'acctA', rec: { sub: 0, tail: 8 } },
  { id: 'FC-15', v2: 'FC-15', d: '17-hex record id (last 17 hex of the subkey fingerprint)', key: 'acctA', rec: { sub: 0, tail: 17 } },
  { id: 'FC-16', v2: 'FC-16', d: '8-hex record id (head of the subkey fingerprint)', key: 'acctA', rec: { sub: 0, head: 8 } },
  { id: 'FC-18', v2: 'FC-18', d: 'A 64-hex record id against a 40-hex (v4) subkey fingerprint', key: 'acctA', rec: { literal: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef' } },
  { id: 'FC-20', v2: 'FC-20', d: 'Record id missing', key: 'acctA', rec: { literal: '' } },
  { id: 'FC-21', v2: 'FC-21', d: 'Record id not hexadecimal', key: 'acctA', rec: { literal: 'ZZZZZZZZZZZZZZZZ' } },
  { id: 'FC-30', v2: 'FC-30', d: 'No source (the record did not come from the chain reader)', key: 'acctA', rec: { sub: 0 }, src: 'none' },
  { id: 'FC-31', v2: 'FC-31', d: 'Source contract not on the whitelist', key: 'acctA', rec: { sub: 0 }, src: { contract: OTHER_CONTRACT } },
  { id: 'FC-32', v2: 'FC-32', d: 'Whitelisted contract address on another chain (8453): source not whitelisted', key: 'acctA', rec: { sub: 0 }, src: { chainId: 8453 } },
  { id: 'FC-33', v2: 'FC-33', d: 'Chain id as the string "224422", not the number', key: 'acctA', rec: { sub: 0 }, src: { chainId: '224422' } },
  { id: 'FC-34', v2: 'FC-34', d: 'The read was made for another address', key: 'acctA', rec: { sub: 0 }, src: { queriedAddress: OTHER_ADDRESS } },
  { id: 'FC-35', v2: 'FC-35', d: 'No queried address', key: 'acctA', rec: { sub: 0 }, src: { queriedAddress: '' } },
  { id: 'FC-36', v2: 'FC-36', d: 'Source reports Ethereum mainnet (chain 1): not whitelisted', key: 'acctA', rec: { sub: 0 }, src: { chainId: 1 } },
  { id: 'FC-37', v2: 'FC-37', d: 'Source reports chain 224166 (near miss of 224422): not whitelisted', key: 'acctA', rec: { sub: 0 }, src: { chainId: 224166 } },
  { id: 'FC-38', v2: 'FC-38', d: 'Control: correct chain, correct record: first contact', key: 'acctA', rec: { sub: 0 } },
  { id: 'FC-40', v2: 'FC-40', d: 'Chain read failed (network error): unconfirmed, never trusted', fail: { code: 'network_error', reason: 'network' } },
  { id: 'FC-41', v2: 'FC-41', d: 'Chain read timed out: unconfirmed', fail: { code: 'network_error', reason: 'timeout' } },
  { id: 'FC-42', v2: 'FC-42', d: 'No record on the chain: deny', fail: { code: 'recipient_no_record' } },
  { id: 'FC-43', v2: 'FC-43', d: 'The key on the chain is not a readable key: deny', armor: BOGUS_ARMOR, rec: { literal: '0000000000000001' } },
  { id: 'FC-44', d: 'Key present, route empty: network error, unconfirmed', key: 'acctA', rec: { sub: 0 }, routers: '' },
  { id: 'FC-45', d: 'Runtime chain id check failed (eth_chainId not 224422): network error, unconfirmed', fail: { code: 'network_error', reason: 'chain_id_mismatch' } },
  { id: 'FC-46', d: 'Fault inside this client: unconfirmed', fail: { code: 'internal_error', reason: 'internal' } },
  { id: 'FC-50', v2: 'FC-50', d: 'Pinned, same key: pass_same', stored: 'acctA', key: 'acctA', rec: { sub: 0 } },
  { id: 'FC-51', v2: 'FC-51', d: 'Pinned, chain key differs, chain record trusted: pass_changed (v2 expected fingerprint_changed)', stored: 'acctA', key: 'acctB', rec: { sub: 0 } },
  { id: 'FC-52', v2: 'FC-52', d: 'Pinned, same key, unknown source: pass_same (the pin is the anchor)', stored: 'acctA', key: 'acctA', rec: { sub: 0 }, src: 'none' },
  { id: 'FC-53', v2: 'FC-53', d: 'Pinned, key differs, unknown source: deny', stored: 'acctA', key: 'acctB', rec: { sub: 0 }, src: 'none' },
  { id: 'FC-54', v2: 'FC-54', d: 'Pinned, same key, record names the primary: pass_same', stored: 'acctA', key: 'acctA', rec: { primary: true } },
  { id: 'FC-55', d: 'Pinned, key differs, chain exception fails (source not whitelisted): deny', stored: 'acctA', key: 'acctB', rec: { sub: 0 }, src: { contract: OTHER_CONTRACT } },
  { id: 'FC-57', d: 'Pinned, chain read failed: unconfirmed', stored: 'acctA', fail: { code: 'network_error', reason: 'network' } },
  { id: 'FC-58', d: 'Pinned, no record on the chain: deny', stored: 'acctA', fail: { code: 'recipient_no_record' } },
  { id: 'FC-60', d: 'Two valid encryption subkeys, different creation times; record names the newest: deny (ambiguity)', key: 'multiNewer', rec: { sub: 1 } },
  { id: 'FC-61', d: 'Two valid encryption subkeys, different creation times; record names the older: deny (ambiguity)', key: 'multiNewer', rec: { sub: 0 } },
  { id: 'FC-62', d: 'Two usable subkeys, same creation time and algorithm, packet order A; record names the first: deny (ambiguity)', key: 'multiSameA', rec: { sub: 0 } },
  { id: 'FC-63', d: 'Same two subkeys, packet order B; record names the first in B: deny (ambiguity)', key: 'multiSameB', rec: { sub: 0 } },
  { id: 'FC-64', v2: 'FC-22', d: 'Encryption subkey packet spliced from another key: binding signature invalid, no encryption key readable: deny', key: 'bindSpliced', rec: { sub: 0 } },
  { id: 'FC-65', d: 'Encryption subkey binding signature with one byte flipped: deny', key: 'bindTampered', rec: { sub: 0 } },
  { id: 'FC-66', d: 'Newest encryption subkey revoked, record names the older valid one: deny (revoked is ambiguity)', key: 'revokedNew', rec: { sub: 0 } },
  { id: 'FC-67', d: 'Newest encryption subkey expired, record names the older valid one: deny (expired is ambiguity)', key: 'expiredNew', rec: { sub: 0 } },
  { id: 'FC-68', d: 'Newest subkey is an EdDSA signing subkey (outside the verifiable set), record names the older encryption subkey: deny', key: 'signNewest', rec: { sub: 0 } },
  { id: 'FC-69', d: 'Only subkey is an EdDSA signing subkey (outside the verifiable set), no encryption subkey: deny', key: 'signOnly', rec: { sub: 0 } },
  { id: 'FC-70', d: 'Primary only, Ed25519 primary cannot encrypt: deny', key: 'edOnly', rec: { primary: true } },
  { id: 'FC-73', d: 'Pinned, same key with two encryption subkeys: pass_same (equal pin, exception not consulted)', stored: 'multiNewer', key: 'multiNewer', rec: { sub: 1 } },
  { id: 'FC-74', d: 'RSA-2048 primary with one RSA-2048 encryption subkey: RSA is outside the verifiable set, so the key is refused (deny), even though the record names the subkey', key: 'rsaSubkey', rec: { sub: 0 } },
  { id: 'FC-75', d: 'Encryption subkey is ECDH on NIST P-256, not Curve25519: outside the verifiable set, deny', key: 'p256Subkey', rec: { sub: 0 } },
  { id: 'FC-76', d: 'RFC 9580 shape: Ed25519 primary (algorithm 27) with an X25519 subkey (25), not the EdDSA 22 and ECDH 18 form: outside the verifiable set, deny', key: 'rfc9580Shape', rec: { sub: 0 } },
  { id: 'FC-77', d: 'Pinned, same primary key, and the key has no encryption subkey: deny (an equal pin still needs one usable encryption subkey)', stored: 'edOnly', key: 'edOnly', rec: { primary: true } },
]

function sourceOf(src, addr) {
  if (src === 'none') return null
  return { chainId: WL.chainId, contract: WL.contract, queriedAddress: addr, ...(src || {}) }
}

function recordOf(rec, target, info) {
  if (rec.literal !== undefined) return rec.literal
  const t = rec.of ? info[rec.of] : target
  if (rec.primary) return t.primaryFp.slice(-16).toUpperCase()
  if (rec.primaryHigh) return t.primaryFp.slice(0, 16).toUpperCase()
  const fp = t.subs[rec.sub || 0].fp
  const s = rec.full ? fp : rec.tail ? fp.slice(-rec.tail) : rec.head ? fp.slice(0, rec.head) : fp.slice(-16)
  return rec.spaced ? '  0x' + s.toLowerCase() + '  ' : s.toUpperCase()
}

const normHex = (value) => String(value ?? '').trim().toLowerCase().replace(/^0x/, '')

function keyIdMatches(recordId, fp) {
  const id = normHex(recordId)
  const f = normHex(fp)
  if (!/^[0-9a-f]+$/.test(id) || !/^[0-9a-f]+$/.test(f)) return false
  if (f.length === 40) return id === f || (id.length === 16 && f.endsWith(id))
  if (f.length === 64) return id === f || (id.length === 16 && f.startsWith(id))
  return false
}

function chainTrusted(source, addr, recordId, target) {
  if (!target.clean) return false
  if (!source || source.chainId !== WL.chainId) return false
  if (String(source.contract).toLowerCase() !== WL.contract.toLowerCase()) return false
  const q = String(source.queriedAddress ?? '').toLowerCase()
  if (!/^0x[0-9a-f]{40}$/.test(q) || q !== addr.toLowerCase()) return false
  if (!normHex(recordId)) return false
  return keyIdMatches(recordId, target.clean)
}

function buildCase(spec, keysDoc, info) {
  const addr = spec.addr || CONTACT
  const stored = spec.stored ? info[spec.stored].primaryFp : null
  const read = {}
  let target = null
  if (spec.fail) {
    read.kind = 'fail'
    read.code = spec.fail.code
    if (spec.fail.reason) read.reason = spec.fail.reason
  } else {
    read.kind = 'ok'
    if (spec.armor) {
      read.publicArmored = spec.armor
    } else {
      target = info[spec.key]
      read.publicArmored = keysDoc[spec.key].armor
    }
    read.routersArmoreds = spec.routers === '' ? '' : ROUTE
    read.userPgpKeyID = recordOf(spec.rec, target, info)
    read.source = sourceOf(spec.src, addr)
  }

  let verdict
  if (spec.fail) verdict = spec.fail.code === 'recipient_no_record' ? VERDICT.deny : VERDICT.unconfirmed
  else if (spec.routers === '') verdict = VERDICT.unconfirmed
  else if (!target) verdict = VERDICT.deny
  else if (!target.verifiable) verdict = VERDICT.deny
  else if (stored && stored === target.primaryFp) verdict = target.encFp ? VERDICT.same : VERDICT.deny
  else if (!chainTrusted(read.source, addr, read.userPgpKeyID, target)) verdict = VERDICT.deny
  else verdict = stored ? VERDICT.changed : VERDICT.first

  const sends = verdict === VERDICT.same || verdict === VERDICT.first || verdict === VERDICT.changed
  const out = {
    id: spec.id,
    description: spec.d,
    contactAddress: addr,
    storedVerifiedFingerprint: stored,
    read,
    expect: {
      fingerprint: target ? target.primaryFp : null,
      encryptionFingerprint: target ? target.encFp : null,
      verdict,
      firstPin: verdict === VERDICT.first || verdict === VERDICT.changed,
      replacesPin: verdict === VERDICT.changed ? stored : null,
      sendDecision: sends ? 'send' : 'hold',
    },
  }
  if (spec.v2) out.v2 = spec.v2
  return out
}

// ---- derive -------------------------------------------------------------------------------------------------------------------

async function derive(keysPath, outDir) {
  const keysDoc = JSON.parse(fs.readFileSync(keysPath, 'utf8'))
  const info = {}
  for (const name of Object.keys(keysDoc.keys)) info[name] = await analyse(keysDoc.keys[name].armor)
  checkFixtures(info)
  for (const name of Object.keys(info)) {
    const i = info[name]
    const subs = i.subs.map((s) => `${s.encryption ? 'enc' : 'sign'}:${s.valid ? 'valid' : 'invalid'}`).join(',') || 'none'
    process.stdout.write(`key ${name}: subkeys[${subs}] clean=${i.clean ? 'yes' : 'no'}\n`)
  }

  const cases = CASES.map((spec) => buildCase(spec, keysDoc.keys, info))
  const ids = new Set(cases.map((c) => c.id))
  if (ids.size !== cases.length) fail('duplicate case id')
  const v3 = {
    schema: 'beamio.firstContactChainTrust.v3',
    decision:
      'Call-key verdict for a contact key, one rule for the PWA and both native SDKs. verdict: pass_same | pass_first_contact | pass_changed | deny_mismatch | unconfirmed. sendDecision: send | hold. No sdkStricter field: all clients expect the same verdict.',
    rule:
      'A read that reaches a result is judged on its key. (a) A stored pin equal to the key primary fingerprint is pass_same, provided the key still has one usable encryption subkey; with none it is deny_mismatch (FC-77). The record is not consulted. (b) Otherwise the key must be exactly one valid encryption subkey (not revoked, not expired, binding signature valid, no other subkey), and the record must come from the whitelisted AddressPGP contract on its chain, for this contact address, with its id naming that subkey: pass_first_contact (no pin) or pass_changed (the pin differs; replacesPin is the old pin). (c) Any other read that reached a result is deny_mismatch (no record, unreadable key, ambiguity, failed exception). A record read from a source whose chain id does not match the whitelisted chain (FC-32, FC-33, FC-36, FC-37) is deny_mismatch: the read reached a result. A read that did not reach a result (network error, timeout, runtime eth_chainId not 224422 (FC-45), internal fault, empty route) is unconfirmed. A key outside the verifiable set below is deny_mismatch, whether or not its packets parse, including an algorithm ID that is known or in the experimental range. A packet that does not parse is unreadable → deny_mismatch. Verifiable set (the same in the PWA and both SDKs): the primary key is EdDSA (22) on Ed25519; every subkey is ECDH (18) on Curve25519 (encrypting); an EdDSA (22) signing subkey is outside it (FC-68, FC-69); every self-certification and binding signature uses SHA-256, SHA-384 or SHA-512. A key outside it, such as RSA (FC-74), DSA, ECDSA, a P-256 subkey (FC-75) or the RFC 9580 shape (FC-76), is deny_mismatch.',
    generator: 'scripts/gen-call-key-vectors.js',
    keysFile: KEYS_NAME,
    referenceDate: REF_DATE.toISOString(),
    whitelist: [{ chainId: WL.chainId, contract: WL.contract }],
    cases,
  }
  const text = stableStringify(v3)

  const v2Bytes = fs.readFileSync(path.join(outDir, V2_NAME))
  if (sha256(v2Bytes) !== V2_SHA256) fail('the v2 vector file changed; it must stay byte-identical')
  fs.mkdirSync(outDir, { recursive: true })
  fs.writeFileSync(path.join(outDir, V3_NAME), text)
  const sums = [
    `${sha256(fs.readFileSync(keysPath))}  ${KEYS_NAME}`,
    `${sha256(v2Bytes)}  ${V2_NAME}`,
    `${sha256(Buffer.from(text, 'utf8'))}  ${V3_NAME}`,
  ].join('\n')
  fs.writeFileSync(path.join(outDir, SUMS_NAME), sums + '\n')
  process.stdout.write(`wrote ${path.join(outDir, V3_NAME)} (${cases.length} cases)\n`)
}

async function main() {
  const args = process.argv.slice(2)
  let initMode = false
  let appendName = null
  let keysPath = path.join(DEFAULT_DIR, KEYS_NAME)
  let outDir = DEFAULT_DIR
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a === '--init-keys') initMode = true
    else if (a === '--append-key') appendName = args[++i] || fail('--append-key needs a name')
    else if (a === '--keys') keysPath = path.resolve(args[++i] || fail('--keys needs a path'))
    else if (a === '--out-dir') outDir = path.resolve(args[++i] || fail('--out-dir needs a path'))
    else fail(`unknown argument: ${a}`)
  }
  if (appendName) return appendKey(keysPath, appendName)
  if (initMode) return initKeys(keysPath)
  return derive(keysPath, outDir)
}

main().catch((e) => {
  process.stderr.write(`${e && e.stack ? e.stack : e}\n`)
  process.exit(1)
})
