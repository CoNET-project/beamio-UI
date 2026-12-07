#!/usr/bin/env node
'use strict'
/**
 * Generates the cross-platform sync vector file and its checksum (deterministic output).
 *
 *   node scripts/gen-sync-shared-vectors.js   (from the repository root)
 *
 * Writes src/services/passcode/vectors/sync-shared-v1.json and src/services/passcode/vectors/SHA256SUMS.
 * Every input is synthetic and public: the BIP-39 public test mnemonic, fixed salts and IVs, and the test keys
 * (all 0x11 / all 0x22) of the in-repo shared offer fixture. Never use these values for accounts or production.
 * Argon2id parameters and AES-256-GCM (with the AAD of each version) follow src/services/passcode/mnemonicCipherV3.ts.
 */
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const { argon2id } = require('@noble/hashes/argon2.js')
const { Wallet, verifyMessage } = require('ethers')

const ROOT = path.resolve(__dirname, '..')
const OUT_DIR = path.join(ROOT, 'src/services/passcode/vectors')
const OUT_JSON = path.join(OUT_DIR, 'sync-shared-v1.json')
const OUT_SUMS = path.join(OUT_DIR, 'SHA256SUMS')
const OFFER_FIXTURE = path.join(ROOT, 'src/services/__fixtures__/voice-v4/vectors/wire/offer-admission-shared.json')

const KDF = 'argon2id/m=32768/t=3/p=1/dkLen=32'
const ARGON2 = { m: 32768, t: 3, p: 1, dkLen: 32 }
const AAD_V3_PREFIX = 'beamio-mnemonic-cipher-v3|argon2id-aes256gcm|'
const AAD_V4 = 'beamio-mnemonic-cipher-v4|argon2id-aes256gcm'
const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
// 12 words with an invalid checksum: decrypts cleanly, but is not a qualified mnemonic
const BAD_PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon'
const PASSCODE = '482913'
const WRONG_PASSCODE = '111111'
const OTHER_EOA = '0x2222222222222222222222222222222222222222'

const seq = (start, n) => Buffer.from(Array.from({ length: n }, (_, i) => (start + i) & 0xff))
const SALT_V3 = seq(0x00, 16)
const IV_V3 = seq(0x00, 12)
const SALT_V4 = seq(0x10, 16)
const IV_V4 = seq(0x10, 12)
const SALT_BAD = seq(0x20, 16)
const IV_BAD = seq(0x20, 12)

const b64 = (bytes) => Buffer.from(bytes).toString('base64')
const hexOf = (bytes) => Buffer.from(bytes).toString('hex')
const sha256Hex = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex')

const derivedCache = new Map()
function deriveKey(passcode, salt) {
	const id = `${passcode}:${hexOf(salt)}`
	if (!derivedCache.has(id)) derivedCache.set(id, Buffer.from(argon2id(Buffer.from(passcode, 'utf8'), salt, ARGON2)))
	return derivedCache.get(id)
}

function gcmSeal(key, iv, aad, plain) {
	const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
	cipher.setAAD(aad)
	const body = Buffer.concat([cipher.update(Buffer.from(plain, 'utf8')), cipher.final()])
	return Buffer.concat([body, cipher.getAuthTag()])
}

function sealV3(phrase, eoa, passcode, salt, iv) {
	const lower = eoa.toLowerCase()
	const ct = gcmSeal(deriveKey(passcode, salt), iv, Buffer.from(AAD_V3_PREFIX + lower, 'utf8'), phrase)
	return { v: 3, mode: 'passcode', eoa: lower, kdf: KDF, salt: b64(salt), iv: b64(iv), alg: 'AES-256-GCM', ct: b64(ct) }
}

function sealV4(phrase, passcode, salt, iv) {
	const ct = gcmSeal(deriveKey(passcode, salt), iv, Buffer.from(AAD_V4, 'utf8'), phrase)
	return { v: 4, mode: 'passcode', kdf: KDF, salt: b64(salt), iv: b64(iv), alg: 'AES-256-GCM', ct: b64(ct) }
}

function tamperFirstByte(b64ct) {
	const bytes = Buffer.from(b64ct, 'base64')
	bytes[0] ^= 0x01
	return b64(bytes)
}

async function main() {
	const phEoa = Wallet.fromPhrase(PHRASE).address.toLowerCase()
	const otherSealed = sealV3(PHRASE, OTHER_EOA, PASSCODE, SALT_V3, IV_V3)
	const v3Read = sealV3(PHRASE, phEoa, PASSCODE, SALT_V3, IV_V3)
	const v4Sealed = sealV4(PHRASE, PASSCODE, SALT_V4, IV_V4)
	const v4Bad = sealV4(BAD_PHRASE, PASSCODE, SALT_BAD, IV_BAD)

	const envelope = [
		{
			id: 'SEAL-V4-01',
			kind: 'seal_v4',
			note: 'V4 seal with fixed salt and IV reproduces the bytes; the envelope has no eoa',
			phrase: PHRASE,
			passcode: PASSCODE,
			salt: hexOf(SALT_V4),
			iv: hexOf(IV_V4),
			expect: { envelope: v4Sealed, keys: ['alg', 'ct', 'iv', 'kdf', 'mode', 'salt', 'v'] },
		},
		{
			id: 'AAD-V4-02',
			kind: 'aad',
			note: 'the V4 AAD bytes are the version and KDF only, with no account',
			expect: { v4: AAD_V4, v4Hex: hexOf(Buffer.from(AAD_V4, 'utf8')) },
		},
		{
			id: 'OPEN-V3-READ-03',
			kind: 'open',
			note: 'a legacy V3 record reads with the correct passcode; the account is derived from the phrase',
			envelope: v3Read,
			passcode: PASSCODE,
			expect: { code: 'ok', phrase: PHRASE, eoa: phEoa },
		},
		{
			id: 'OPEN-V3-EOA-NOT-COMPARED-04',
			kind: 'open',
			note: 'the envelope eoa only rebuilds the AAD; a derived address that differs from it is not an error',
			envelope: otherSealed,
			passcode: PASSCODE,
			expect: { code: 'ok', phrase: PHRASE, eoa: phEoa },
		},
		{
			id: 'OPEN-V3-AAD-EOA-05',
			kind: 'open',
			note: 'the ciphertext is bound to the envelope eoa: an edited eoa breaks the AAD',
			envelope: { ...v3Read, eoa: OTHER_EOA },
			passcode: PASSCODE,
			expect: { code: 'unlock_failed' },
		},
		{
			id: 'OPEN-V4-ROUNDTRIP-06',
			kind: 'open',
			note: 'V4 round trip with the correct passcode',
			envelope: v4Sealed,
			passcode: PASSCODE,
			expect: { code: 'ok', phrase: PHRASE, eoa: phEoa },
		},
		{
			id: 'OPEN-V4-WRONG-PASSCODE-07',
			kind: 'open',
			note: 'wrong six-digit passcode',
			envelope: v4Sealed,
			passcode: WRONG_PASSCODE,
			expect: { code: 'unlock_failed' },
		},
		{
			id: 'OPEN-V4-TAMPERED-CT-08',
			kind: 'open',
			note: 'one flipped bit in the ciphertext',
			envelope: { ...v4Sealed, ct: tamperFirstByte(v4Sealed.ct) },
			passcode: PASSCODE,
			expect: { code: 'unlock_failed' },
		},
		{
			id: 'OPEN-V4-AAD-V3-STYLE-09',
			kind: 'open',
			note: 'a V4 envelope whose ciphertext was sealed under the V3-style AAD (with an eoa) must not open',
			envelope: {
				...v4Sealed,
				ct: b64(gcmSeal(deriveKey(PASSCODE, SALT_V4), IV_V4, Buffer.from(AAD_V3_PREFIX + phEoa, 'utf8'), PHRASE)),
			},
			passcode: PASSCODE,
			expect: { code: 'unlock_failed' },
		},
		{
			id: 'OPEN-V4-NOT-A-MNEMONIC-10',
			kind: 'open',
			note: 'decrypts, but the content is not a qualified mnemonic (invalid checksum)',
			envelope: v4Bad,
			passcode: PASSCODE,
			expect: { code: 'verify_failed' },
		},
		{
			id: 'OPEN-UNKNOWN-V5-11',
			kind: 'open',
			note: 'unknown version is refused before any decryption (even with the wrong passcode)',
			envelope: { ...v4Sealed, v: 5 },
			passcode: WRONG_PASSCODE,
			expect: { code: 'bad_request' },
		},
		{
			id: 'OPEN-UNKNOWN-V2-12',
			kind: 'open',
			note: 'version 2 is refused before any decryption',
			envelope: { ...v4Sealed, v: 2 },
			passcode: PASSCODE,
			expect: { code: 'bad_request' },
		},
		{
			id: 'OPEN-V4-BAD-PARAM-13',
			kind: 'open',
			note: 'a wrong kdf parameter string is refused before decryption',
			envelope: { ...v4Sealed, kdf: 'pbkdf2' },
			passcode: PASSCODE,
			expect: { code: 'bad_request' },
		},
		{
			id: 'OPEN-LEGACY-V1-14',
			kind: 'open',
			note: 'a legacy PBKDF2 record is refused before decryption',
			envelope: { v: 1, mode: 'passcode', eoa: phEoa, kdf: 'PBKDF2-HMAC-SHA256/600000/32', salt: b64(SALT_V3), iv: b64(IV_V3), ct: v3Read.ct },
			passcode: PASSCODE,
			expect: { code: 'bad_request' },
		},
		{
			id: 'OPEN-NON-OBJECT-15',
			kind: 'open',
			note: 'a non-object input',
			envelope: 'oops',
			passcode: PASSCODE,
			expect: { code: 'bad_request' },
		},
		{
			id: 'REQ-CIPHER-AND-PHRASE-16',
				kind: 'request_shape',
				note: 'one request carrying both cipher and phrase is refused (bad_request), nothing is written (J429, both ends refuse)',
				request: { reqId: 1, command: 'pwaWalletSync', cipher: v4Sealed, passcode: '482913', phrase: 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about' },
				expect: { code: 'bad_request', written: false },
			},
			{
				id: 'OPEN-NO-PASSCODE-16',
			kind: 'open',
			note: 'no passcode: no decryption attempt',
			envelope: v4Sealed,
			passcode: null,
			expect: { code: 'passcode_not_provided' },
		},
	]

	const offerFixture = JSON.parse(fs.readFileSync(OFFER_FIXTURE, 'utf8'))
	const positive = offerFixture.cases.find((c) => c.id === 'positive_v4_offer')
	if (!positive) throw new Error('positive_v4_offer missing from the shared offer fixture')
	const offer = positive.offer
	const offerText = JSON.stringify(offer)
	const caller = new Wallet('0x' + '11'.repeat(32))
	if (caller.address.toLowerCase() !== offer.from.toLowerCase()) throw new Error('shared offer fixture signer mismatch')
	const signMessage = await caller.signMessage(offerText)
	if (verifyMessage(offerText, signMessage).toLowerCase() !== caller.address.toLowerCase()) throw new Error('outer signature check failed')
	const tampered = offerText.replace(offer.callId, 'c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3')

	const verifyEnvelope = [
		{
			id: 'VERIFY-TEXT-ACCEPT-01',
			note: 'the outer signature covers text; from equals the outer signer; the inner offer verifies',
			envelope: { text: offerText, signMessage, from: caller.address },
			expect: 'accept',
			callId: offer.callId,
		},
		{
			id: 'VERIFY-MESSAGE-ONLY-REJECT-02',
			note: 'an envelope that carries message and no text is refused',
			envelope: { message: offerText, signMessage, from: caller.address },
			expect: 'reject',
		},
		{
			id: 'VERIFY-NO-FROM-REJECT-03',
			note: 'envelope.from is required',
			envelope: { text: offerText, signMessage },
			expect: 'reject',
		},
		{
			id: 'VERIFY-TAMPERED-TEXT-REJECT-04',
			note: 'the text changed after signing',
			envelope: { text: tampered, signMessage, from: caller.address },
			expect: 'reject',
		},
		{
			id: 'VERIFY-FROM-NOT-SIGNER-REJECT-05',
			note: 'from is not the outer signer',
			envelope: { text: offerText, signMessage, from: OTHER_EOA },
			expect: 'reject',
		},
	]

	const vectors = {
		schema: 'beamio-sync-shared-vectors/v1',
		warning: 'TEST ONLY. Synthetic inputs: the public BIP-39 test mnemonic, fixed salts and IVs, and the test keys of the in-repo shared offer fixture. Never use for accounts or production.',
		generator: 'scripts/gen-sync-shared-vectors.js',
		kdf: KDF,
		argon2: ARGON2,
		publicTestMnemonic: PHRASE,
		derivedEoa: phEoa,
		passcode: PASSCODE,
		wrongPasscode: WRONG_PASSCODE,
		aad: { v3Prefix: AAD_V3_PREFIX, v4: AAD_V4 },
		envelope,
		verifyEnvelope,
	}
	const json = JSON.stringify(vectors, null, 2) + '\n'
	fs.mkdirSync(OUT_DIR, { recursive: true })
	fs.writeFileSync(OUT_JSON, json)
	fs.writeFileSync(OUT_SUMS, `${sha256Hex(Buffer.from(json, 'utf8'))}  sync-shared-v1.json\n`)
	process.stdout.write(`wrote ${path.relative(ROOT, OUT_JSON)} (${envelope.length} envelope cases, ${verifyEnvelope.length} verify cases)\n`)
}

main().catch((e) => {
	process.stderr.write(`${e && e.stack ? e.stack : e}\n`)
	process.exit(1)
})
