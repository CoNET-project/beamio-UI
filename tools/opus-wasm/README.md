# libopus WASM (fixed-point) for Beamio PWA

Rebuildable recipe that produces `opus_wasm.wasm` + `opus_wasm.mjs` from
**libopus 1.6.1** with **OPUS_FIXED_POINT=ON** and **OPUS_ENABLE_FLOAT_API=ON**
(fixed-point silk path; float API retained for CTL compatibility).

## Prerequisites

| Tool | Version |
|------|---------|
| emsdk / Emscripten | **7.0.4** (pinned; `emcc --version` must contain `7.0.4`) |
| cmake | ≥ 3.16 |
| bash, tar, curl or wget, shasum / sha256sum | POSIX |
| node | for `verify-prebuild.sh` cmakeOptions compare |

Activate emsdk before building (the entry script sources `$EMSDK/emsdk_env.sh`;
`EMSDK` must be set to an emsdk 7.0.4 root — there is no machine-local fallback):

```bash
export EMSDK=/path/to/emsdk-7.0.4
source "$EMSDK/emsdk_env.sh"
```

## Source tarball (two sources)

Expected SHA-256 (hex, no `0x`):

```
6ffcb593207be92584df15b32466ed64bbec99109f007c82205f0194572411a1
```

| Mode | How |
|------|-----|
| **Default (download)** | `build-opus-wasm.sh` fetches `https://downloads.xiph.org/releases/opus/opus-1.6.1.tar.gz` into `tools/opus-wasm/.cache/` (gitignored), then verifies the sha above. |
| **Optional local** | `OPUS_TARBALL=/path/to/opus-1.6.1.tar.gz bash tools/opus-wasm/scripts/build-opus-wasm.sh` — same sha check; skips download. |

## Pre-build verification (required)

Before freezing source, generate `formal-cmake-options.json` and its sha file
from the pinned `beamio-chat-sdk` source export with the official generator:

```bash
node tools/opus-wasm/scripts/generate-formal-cmake-options.mjs /path/to/beamio-chat-sdk
```

The generator verifies the pinned source files, the upstream `SHA256SUMS`, and
that `media-codec-vectors.mjs` regenerates the exact `opus-params.json` bytes.
The generated manifest contains only the approved 19 CMake keys and provenance
for the pinned repository commit, tree, generator, module, and vector. The
tracked test vector remains a test fixture; the formal build does not read it.
`verify-prebuild.sh` compares the generated manifest, `cmake-options.txt`, and
the exact vector-backed `-D` arguments consumed by the build. Duplicate,
missing, extra, or invalid keys and values fail the preflight.

```bash
bash tools/opus-wasm/scripts/verify-prebuild.sh
```

## Build (entry script only)

Do **not** invoke `cmake` / `emcc` / `tar` by hand for the product build.
Always use:

```bash
bash tools/opus-wasm/scripts/build-opus-wasm.sh
# or with a pre-fetched local tarball:
OPUS_TARBALL=/path/to/opus-1.6.1.tar.gz bash tools/opus-wasm/scripts/build-opus-wasm.sh
```

The script refuses to continue unless `emcc --version` reports **7.0.4**.

Environment (optional):

| Variable | Default | Purpose |
|----------|---------|---------|
| `OPUS_TARBALL` | download into `.cache/` | Local tarball override |
| `OPUS_WASM_OUT` | `tools/opus-wasm/dist` | Output directory |
| `OPUS_WASM_WORK` | `tools/opus-wasm/.cache/work` | Scratch extract + cmake |
| `SOURCE_DATE_EPOCH` | `1768348800` | Reproducible timestamps |
| `EMSDK` | *(required)* | emsdk 7.0.4 root |
| *(no vector override)* | | Formal inputs are fixed by the generated manifest and verified option file. |

## Outputs

| File | Expected SHA-256 |
|------|------------------|
| `opus_wasm.wasm` | `b2e4da9292fa5007237b1f71f41bc0e2205885603d9a8a3670765c392a3c2dc1` |
| `opus_wasm.mjs` | `ff55473f57c9d8bf6b5e267616b5c2116dbda7327ef2329a223dc439824ea6aa` |

`opus_wasm.js` is also checked against its golden SHA in `expected-hashes.txt`.
Also see `formal-cmake-options.json`, `formal-cmake-options.sha256`, and
`cmake-options.txt`.

## License

See `COPYING` (upstream Opus BSD-style) and `NOTICE`.

## Runtime knobs (product wrapper)

The C surface locks VOIP application, CBR (`VBR=0`), complexity 5, and
`OPUS_WASM_MAX_PACKET_BYTES=200`. The TypeScript wrapper clamps bitrate to
16–24 kbps (default 20 kbps) and exposes normal / FEC / PLC decode paths.
