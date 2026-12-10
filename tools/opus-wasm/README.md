# libopus WASM (fixed-point) for Beamio PWA

Rebuildable recipe that produces `opus_wasm.wasm` + `opus_wasm.mjs` from
**libopus 1.6.1** with **OPUS_FIXED_POINT=ON** and **OPUS_ENABLE_FLOAT_API=ON**
(fixed-point silk path; float API retained for CTL compatibility).

## Prerequisites

| Tool | Version |
|------|---------|
| emsdk / Emscripten | **7.0.4** (pinned) |
| cmake | ≥ 3.16 |
| bash, tar, shasum / sha256sum | POSIX |

Activate emsdk before building:

```bash
source "$EMSDK/emsdk_env.sh"   # EMSDK must point at an emsdk 7.0.4 install
```

## Source tarball

Place (or symlink) the official release next to the build workdir, or pass
`OPUS_TARBALL=/path/to/opus-1.6.1.tar.gz`.

Expected SHA-256 (hex, no `0x`):

```
6ffcb593207be92584df15b32466ed64bbec99109f007c82205f0194572411a1
```

Download: https://downloads.xiph.org/releases/opus/opus-1.6.1.tar.gz

## Pre-build verification (required)

```bash
bash tools/opus-wasm/scripts/verify-prebuild.sh
# Negative control (must fail):
bash tools/opus-wasm/scripts/verify-prebuild.sh --negative
```

## Build (entry script only)

Do **not** invoke `cmake` / `emcc` / `tar` by hand for the product build.
Always use:

```bash
bash tools/opus-wasm/scripts/build-opus-wasm.sh
```

Environment (optional):

| Variable | Default | Purpose |
|----------|---------|---------|
| `OPUS_TARBALL` | auto-detect under task vendor paths | Input tarball |
| `OPUS_WASM_OUT` | `tools/opus-wasm/dist` | Output directory |
| `OPUS_WASM_WORK` | under `/tmp` or taskdir | Scratch extract + cmake |
| `SOURCE_DATE_EPOCH` | `1768348800` | Reproducible timestamps |
| `EMSDK` | required | emsdk root |

## Outputs

| File | Expected SHA-256 |
|------|------------------|
| `opus_wasm.wasm` | `b2e4da9292fa5007237b1f71f41bc0e2205885603d9a8a3670765c392a3c2dc1` |
| `opus_wasm.mjs` | `ff55473f57c9d8bf6b5e267616b5c2116dbda7327ef2329a223dc439824ea6aa` |

Also see `expected-hashes.txt` and `cmake-options.txt`.

## License

See `COPYING` (upstream Opus BSD-style) and `NOTICE`.

## Runtime knobs (product wrapper)

The C surface locks VOIP application, CBR (`VBR=0`), complexity 5, and
`OPUS_WASM_MAX_PACKET_BYTES=200`. The TypeScript wrapper clamps bitrate to
16–24 kbps (default 20 kbps) and exposes normal / FEC / PLC decode paths.
