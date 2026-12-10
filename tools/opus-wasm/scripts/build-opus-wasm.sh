#!/usr/bin/env bash
# Sole entry point for building opus_wasm.wasm + opus_wasm.mjs (libopus 1.6.1 fixed_point).
# Mirrors d572-fixed flags for byte-identical artifacts. Do not invoke cmake/emcc/tar by hand.
#
# Source tarball:
#   - Default: download https://downloads.xiph.org/releases/opus/opus-1.6.1.tar.gz
#     into tools/opus-wasm/.cache/ (gitignored), then verify sha256.
#   - Optional: OPUS_TARBALL=/path/to/opus-1.6.1.tar.gz (same sha256 required).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TOOLS="$(cd "${SCRIPT_DIR}/.." && pwd)"

SOURCE_DATE_EPOCH="${SOURCE_DATE_EPOCH:-1768348800}"
export SOURCE_DATE_EPOCH
SOURCE_DATE_UTC="$(python3 - <<'PY'
import datetime
print(datetime.datetime.utcfromtimestamp(1768348800).strftime("%Y-%m-%dT%H:%M:%SZ"))
PY
)"

OUT_DIR="${OPUS_WASM_OUT:-${TOOLS}/dist}"
WORK_ROOT="${OPUS_WASM_WORK:-/Users/peter/Downloads/claudeTemp/d580-20261210/build-work}"
JOBS="${JOBS:-4}"
CACHE_DIR="${TOOLS}/.cache"
DOWNLOAD_URL="https://downloads.xiph.org/releases/opus/opus-1.6.1.tar.gz"

EXPECTED_WASM="b2e4da9292fa5007237b1f71f41bc0e2205885603d9a8a3670765c392a3c2dc1"
EXPECTED_MJS="ff55473f57c9d8bf6b5e267616b5c2116dbda7327ef2329a223dc439824ea6aa"
EXPECTED_TAR="6ffcb593207be92584df15b32466ed64bbec99109f007c82205f0194572411a1"

sha256_file() {
  local f="$1"
  if command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$f" | awk '{print $1}'
  else
    sha256sum "$f" | awk '{print $1}'
  fi
}

die() { echo "build-opus-wasm FAIL: $*" >&2; exit 1; }
log() { echo "build-opus-wasm: $*"; }

require_tarball_sha() {
  local path="$1"
  local got
  got="$(sha256_file "${path}")"
  [[ "${got}" == "${EXPECTED_TAR}" ]] || die "tarball sha ${got} want=${EXPECTED_TAR} path=${path}"
  echo "${got}"
}

# Resolve opus-1.6.1.tar.gz: OPUS_TARBALL wins; else download into .cache/ and verify.
resolve_tarball() {
  if [[ -n "${OPUS_TARBALL:-}" ]]; then
    [[ -f "${OPUS_TARBALL}" ]] || die "OPUS_TARBALL not a file: ${OPUS_TARBALL}"
    require_tarball_sha "${OPUS_TARBALL}" >/dev/null
    echo "${OPUS_TARBALL}"
    return 0
  fi

  local cache="${CACHE_DIR}/opus-1.6.1.tar.gz"
  if [[ -f "${cache}" ]]; then
    require_tarball_sha "${cache}" >/dev/null
    log "using cached tarball ${cache}"
    echo "${cache}"
    return 0
  fi

  mkdir -p "${CACHE_DIR}"
  local tmp="${cache}.partial"
  rm -f "${tmp}"
  log "download ${DOWNLOAD_URL} → ${cache}"
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL --retry 3 --retry-delay 2 -o "${tmp}" "${DOWNLOAD_URL}" \
      || die "curl download failed (network required for default source)"
  elif command -v wget >/dev/null 2>&1; then
    wget -q -O "${tmp}" "${DOWNLOAD_URL}" \
      || die "wget download failed (network required for default source)"
  else
    die "neither curl nor wget available to download opus tarball"
  fi
  require_tarball_sha "${tmp}" >/dev/null
  mv "${tmp}" "${cache}"
  echo "${cache}"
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

require_emcc_704() {
  command -v emcc >/dev/null 2>&1 || die "emcc not on PATH"
  local ver_line
  ver_line="$(emcc --version 2>/dev/null | head -n 1 || true)"
  [[ -n "${ver_line}" ]] || die "emcc --version produced no output"
  if ! grep -E '7\.0\.4' >/dev/null <<<"${ver_line}"; then
    die "emcc must be 7.0.4, got: ${ver_line}"
  fi
  log "emcc --version OK: ${ver_line}"
}

# --- preflight ---
bash "${SCRIPT_DIR}/verify-prebuild.sh" || die "verify-prebuild failed"

TARBALL="$(resolve_tarball)" || die "tarball not available"
got_tar="$(require_tarball_sha "${TARBALL}")"
log "tarball=${TARBALL} sha256=${got_tar}"

EMSDK_ROOT="$(resolve_emsdk)" || die "emsdk not found"
export EMSDK_PYTHON="${EMSDK_PYTHON:-/opt/homebrew/bin/python3.12}"
# shellcheck disable=SC1091
source "${EMSDK_ROOT}/emsdk_env.sh"
command -v emcmake >/dev/null 2>&1 || die "emcmake not on PATH"
require_emcc_704

mkdir -p "${WORK_ROOT}" "${OUT_DIR}"
EXTRACT_DIR="${WORK_ROOT}/vendor"
BUILD_ROOT="${WORK_ROOT}/build-tree"
WRAPPER_SRC="${TOOLS}/src"
rm -rf "${EXTRACT_DIR}" "${BUILD_ROOT}"
mkdir -p "${EXTRACT_DIR}" "${BUILD_ROOT}/opus"

log "extract ${TARBALL}"
tar -xzf "${TARBALL}" -C "${EXTRACT_DIR}"
OPUS_SRC="${EXTRACT_DIR}/opus-1.6.1"
[[ -d "${OPUS_SRC}" ]] || die "expected ${OPUS_SRC}"

# Same virtual prefixes as d572-fixed for path-independent object code.
PREFIX_MAP_FLAGS=(
  "-ffile-prefix-map=${OPUS_SRC}=/opus-src"
  "-ffile-prefix-map=${WRAPPER_SRC}=/opus-wrap"
  "-ffile-prefix-map=${BUILD_ROOT}=/opus-build"
  "-fdebug-prefix-map=${OPUS_SRC}=/opus-src"
  "-fdebug-prefix-map=${WRAPPER_SRC}=/opus-wrap"
  "-fdebug-prefix-map=${BUILD_ROOT}=/opus-build"
)

OPUS_BUILD="${BUILD_ROOT}/opus"
C_FLAGS="-O3 ${PREFIX_MAP_FLAGS[*]}"

log "emcmake configure FIXED_POINT"
emcmake cmake -S "${OPUS_SRC}" -B "${OPUS_BUILD}" \
  -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_C_FLAGS="${C_FLAGS}" \
  -DOPUS_FIXED_POINT=ON \
  -DOPUS_ENABLE_FLOAT_API=ON \
  -DOPUS_FLOAT_APPROX=OFF \
  -DOPUS_DRED=OFF \
  -DOPUS_OSCE=OFF \
  -DOPUS_DEEP_PLC=OFF \
  -DOPUS_CUSTOM_MODES=OFF \
  -DOPUS_FAST_MATH=OFF \
  -DOPUS_ASSERTIONS=OFF \
  -DOPUS_FIXED_POINT_DEBUG=OFF \
  -DOPUS_DNN_FLOAT_DEBUG=OFF \
  -DOPUS_CHECK_ASM=OFF \
  -DOPUS_FUZZING=OFF \
  -DOPUS_HARDENING=ON \
  -DOPUS_DISABLE_INTRINSICS=OFF \
  -DOPUS_VAR_ARRAYS=OFF \
  -DOPUS_USE_ALLOCA=ON \
  -DOPUS_NONTHREADSAFE_PSEUDOSTACK=OFF \
  -DOPUS_BUILD_SHARED_LIBRARY=OFF \
  -DOPUS_BUILD_TESTING=OFF \
  -DOPUS_BUILD_PROGRAMS=OFF \
  -DOPUS_INSTALL_PKG_CONFIG_MODULE=OFF \
  -DOPUS_INSTALL_CMAKE_CONFIG_MODULE=OFF

cmake -LA -N "${OPUS_BUILD}" | grep '^OPUS_' | tee "${OUT_DIR}/cmake-opus-cache.txt" || true

log "cmake build jobs=${JOBS}"
cmake --build "${OPUS_BUILD}" --parallel "${JOBS}"

[[ -f "${OPUS_BUILD}/libopus.a" ]] || die "libopus.a missing"

EXPORTED_FNS='["_opus_wasm_encoder_create","_opus_wasm_encoder_destroy","_opus_wasm_encoder_set_bitrate","_opus_wasm_encoder_set_inband_fec","_opus_wasm_encoder_set_packet_loss_perc","_opus_wasm_encoder_get_lookahead","_opus_wasm_encode","_opus_wasm_decoder_create","_opus_wasm_decoder_destroy","_opus_wasm_decode","_opus_wasm_strerror_code","_opus_wasm_packet_get_nb_samples","_malloc","_free"]'
RUNTIME_METHODS="['ccall','cwrap','HEAP8','HEAPU8','HEAP16','HEAPU16','HEAP32','HEAPU32','getValue','setValue','UTF8ToString']"

COMMON_FLAGS=(
  -O3
  -g0
  "${PREFIX_MAP_FLAGS[@]}"
  -I"${WRAPPER_SRC}"
  -I"${OPUS_SRC}/include"
  "${WRAPPER_SRC}/opus_wasm_api.c"
  "${OPUS_BUILD}/libopus.a"
  -sUSE_PTHREADS=0
  -sALLOW_MEMORY_GROWTH=1
  -sINITIAL_MEMORY=16777216
  -sSTACK_SIZE=1048576
  -sENVIRONMENT=web,worker,node
  -sEXPORTED_FUNCTIONS="${EXPORTED_FNS}"
  -sEXPORTED_RUNTIME_METHODS="${RUNTIME_METHODS}"
  -sNO_EXIT_RUNTIME=1
  -sFILESYSTEM=0
  -sASSERTIONS=0
  -Wno-limited-postlink-optimizations
)

log "emcc link classic JS+WASM"
emcc "${COMMON_FLAGS[@]}" \
  -sMODULARIZE=1 \
  -sEXPORT_NAME=createOpusModule \
  -o "${OUT_DIR}/opus_wasm.js"

log "emcc link ES module"
emcc "${COMMON_FLAGS[@]}" \
  -sMODULARIZE=1 \
  -sEXPORT_ES6=1 \
  -sEXPORT_NAME=createOpusModule \
  -o "${OUT_DIR}/opus_wasm.mjs"

STACK_PROT="$(cmake -LA -N "${OPUS_BUILD}" | awk -F= '/^OPUS_STACK_PROTECTOR:/{print $2}')"

python3 - <<PY
from pathlib import Path
out = Path("${OUT_DIR}") / "BUILD_INFO.txt"
lines = [
    "source_date_epoch=${SOURCE_DATE_EPOCH}",
    "source_date_utc=${SOURCE_DATE_UTC}",
    "emsdk_version=7.0.4",
    "emsdk_release=ab1a3ed05d0a9121828449ac081d2b918b96756b",
    "opus_tarball_sha256=${got_tar}",
    "jobs=${JOBS}",
    "opus_fixed_point=ON",
    "opus_wasm_max_packet_bytes=200",
    "encoder_vbr=0",
    "encoder_complexity=5",
    "opus_stack_protector=${STACK_PROT}",
]
out.write_text("\n".join(lines) + "\n")
PY

{
  cd "${OUT_DIR}"
  for f in BUILD_INFO.txt opus_wasm.js opus_wasm.mjs opus_wasm.wasm; do
    [[ -f "$f" ]] && shasum -a 256 "$f"
  done
} > "${OUT_DIR}/SHA256SUMS"

got_wasm="$(sha256_file "${OUT_DIR}/opus_wasm.wasm")"
got_mjs="$(sha256_file "${OUT_DIR}/opus_wasm.mjs")"
log "opus_wasm.wasm=${got_wasm}"
log "opus_wasm.mjs=${got_mjs}"

[[ "${got_wasm}" == "${EXPECTED_WASM}" ]] || die "wasm sha mismatch want=${EXPECTED_WASM}"
[[ "${got_mjs}" == "${EXPECTED_MJS}" ]] || die "mjs sha mismatch want=${EXPECTED_MJS}"

log "SUCCESS out=${OUT_DIR}"
cat "${OUT_DIR}/SHA256SUMS"
