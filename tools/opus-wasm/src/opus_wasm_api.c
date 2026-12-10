#include "opus_wasm_api.h"

#include <stdlib.h>

#include "opus.h"

#ifdef __EMSCRIPTEN__
#include <emscripten.h>
#define OPUS_WASM_KEEPALIVE EMSCRIPTEN_KEEPALIVE
#else
#define OPUS_WASM_KEEPALIVE
#endif

struct OpusWasmEncoder {
  OpusEncoder *enc;
};

struct OpusWasmDecoder {
  OpusDecoder *dec;
};

OPUS_WASM_KEEPALIVE
OpusWasmEncoder *opus_wasm_encoder_create(int32_t sample_rate, int32_t channels,
                                          int32_t application, int32_t *error_out) {
  int err = OPUS_OK;
  OpusEncoder *enc = opus_encoder_create(sample_rate, channels, application, &err);
  if (error_out) {
    *error_out = err;
  }
  if (err != OPUS_OK || enc == NULL) {
    return NULL;
  }

  /* Lock production packetization policy inside the wrapper (D572b). */
  err = opus_encoder_ctl(enc, OPUS_SET_VBR(0));
  if (err != OPUS_OK) {
    opus_encoder_destroy(enc);
    if (error_out) {
      *error_out = err;
    }
    return NULL;
  }
  err = opus_encoder_ctl(enc, OPUS_SET_COMPLEXITY(5));
  if (err != OPUS_OK) {
    opus_encoder_destroy(enc);
    if (error_out) {
      *error_out = err;
    }
    return NULL;
  }

  OpusWasmEncoder *wrap = (OpusWasmEncoder *)malloc(sizeof(OpusWasmEncoder));
  if (wrap == NULL) {
    opus_encoder_destroy(enc);
    if (error_out) {
      *error_out = OPUS_ALLOC_FAIL;
    }
    return NULL;
  }
  wrap->enc = enc;
  return wrap;
}

OPUS_WASM_KEEPALIVE
void opus_wasm_encoder_destroy(OpusWasmEncoder *enc) {
  if (enc == NULL) {
    return;
  }
  if (enc->enc) {
    opus_encoder_destroy(enc->enc);
  }
  free(enc);
}

OPUS_WASM_KEEPALIVE
int32_t opus_wasm_encoder_set_bitrate(OpusWasmEncoder *enc, int32_t bitrate_bps) {
  if (enc == NULL || enc->enc == NULL) {
    return OPUS_BAD_ARG;
  }
  return opus_encoder_ctl(enc->enc, OPUS_SET_BITRATE(bitrate_bps));
}

OPUS_WASM_KEEPALIVE
int32_t opus_wasm_encoder_set_inband_fec(OpusWasmEncoder *enc, int32_t enable) {
  if (enc == NULL || enc->enc == NULL) {
    return OPUS_BAD_ARG;
  }
  return opus_encoder_ctl(enc->enc, OPUS_SET_INBAND_FEC(enable));
}

OPUS_WASM_KEEPALIVE
int32_t opus_wasm_encoder_set_packet_loss_perc(OpusWasmEncoder *enc, int32_t perc) {
  if (enc == NULL || enc->enc == NULL) {
    return OPUS_BAD_ARG;
  }
  return opus_encoder_ctl(enc->enc, OPUS_SET_PACKET_LOSS_PERC(perc));
}

OPUS_WASM_KEEPALIVE
int32_t opus_wasm_encoder_get_lookahead(OpusWasmEncoder *enc) {
  if (enc == NULL || enc->enc == NULL) {
    return OPUS_BAD_ARG;
  }
  opus_int32 lookahead = 0;
  int err = opus_encoder_ctl(enc->enc, OPUS_GET_LOOKAHEAD(&lookahead));
  if (err != OPUS_OK) {
    return err;
  }
  return (int32_t)lookahead;
}

OPUS_WASM_KEEPALIVE
int32_t opus_wasm_encode(OpusWasmEncoder *enc, const int16_t *pcm, int32_t frame_size,
                         uint8_t *data, int32_t max_data_bytes) {
  (void)max_data_bytes; /* callers must not control the hard cap */
  if (enc == NULL || enc->enc == NULL || pcm == NULL || data == NULL) {
    return OPUS_BAD_ARG;
  }
  return opus_encode(enc->enc, pcm, frame_size, data, OPUS_WASM_MAX_PACKET_BYTES);
}

OPUS_WASM_KEEPALIVE
OpusWasmDecoder *opus_wasm_decoder_create(int32_t sample_rate, int32_t channels,
                                          int32_t *error_out) {
  int err = OPUS_OK;
  OpusDecoder *dec = opus_decoder_create(sample_rate, channels, &err);
  if (error_out) {
    *error_out = err;
  }
  if (err != OPUS_OK || dec == NULL) {
    return NULL;
  }
  OpusWasmDecoder *wrap = (OpusWasmDecoder *)malloc(sizeof(OpusWasmDecoder));
  if (wrap == NULL) {
    opus_decoder_destroy(dec);
    if (error_out) {
      *error_out = OPUS_ALLOC_FAIL;
    }
    return NULL;
  }
  wrap->dec = dec;
  return wrap;
}

OPUS_WASM_KEEPALIVE
void opus_wasm_decoder_destroy(OpusWasmDecoder *dec) {
  if (dec == NULL) {
    return;
  }
  if (dec->dec) {
    opus_decoder_destroy(dec->dec);
  }
  free(dec);
}

OPUS_WASM_KEEPALIVE
int32_t opus_wasm_decode(OpusWasmDecoder *dec, const uint8_t *data, int32_t len,
                         int16_t *pcm, int32_t frame_size, int32_t decode_fec) {
  if (dec == NULL || dec->dec == NULL || pcm == NULL) {
    return OPUS_BAD_ARG;
  }
  /* PLC: data may be NULL with len==0. */
  return opus_decode(dec->dec, data, len, pcm, frame_size, decode_fec);
}

OPUS_WASM_KEEPALIVE
int32_t opus_wasm_strerror_code(int32_t err) {
  return err;
}

OPUS_WASM_KEEPALIVE
int32_t opus_wasm_packet_get_nb_samples(const uint8_t *data, int32_t len, int32_t sample_rate) {
  if (data == NULL || len <= 0 || sample_rate <= 0) {
    return OPUS_BAD_ARG;
  }
  return opus_packet_get_nb_samples(data, len, sample_rate);
}
