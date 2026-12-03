import type { V4Channel, V4Pay } from './voice-v4.js'

/** The page signs relay-specific listens with its in-memory temporary wallet. */
export type VoiceV4RuntimeChannel = V4Channel & {
  listens: Record<string, {
    command: 'voice_listen'; v: 3; sessionId: string; wk: string; temp: string
    timestamp: number; tempSig: string; pay: V4Pay & { payer: string }
  }>
}

/** Only public channel material and signed commands cross into the chat Worker. */
export type VoiceCallV4Config = {
  v: 4
  callId: string
  sessionId: string
  setupDeadline: number
  role: 'caller' | 'callee'
  self: string
  peer: string
  uiKey: string
  own: { voice: VoiceV4RuntimeChannel; video: VoiceV4RuntimeChannel }
  remote: { voice: V4Channel; video: V4Channel }
  avoidRoutes: string[]
}

/** Browser-local identity. The fresh local audio sid doubles as the generation. */
export type VoiceV4CallIdentity = { eoa: string; callId: string; sessionId: string; generation: string }
export type VoiceV4Terminal = VoiceV4CallIdentity & { cause: 'authenticated_peer_end' | 'connection_lost' }
