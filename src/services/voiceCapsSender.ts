/**
 * r5: who sends voice_media_caps_v1 in one call. In a V4 browser call the Worker is the only sender
 * (it bursts on activation, replies once to the first valid peer caps, and re-announces when the page
 * asks for video on/off). The page keeps its own caps only where the Worker is not in charge.
 */
export type CapsOwner = 'pending' | 'worker' | 'page'

/** 'worker': the page asks the Worker to announce. 'page': the page builds and seals the caps. 'none': a native shell, the page sends nothing. */
export type CapsSender = 'worker' | 'page' | 'none'

/** Video codec list the page hands to the Worker (same as the codec in the page caps). */
export const VOICE_LOCAL_VIDEO_CODECS: readonly string[] = ['bjp2']

export function capsSenderFor(input: { proto: number | undefined; nativeWebView: boolean; owner: CapsOwner }): CapsSender {
  if (input.nativeWebView) return 'none'
  if (input.proto !== 4) return 'page'
  // V4 browser call: Worker-owned unless the Worker refused the Opus opt-in (then the page keeps the old path).
  return input.owner === 'page' ? 'page' : 'worker'
}
