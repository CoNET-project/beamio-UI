import type { NodeInfo } from './types.js'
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
  /** D546: a caller pre-listen opens the own listens only; `remote` is a placeholder until the accept attaches it. */
  prelisten?: true
}

/** Browser-local identity. The fresh local audio sid doubles as the generation. */
export type VoiceV4CallIdentity = { eoa: string; callId: string; sessionId: string; generation: string }
export type VoiceV4NodeSnapshot = { blockNumber: number; blockHash: string; nodes: NodeInfo[] }
export type VoiceV4NodeRefresh = (signal: AbortSignal, deadline: number) => Promise<VoiceV4NodeSnapshot | null>

/** Browser Worker ↔ host only. Native daemon framing does not use these messages. */
export type VoiceV4NodesRequest = { type: 'voiceV4NodesRequest'; reqId: number; deadline: number }
export type VoiceV4NodesResponse = { type: 'voiceV4NodesResponse'; reqId: number; snapshot: VoiceV4NodeSnapshot | null }

export type VoiceV4Terminal = VoiceV4CallIdentity & {
  /** voice_accept_or_relay_failed: a setup failure after the own listens (B6 §7); PWA-internal, never shown as connection_lost. */
  cause: 'authenticated_peer_end' | 'connection_lost' | 'voice_accept_or_relay_failed'
}
/** J1025 一: the session became active (setup completed). PWA-internal worker→page event, emitted once per session, same identity as VoiceV4Terminal. */
export type VoiceV4Active = VoiceV4CallIdentity
