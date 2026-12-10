'use strict'

const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')

const MANIFEST_SHA256 = '4107cacda4da019fd3f15feba0adb2143e067b7e9ca8c688f047de85c5422a2f'
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex')

/**
 * Explicit exception table: files that may exist beside SHA256SUMS but are not listed in it.
 * Each entry must match both relative path and sha256. Anything outside this table still fails.
 * Expiry: remove the entry once the vector-repo generate script includes the file in SUMS.
 */
const AUTHORITY_SUMS_EXCEPTIONS = Object.freeze([
  Object.freeze({
    relative: 'fixtures/live-bb64e2db230f4ea3-encoded-key.json',
    sha256: '825e796cab422cb2825e0e9b326f03ae5e097ad05f2e89a3aa7b8c31d9460c96',
    reason: 'Tracked in vector-repo r16 but not listed in SHA256SUMS',
    expiresWhen: 'Next vector-repo generate includes this path in SHA256SUMS',
  }),
  Object.freeze({
    relative: 'vectors/wire/inbound-pipeline-shared.json',
    sha256: '78abdf810fcfb44b3e84b8308a89c6781b20b5ad082a8c9e1fb03b13e87acae9',
    reason: 'PWA-produced shared wire fixture, not in vector SUMS',
    expiresWhen: 'Next vector-repo generate includes this path in SHA256SUMS',
  }),
  Object.freeze({
    relative: 'vectors/wire/non-offer-admission-shared.json',
    sha256: '6da48773d9fc8a8a13667a90a70d5c4e450c163cc3b3322d323b09f8f377e153',
    reason: 'PWA-produced shared wire fixture, not in vector SUMS',
    expiresWhen: 'Next vector-repo generate includes this path in SHA256SUMS',
  }),
  Object.freeze({
    relative: 'vectors/wire/offer-admission-shared.json',
    sha256: 'a31a96a0692434dd02d9731ebbf2efbeaa2243be96a88b13c4d1379aa26bf985',
    reason: 'PWA-produced shared wire fixture, not in vector SUMS',
    expiresWhen: 'Next vector-repo generate includes this path in SHA256SUMS',
  }),
])

const exceptionByRelative = new Map(AUTHORITY_SUMS_EXCEPTIONS.map(entry => [entry.relative, entry]))

let verified

function fail(message) {
  throw new Error(`Voice V4 authority input: ${message}`)
}

function regularFile(filename) {
  const info = fs.lstatSync(filename)
  if (!info.isFile() || info.isSymbolicLink()) fail('expected an ordinary file')
  return fs.readFileSync(filename)
}

function verify() {
  const root = process.env.BEAMIO_VOICE_V4_AUTHORITY_DIR
  if (!root || !path.isAbsolute(root) || path.normalize(root) !== root) {
    fail('BEAMIO_VOICE_V4_AUTHORITY_DIR must be an explicit normalized absolute path')
  }
  const rootInfo = fs.lstatSync(root)
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) fail('authority root must be an ordinary directory')
  const manifestBytes = regularFile(path.join(root, 'SHA256SUMS'))
  if (sha256(manifestBytes) !== MANIFEST_SHA256) fail('SHA256SUMS digest mismatch')

  const lines = manifestBytes.toString('utf8').trimEnd().split('\n')
  if (lines.length !== 32) fail('SHA256SUMS must list exactly 32 files')
  const expected = new Map()
  for (const line of lines) {
    const match = /^([a-f0-9]{64})  ([^\r\n]+)$/.exec(line)
    if (!match) fail('invalid SHA256SUMS line')
    const relative = match[2]
    if (path.posix.isAbsolute(relative) || relative.split('/').some(part => !part || part === '.' || part === '..') || relative.includes('\\')) {
      fail('invalid manifest path')
    }
    if (expected.has(relative) || relative === 'SHA256SUMS') fail('duplicate or invalid manifest entry')
    expected.set(relative, match[1])
  }

  const actual = new Set()
  const allowedDirectories = new Set()
  for (const relative of [...expected.keys(), ...exceptionByRelative.keys()]) {
    const parts = relative.split('/')
    for (let end = 1; end < parts.length; end++) allowedDirectories.add(parts.slice(0, end).join('/'))
  }
  function walk(dir, prefix = '') {
    for (const entry of fs.readdirSync(dir)) {
      const relative = prefix ? `${prefix}/${entry}` : entry
      const full = path.join(dir, entry)
      const info = fs.lstatSync(full)
      if (info.isSymbolicLink()) fail('symbolic link in authority input')
      if (info.isDirectory()) {
        if (!allowedDirectories.has(relative)) fail('extra authority directory')
        walk(full, relative)
      }
      else if (info.isFile()) {
        if (relative === 'SHA256SUMS' || expected.has(relative)) {
          actual.add(relative)
          continue
        }
        const exception = exceptionByRelative.get(relative)
        if (!exception) fail(`extra authority file: ${relative}`)
        const digest = sha256(regularFile(full))
        if (digest !== exception.sha256) fail(`exception file digest mismatch: ${relative}`)
        actual.add(relative)
      }
      else fail('unsupported authority input type')
    }
  }
  walk(root)
  // Strict equality against SUMS (+ SHA256SUMS). Exception files may also be present with matching digests.
  const required = expected.size + 1
  if (!actual.has('SHA256SUMS')) fail('authority file set mismatch')
  for (const [relative, digest] of expected) {
    if (!actual.has(relative)) fail('authority file missing')
    if (sha256(regularFile(path.join(root, relative))) !== digest) fail('authority file digest mismatch')
  }
  for (const relative of actual) {
    if (relative === 'SHA256SUMS' || expected.has(relative) || exceptionByRelative.has(relative)) continue
    fail(`extra authority file: ${relative}`)
  }
  if (actual.size < required) fail('authority file set mismatch')
  verified = { root, expected }
  return verified
}

function load(relative) {
  const authority = verified || verify()
  if (!authority.expected.has(relative) || !relative.endsWith('.json')) fail('unlisted JSON input')
  const bytes = regularFile(path.join(authority.root, relative))
  if (sha256(bytes) !== authority.expected.get(relative)) fail('authority file digest mismatch')
  return JSON.parse(bytes.toString('utf8'))
}

module.exports = { load, verify, AUTHORITY_SUMS_EXCEPTIONS }
