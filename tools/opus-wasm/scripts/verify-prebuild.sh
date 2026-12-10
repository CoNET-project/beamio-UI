#!/usr/bin/env bash
# Formal pre-build gate for tools/opus-wasm. The generated manifest is the
# authority for the 19 vector-backed CMake options; build-opus-wasm.sh passes
# exactly the matching cmake-options.txt entries as its -D arguments.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TOOLS="$(cd "${SCRIPT_DIR}/.." && pwd)"
MANIFEST="${TOOLS}/formal-cmake-options.json"
MANIFEST_SHA="${TOOLS}/formal-cmake-options.sha256"
CMAKE_OPTS="${TOOLS}/cmake-options.txt"
COPYING="${TOOLS}/COPYING"
EXPECTED="${TOOLS}/expected-hashes.txt"

sha256_file() {
	shasum -a 256 "$1" | awk '{print $1}'
}

die() { echo "verify-prebuild FAIL: $*" >&2; exit 1; }

[[ $# -eq 0 ]] || die "this formal pre-build gate accepts no arguments"
[[ -f "${MANIFEST}" ]] || die "missing generated formal CMake manifest"
[[ -f "${MANIFEST_SHA}" ]] || die "missing generated formal CMake manifest sha"
[[ -f "${CMAKE_OPTS}" ]] || die "missing cmake-options.txt"
[[ -f "${COPYING}" ]] || die "missing COPYING"
[[ -f "${EXPECTED}" ]] || die "missing expected-hashes.txt"
[[ -f "${TOOLS}/src/opus_wasm_api.c" ]] || die "missing opus_wasm_api.c"
[[ -f "${TOOLS}/src/opus_wasm_api.h" ]] || die "missing opus_wasm_api.h"
[[ -f "${TOOLS}/NOTICE" ]] || die "missing NOTICE"
[[ -f "${TOOLS}/README.md" ]] || die "missing README.md"

node - "${MANIFEST}" "${MANIFEST_SHA}" "${CMAKE_OPTS}" "${SCRIPT_DIR}/build-opus-wasm.sh" "${EXPECTED}" <<'NODE'
'use strict';
const fs = require('node:fs');
const crypto = require('node:crypto');
const [manifestPath, manifestShaPath, cmakePath, buildPath, expectedHashesPath] = process.argv.slice(2);
const sha = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const fail = (message) => { console.error('verify-prebuild FAIL: ' + message); process.exit(1); };
let manifestBytes, manifest, shaText, cmakeText, buildText, expectedText;
try {
  manifestBytes = fs.readFileSync(manifestPath);
  manifest = JSON.parse(manifestBytes.toString('utf8'));
  shaText = fs.readFileSync(manifestShaPath, 'utf8');
  cmakeText = fs.readFileSync(cmakePath, 'utf8');
  buildText = fs.readFileSync(buildPath, 'utf8');
  expectedText = fs.readFileSync(expectedHashesPath, 'utf8');
} catch (error) { fail(error.message); }
const shaMatch = /^([0-9a-f]{64})  formal-cmake-options\.json\n$/.exec(shaText);
if (!shaMatch || shaMatch[1] !== sha(manifestBytes)) fail('generated manifest sha mismatch');
if (manifest.schema !== 'beamio-opus-formal-cmake/v1') fail('unsupported manifest schema');
if (manifest.authority?.repository !== 'CoNET-project/beamio-chat-sdk'
  || manifest.authority?.commit !== '93062c1c0c817b28118714652cad2d17650bae28'
  || manifest.authority?.tree !== '1dd9c07cea40cf8307e8a053c035100b72d8a265'
  || manifest.authority?.generatorSha256 !== 'c438d566e212d40a91d4d5019b71638abf3d26281332e3b17fe128651e216f7a'
  || manifest.authority?.moduleSha256 !== '2f9515774d207b7ad973262c5df2caea9f1e4fe4a8fac8dde6f78f68f003d18e'
  || manifest.authority?.vectorSha256 !== '8b6cb24e6bfa74f8eb3d9912e94929b2efac1fdd2dcb9b6017b9aba053df6d4a') {
  fail('authority provenance does not match the approved source');
}
const expected = manifest.cmakeOptions;
if (!expected || typeof expected !== 'object' || Array.isArray(expected)) fail('cmakeOptions missing');
const expectedKeys = Object.keys(expected).sort();
if (expectedKeys.length !== 19 || new Set(expectedKeys).size !== 19) fail('formal manifest must contain exactly 19 unique keys');
const actual = Object.create(null);
const lines = cmakeText.split(/\r?\n/);
for (let index = 0; index < lines.length; index++) {
  const line = lines[index].trim();
  if (!line || line.startsWith('#')) continue;
  const match = /^([A-Z][A-Z0-9_]*)=(ON|OFF|Release)$/.exec(line);
  if (!match) fail(`invalid cmake-options entry at line ${index + 1}`);
  const [, key, value] = match;
  if (Object.hasOwn(actual, key)) fail(`duplicate cmake-options key ${key}`);
  actual[key] = value;
}
const actualKeys = Object.keys(actual).sort();
if (actualKeys.length !== expectedKeys.length) fail(`actual -D option count ${actualKeys.length}; expected 19`);
for (const key of expectedKeys) {
  if (!Object.hasOwn(actual, key)) fail(`missing actual -D key ${key}`);
  if (actual[key] !== expected[key]) fail(`actual -D value mismatch ${key}`);
}
for (const key of actualKeys) if (!Object.hasOwn(expected, key)) fail(`unapproved actual -D key ${key}`);
if (expected.OPUS_FIXED_POINT !== 'ON' || expected.OPUS_FAST_MATH !== 'OFF' || expected.CMAKE_BUILD_TYPE !== 'Release') {
  fail('fixed-point, no-fast-math, or Release invariant mismatch');
}
if (!buildText.includes('CMAKE_OPTION_ARGS+=(-D"${line}")')
  || !buildText.includes('"${CMAKE_OPTION_ARGS[@]}"')) {
  fail('build script does not pass the verified cmake-options entries as its -D arguments');
}
const pinned = Object.create(null);
for (const [index, raw] of expectedText.split(/\r?\n/).entries()) {
  const line = raw.trim();
  if (!line || line.startsWith('#')) continue;
  const match = /^([0-9a-f]{64})  ([A-Za-z0-9._-]+)$/.exec(line);
  if (!match) fail(`invalid expected hash at line ${index + 1}`);
  const [, digest, label] = match;
  if (Object.hasOwn(pinned, label)) fail(`duplicate expected hash label ${label}`);
  pinned[label] = digest;
}
const expectedPins = {
  'opus-1.6.1.tar.gz': '6ffcb593207be92584df15b32466ed64bbec99109f007c82205f0194572411a1',
  COPYING: '01e1167d54a096d123cf6dfbbeb19587278845c6481d2d66d545669846079551',
  'opus_wasm.wasm': 'b2e4da9292fa5007237b1f71f41bc0e2205885603d9a8a3670765c392a3c2dc1',
  'opus_wasm.mjs': 'ff55473f57c9d8bf6b5e267616b5c2116dbda7327ef2329a223dc439824ea6aa',
  'opus_wasm.js': '635d03d296445ff51ce44e65f5100359ef7e33a277e9d28ad9d7b81e63c44788',
};
if (Object.keys(pinned).length !== Object.keys(expectedPins).length) fail('expected-hashes.txt has missing or extra labels');
for (const [label, digest] of Object.entries(expectedPins)) {
  if (pinned[label] !== digest) fail(`expected golden pin mismatch for ${label}`);
}
console.log(`verify-prebuild OK: manifest sha ${sha(manifestBytes)}; ${expectedKeys.length} cmake-options and actual -D arguments match`);
NODE

EXPECTED_COPYING="01e1167d54a096d123cf6dfbbeb19587278845c6481d2d66d545669846079551"
got_copying="$(sha256_file "${COPYING}")"
[[ "${got_copying}" == "${EXPECTED_COPYING}" ]] || die "COPYING sha mismatch got=${got_copying}"

EXPECTED_TAR="6ffcb593207be92584df15b32466ed64bbec99109f007c82205f0194572411a1"
tar="${OPUS_TARBALL:-}"
if [[ -z "${tar}" || ! -f "${tar}" ]]; then
	tar="${TOOLS}/.cache/opus-1.6.1.tar.gz"
fi
[[ -f "${tar}" ]] || die "opus-1.6.1.tar.gz not found (set OPUS_TARBALL or provide the local cache)"
got_tar="$(sha256_file "${tar}")"
[[ "${got_tar}" == "${EXPECTED_TAR}" ]] || die "tarball sha mismatch got=${got_tar}"

[[ -n "${EMSDK:-}" && -f "${EMSDK}/emsdk_env.sh" ]] || die "EMSDK is unset or missing emsdk_env.sh (expected emsdk 7.0.4)"
echo "verify-prebuild OK: COPYING, pinned source tarball, and emsdk entry point present"
echo "OPUS_TARBALL=${tar}"
echo "OPUS_TARBALL_SHA256=${got_tar}"
echo "EMSDK=${EMSDK}"
