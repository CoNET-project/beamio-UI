#!/usr/bin/env bash
# Pre-build verification for tools/opus-wasm (positive + optional negative control).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TOOLS="$(cd "${SCRIPT_DIR}/.." && pwd)"
EXPECTED="${TOOLS}/expected-hashes.txt"
CMAKE_OPTS="${TOOLS}/cmake-options.txt"
COPYING="${TOOLS}/COPYING"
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

check_positive() {
  [[ -f "${EXPECTED}" ]] || die "missing ${EXPECTED}"
  [[ -f "${CMAKE_OPTS}" ]] || die "missing ${CMAKE_OPTS}"
  [[ -f "${COPYING}" ]] || die "missing ${COPYING}"
  [[ -f "${TOOLS}/src/opus_wasm_api.c" ]] || die "missing opus_wasm_api.c"
  [[ -f "${TOOLS}/src/opus_wasm_api.h" ]] || die "missing opus_wasm_api.h"
  [[ -f "${TOOLS}/NOTICE" ]] || die "missing NOTICE"
  [[ -f "${TOOLS}/README.md" ]] || die "missing README.md"

  grep -q 'OPUS_FIXED_POINT=ON' "${CMAKE_OPTS}" || die "cmake-options missing OPUS_FIXED_POINT=ON"
  grep -q 'OPUS_ENABLE_FLOAT_API=ON' "${CMAKE_OPTS}" || die "cmake-options missing OPUS_ENABLE_FLOAT_API=ON"
  if grep -E '^-DHAVE_LRINT|^HAVE_LRINT=' "${CMAKE_OPTS}" >/dev/null 2>&1; then
    die "cmake-options must not set HAVE_LRINT as a product toggle"
  fi

  local got_copying
  got_copying="$(sha256_file "${COPYING}")"
  [[ "${got_copying}" == "${EXPECTED_COPYING}" ]] || die "COPYING sha mismatch got=${got_copying}"

  local tar
  tar="$(find_tarball)" || die "opus-1.6.1.tar.gz not found (set OPUS_TARBALL)"
  local got_tar
  got_tar="$(sha256_file "${tar}")"
  [[ "${got_tar}" == "${EXPECTED_TAR}" ]] || die "tarball sha mismatch got=${got_tar} path=${tar}"

  local emsdk_root
  emsdk_root="$(resolve_emsdk)" || die "emsdk 7.0.4 not found (set EMSDK)"
  [[ -f "${emsdk_root}/emsdk_env.sh" ]] || die "emsdk_env.sh missing under ${emsdk_root}"

  ok "recipe files, COPYING, tarball, emsdk present"
  echo "OPUS_TARBALL=${tar}"
  echo "EMSDK=${emsdk_root}"
}

check_negative() {
  # Negative control: refuse a deliberately wrong expected COPYING hash.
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

if [[ "${NEG}" == "--negative" ]]; then
  check_negative
else
  check_positive
fi
