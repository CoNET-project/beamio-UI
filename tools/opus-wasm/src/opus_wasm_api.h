/* Minimal libopus C API surface for Beamio PWA WASM (encode/decode/FEC/ctl). */
#ifndef OPUS_WASM_API_H
#define OPUS_WASM_API_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* Hard cap for every encode (CVC2 payload budget). Caller max_data_bytes is ignored. */
#define OPUS_WASM_MAX_PACKET_BYTES 200

typedef struct OpusWasmEncoder OpusWasmEncoder;
typedef struct OpusWasmDecoder OpusWasmDecoder;

/* application: 2048 = OPUS_APPLICATION_VOIP
 * create() also locks CBR (VBR=0) and complexity=5 inside the wrapper. */
OpusWasmEncoder *opus_wasm_encoder_create(int32_t sample_rate, int32_t channels,
                                          int32_t application, int32_t *error_out);
void opus_wasm_encoder_destroy(OpusWasmEncoder *enc);
int32_t opus_wasm_encoder_set_bitrate(OpusWasmEncoder *enc, int32_t bitrate_bps);
int32_t opus_wasm_encoder_set_inband_fec(OpusWasmEncoder *enc, int32_t enable);
int32_t opus_wasm_encoder_set_packet_loss_perc(OpusWasmEncoder *enc, int32_t perc);
/* Samples of encoder lookahead (OPUS_GET_LOOKAHEAD), or negative Opus error. */
int32_t opus_wasm_encoder_get_lookahead(OpusWasmEncoder *enc);
/* Always encodes with max_data_bytes=OPUS_WASM_MAX_PACKET_BYTES (200). */
int32_t opus_wasm_encode(OpusWasmEncoder *enc, const int16_t *pcm, int32_t frame_size,
                         uint8_t *data, int32_t max_data_bytes);

OpusWasmDecoder *opus_wasm_decoder_create(int32_t sample_rate, int32_t channels,
                                          int32_t *error_out);
void opus_wasm_decoder_destroy(OpusWasmDecoder *dec);
/*
 * decode_fec: 0 = normal / PLC when data==NULL; 1 = decode in-band FEC from next packet.
 * Returns samples per channel, or negative Opus error.
 */
int32_t opus_wasm_decode(OpusWasmDecoder *dec, const uint8_t *data, int32_t len,
                         int16_t *pcm, int32_t frame_size, int32_t decode_fec);

int32_t opus_wasm_strerror_code(int32_t err);

/* Samples in packet at Fs (usually 48000), or negative Opus error. */
int32_t opus_wasm_packet_get_nb_samples(const uint8_t *data, int32_t len, int32_t sample_rate);

#ifdef __cplusplus
}
#endif

#endif /* OPUS_WASM_API_H */
