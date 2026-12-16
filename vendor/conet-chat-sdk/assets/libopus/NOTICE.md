# libopus WebAssembly (Beamio PWA)

| Item | Value |
|---|---|
| Package | libopus 1.6.1 |
| Upstream | https://downloads.xiph.org/releases/opus/opus-1.6.1.tar.gz |
| Tarball SHA-256 | `6ffcb593207be92584df15b32466ed64bbec99109f007c82205f0194572411a1` |
| Tag peel | `22244de5a79bd1d6d623c32e72bf1954b56235be` |
| COPYING SHA-256 | `01e1167d54a096d123cf6dfbbeb19587278845c6481d2d66d545669846079551` |
| License | BSD-3-Clause (see `tools/opus-wasm/COPYING`) |
| Arithmetic | fixed_point (`OPUS_FIXED_POINT=ON`) |
| Toolchain | emsdk 7.0.4 |
| Build recipe | `tools/opus-wasm/` |

Patent statements: see Xiph.Org Opus COPYING and https://opus-codec.org/.

Shipping artifacts in this directory (`opus_wasm.wasm`, `opus_wasm.mjs`, and
`opus_wasm.js` for Node/Jest) are produced by
`bash tools/opus-wasm/scripts/build-opus-wasm.sh` and must match the digests in
`tools/opus-wasm/expected-hashes.txt`.
