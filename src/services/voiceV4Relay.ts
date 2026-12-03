/** Adapter for the existing SI voice_listen v:3 command. No temporary private key leaves its owner. */
import { verifyMessage } from 'ethers'
import { voiceListenText } from '../../vendor/conet-chat-sdk/dist/voice-v3.js'
import type { V4Channel, V4Pay } from '../../vendor/conet-chat-sdk/src/voice-v4'

type TempSigner = {tempSig(args:{sid:string;text:string}):Promise<{ok:true;sig:string}|{ok:false;error:string}>}
type VoiceListen = {
  command:'voice_listen';v:3;sessionId:string;wk:string;temp:string;timestamp:number;tempSig:string
  pay:V4Pay & {payer:string}
}
const addr=/^0x[0-9a-f]{40}$/
export async function buildVoiceV4Listen(
  channel:V4Channel,pay:V4Pay,payer:string,relayKeyId:string,store:TempSigner,nowMs=Date.now(),
):Promise<VoiceListen>{
  if(!/^[0-9a-f]{32}$/.test(channel.sid)||!addr.test(channel.temp)||!addr.test(payer)||
      !relayKeyId||pay.temp!==channel.temp||!Number.isSafeInteger(nowMs)||nowMs<0||
      !Number.isSafeInteger(pay.notAfter)||pay.notAfter*1000<=nowMs) throw new Error('bad_voice_listen_material')
  const timestamp=Math.floor(nowMs/1000)
  const text=voiceListenText(channel.sid,channel.wk,relayKeyId,timestamp)
  const signed=await store.tempSig({sid:channel.sid,text})
  if(!signed.ok)throw new Error(`voice_listen_temp_sig_${signed.error}`)
  if(verifyMessage(text,signed.sig).toLowerCase()!==channel.temp)throw new Error('voice_listen_temp_mismatch')
  return {command:'voice_listen',v:3,sessionId:channel.sid,wk:channel.wk,temp:channel.temp,
    timestamp,tempSig:signed.sig,pay:{...pay,payer}}
}
