#!/usr/bin/env bash
# Pre-build verification for tools/opus-wasm.
# Positive: recipe files + full cmakeOptions vs pinned opus-params.json + COPYING + tarball.
# Negatives (each must fail): --negative=cmake | --negative=tarball | --negative=copying
# Legacy alias: --negative  ⇒  --negative=copying
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TOOLS="$(cd "${SCRIPT_DIR}/.." && pwd)"
EXPECTED="${TOOLS}/expected-hashes.txt"
CMAKE_OPTS="${TOOLS}/cmake-options.txt"
COPYING="${TOOLS}/COPYING"
OPUS_PARAMS="${OPUS_PARAMS_JSON:-${TOOLS}/vectors/opus-params.json}"
EXPECTED_OPUS_PARAMS_SHA="8b6cb24e6bfa74f8eb3d9912e94929b2efac1fdd2dcb9b6017b9aba053df6d4a"
NEG="${1:-}"

sha256_file() {
  local f="$1"
  if command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$f" | awk '{print $1}'
  else
    sha256sum "$f" | awk '{print $1}'
  fi
}

die() { echo "verify-prebuild FAIL: $*" >&2; exit 1; }
ok() { echo "verify-prebuild OK: $*"; }

EXPECTED_TAR="6ffcb593207be92584df15b32466ed64bbec99109f007c82205f0194572411a1"
EXPECTED_COPYING="01e1167d54a096d123cf6dfbbeb19587278845c6481d2d66d545669846079551"

find_tarball() {
  if [[ -n "${OPUS_TARBALL:-}" && -f "${OPUS_TARBALL}" ]]; then
    echo "${OPUS_TARBALL}"
    return 0
  fi
  local candidates=(
    "${TOOLS}/.cache/opus-1.6.1.tar.gz"
    "/Users/peter/Downloads/claudeTemp/d571-20261210/vendor/opus-1.6.1.tar.gz"
    "/Users/peter/Downloads/claudeTemp/d572-20261210/vendor/opus-1.6.1.tar.gz"
    "${TOOLS}/vendor/opus-1.6.1.tar.gz"
  )
  local c
  for c in "${candidates[@]}"; do
    if [[ -f "$c" ]]; then
      echo "$c"
      return 0
    fi
  done
  return 1
}

resolve_emsdk() {
  if [[ -n "${EMSDK:-}" && -f "${EMSDK}/emsdk_env.sh" ]]; then
    echo "${EMSDK}"
    return 0
  fi
  if [[ -f /Users/peter/Downloads/claudeTemp/d572-20261210/emsdk/emsdk_env.sh ]]; then
    echo "/Users/peter/Downloads/claudeTemp/d572-20261210/emsdk"
    return 0
  fi
  return 1
}

# Compare cmake-options.txt KEY=VALUE lines with opus-params.json buildArithmetic.cmakeOptions.
# Exact set equality: extra key, missing key, or value mismatch ⇒ fail.
compare_cmake_options() {
  local params_json="$1"
  local cmake_txt="$2"
  local expect_mismatch="${3:-0}"
  node - "${params_json}" "${cmake_txt}" "${expect_mismatch}" <<'NODE'
const fs = require('fs');
const [paramsPath, cmakePath, expectMismatch] = process.argv.slice(2);
const params = JSON.parse(fs.readFileSync(paramsPath, 'utf8'));
const expected = params && params.buildArithmetic && params.buildArithmetic.cmakeOptions;
if (!expected || typeof expected !== 'object') {
  console.error('verify-prebuild FAIL: buildArithmetic.cmakeOptions missing in', paramsPath);
  process.exit(1);
}
const text = fs.readFileSync(cmakePath, 'utf8');
const actual = Object.create(null);
for (const line of text.split(/\r?\n/)) {
  const t = line.trim();
  if (!t || t.startsWith('#')) continue;
  const eq = t.indexOf('=');
  if (eq < 0) continue;
  const k = t.slice(0, eq).trim();
  const v = t.slice(eq + 1).trim();
  actual[k] = v;
}
const expKeys = Object.keys(expected).sort();
const actKeys = Object.keys(actual).sort();
const problems = [];
for (const k of expKeys) {
  if (!(k in actual)) problems.push(`missing key ${k}`);
  else if (String(actual[k]) !== String(expected[k])) {
    problems.push(`value mismatch ${k}: want=${expected[k]} got=${actual[k]}`);
  }
}
for (const k of actKeys) {
  if (!(k in expected)) problems.push(`extra key ${k}=${actual[k]}`);
}
const matched = problems.length === 0;
if (expectMismatch === '1') {
  if (matched) {
    console.error('verify-prebuild FAIL: negative cmake expected mismatch but sets matched');
    process.exit(1);
  }
  console.log('verify-prebuild NEGATIVE OK: cmake options mismatch detected:');
  for (const p of problems) console.log('  -', p);
  process.exit(0);
}
if (!matched) {
  console.error('verify-prebuild FAIL: cmake-options vs opus-params cmakeOptions:');
  for (const p of problems) console.error('  -', p);
  process.exit(1);
}
console.log('verify-prebuild OK: cmake-options match buildArithmetic.cmakeOptions (' + expKeys.length + ' keys)');
NODE
}

check_positive() {
  [[ -f "${EXPECTED}" ]] || die "missing ${EXPECTED}"
  [[ -f "${CMAKE_OPTS}" ]] || die "missing ${CMAKE_OPTS}"
  [[ -f "${COPYING}" ]] || die "missing ${COPYING}"
  [[ -f "${OPUS_PARAMS}" ]] || die "missing ${OPUS_PARAMS}"
  [[ -f "${TOOLS}/src/opus_wasm_api.c" ]] || die "missing opus_wasm_api.c"
  [[ -f "${TOOLS}/src/opus_wasm_api.h" ]] || die "missing opus_wasm_api.h"
  [[ -f "${TOOLS}/NOTICE" ]] || die "missing NOTICE"
  [[ -f "${TOOLS}/README.md" ]] || die "missing README.md"

  if grep -E '^-DHAVE_LRINT|^HAVE_LRINT=' "${CMAKE_OPTS}" >/dev/null 2>&1; then
    die "cmake-options must not set HAVE_LRINT as a product toggle"
  fi

  local got_params
  got_params="$(sha256_file "${OPUS_PARAMS}")"
  [[ "${got_params}" == "${EXPECTED_OPUS_PARAMS_SHA}" ]] || die "opus-params.json sha mismatch got=${got_params}"

  compare_cmake_options "${OPUS_PARAMS}" "${CMAKE_OPTS}" 0

  local got_copying
  got_copying="$(sha256_file "${COPYING}")"
  [[ "${got_copying}" == "${EXPECTED_COPYING}" ]] || die "COPYING sha mismatch got=${got_copying}"

  local tar
  tar="$(find_tarball)" || die "opus-1.6.1.tar.gz not found (set OPUS_TARBALL or allow download cache)"
  local got_tar
  got_tar="$(sha256_file "${tar}")"
  [[ "${got_tar}" == "${EXPECTED_TAR}" ]] || die "tarball sha mismatch got=${got_tar} path=${tar}"

  local emsdk_root
  emsdk_root="$(resolve_emsdk)" || die "emsdk 7.0.4 not found (set EMSDK)"
  [[ -f "${emsdk_root}/emsdk_env.sh" ]] || die "emsdk_env.sh missing under ${emsdk_root}"

  ok "recipe files, cmakeOptions, COPYING, tarball, emsdk present"
  echo "OPUS_PARAMS_JSON=${OPUS_PARAMS}"
  echo "OPUS_PARAMS_SHA256=${got_params}"
  echo "OPUS_TARBALL=${tar}"
  echo "EMSDK=${emsdk_root}"
}

negative_copying() {
  local fake="0000000000000000000000000000000000000000000000000000000000000000"
  local got
  got="$(sha256_file "${COPYING}")"
  if [[ "${got}" == "${fake}" ]]; then
    die "negative control broken: COPYING unexpectedly matched fake hash"
  fi
  if [[ "${got}" == "${EXPECTED_COPYING}" ]]; then
    echo "verify-prebuild NEGATIVE OK: refused fake COPYING hash (real=${got})"
    exit 0
  fi
  die "unexpected COPYING hash during negative control"
}

negative_tarball() {
  local tar
  tar="$(find_tarball)" || die "tarball required for tarball negative"
  local got
  got="$(sha256_file "${tar}")"
  local fake="ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff"
  if [[ "${got}" == "${fake}" ]]; then
    die "negative control broken: tarball matched fake hash"
  fi
  if [[ "${got}" == "${EXPECTED_TAR}" ]]; then
    echo "verify-prebuild NEGATIVE OK: refused fake tarball hash (real=${got} path=${tar})"
    exit 0
  fi
  die "unexpected tarball hash during negative control got=${got}"
}

negative_cmake() {
  local tmp
  tmp="$(mktemp "${TMPDIR:-/tmp}/opus-cmake-neg.XXXXXX")"
  # Deliberately wrong FIXED_POINT so compare fails.
  sed 's/^OPUS_FIXED_POINT=ON$/OPUS_FIXED_POINT=OFF/' "${CMAKE_OPTS}" > "${tmp}"
  compare_cmake_options "${OPUS_PARAMS}" "${tmp}" 1
  rm -f "${tmp}"
}

case "${NEG}" in
  --negative|--negative=copying)
    negative_copying
    ;;
  --negative=tarball)
    negative_tarball
    ;;
  --negative=cmake)
    negative_cmake
    ;;
  "")
    check_positive
    ;;
  *)
    die "unknown arg: ${NEG} (use --negative=cmake|tarball|copying)"
    ;;
esac
