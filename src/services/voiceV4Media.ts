/** Voice V4 media and authenticated control. */
import { verifyMessage } from 'ethers'
import { sealVoiceV4Chunk, openVoiceV4Literal } from '../../vendor/conet-chat-sdk/dist/voice-v4-media.js'
export { VoiceV4ReceiveWindow, CVC2_HEADER_BYTES, CVC2_SEQ_OFFSET } from '../../vendor/conet-chat-sdk/dist/voice-v4-media.js'
/** Two PWA controller instances and four Worker channels passed the original SI functions in isolation. */
export const V4_RELAY_INTEROP_READY = true
export const V4_CONTROL_AT_PAST_MS=60_000
export const V4_CONTROL_AT_FUTURE_MS=5_000
export const sealV4Media=sealVoiceV4Chunk
export const openV4Media=openVoiceV4Literal
export type V4ControlFrame={type:'voice_channel_ready_v3'|'voice_end_v1';callId:string;sessionId:string;from:string;at:number;seq:number;sig:string}
export type V4EndFrame=V4ControlFrame & {type:'voice_end_v1'}
export const endFrameText=(f:Omit<V4ControlFrame,'sig'>)=>['CoNET voice_frame_v2',`type:${f.type}`,`callId:${f.callId}`,`sessionId:${f.sessionId}`,`from:${f.from}`,`at:${f.at}`,`seq:${f.seq}`].join('\n')
/** Accept ready or end only after the current authenticated channel has bound direction and sender. */
export function authenticatedV4Control(frame:V4ControlFrame,state:{lastSeq:number},binding:{callId:string;sessionId:string;peer:string;now:number;direction:'peer'|'own'}):V4ControlFrame['type']|null{
  if(!frame||typeof frame!=='object'||Array.isArray(frame))return null
  if(Object.keys(frame).sort().join(',')!=='at,callId,from,seq,sessionId,sig,type')return null
  if(binding.direction!=='peer'||(frame.type!=='voice_end_v1'&&frame.type!=='voice_channel_ready_v3')||frame.callId!==binding.callId||frame.sessionId!==binding.sessionId||frame.from!==binding.peer.toLowerCase()||!Number.isSafeInteger(frame.seq)||frame.seq<1||frame.seq<=state.lastSeq||!Number.isSafeInteger(frame.at)||frame.at<0||frame.at<binding.now-V4_CONTROL_AT_PAST_MS||frame.at>binding.now+V4_CONTROL_AT_FUTURE_MS)return null
  try{if(verifyMessage(endFrameText(frame),frame.sig).toLowerCase()!==binding.peer.toLowerCase())return null}catch{return null}
  state.lastSeq=frame.seq
  return frame.type
}
/** Returns true once; caller immediately ends media and forgets keys. */
export function authenticatedV4End(frame:V4EndFrame,state:{lastSeq:number},binding:{callId:string;sessionId:string;peer:string;now:number;direction:'peer'|'own'}):boolean{
  return authenticatedV4Control(frame,state,binding)==='voice_end_v1'
}
