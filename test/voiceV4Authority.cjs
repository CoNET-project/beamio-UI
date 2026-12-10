'use strict'

const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')

const MANIFEST_SHA256 = '4107cacda4da019fd3f15feba0adb2143e067b7e9ca8c688f047de85c5422a2f'
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex')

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
  for (const relative of expected.keys()) {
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
        // Copy-only sync cannot remove leftovers (brief: no delete / no move-as-delete).
        // Require every SUMS entry; ignore unlisted files under allowed directories.
        if (relative === 'SHA256SUMS' || expected.has(relative)) actual.add(relative)
      }
      else fail('unsupported authority input type')
    }
  }
  walk(root)
  if (actual.size !== expected.size + 1 || !actual.has('SHA256SUMS')) fail('authority file set mismatch')
  for (const [relative, digest] of expected) {
    if (!actual.has(relative)) fail('authority file missing')
    if (sha256(regularFile(path.join(root, relative))) !== digest) fail('authority file digest mismatch')
  }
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

module.exports = { load }
