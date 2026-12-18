import { readFileSync } from 'fs'
import { join } from 'path'

// Source-shape case: it pins the code form of the chat page's native active handler, not its runtime behaviour.
// The runtime path (bridge-bound offer used when neither the registry nor the page reference matches) has no page harness here.
const CHAT = readFileSync(join(__dirname, 'chat.tsx'), 'utf8')

describe('chat page native active handler falls back to the bridge-bound offer (source shape)', () => {
  it('takes the bridge-bound offer only when neither the registry nor the page reference matches', () => {
    expect(CHAT).toContain('const currentMatches = !!current && sameCallId(current.callId,id.callId) && sameCallId(current.sessionId,id.sessionId)')
    expect(CHAT).toContain('const bridged = incoming || currentMatches ? null : nativeVoiceV4Bridge.currentOffer(id.callId,id.sessionId,id.eoa,id.generation)')
    expect(CHAT).toContain('if (!incoming && !currentMatches && (!bridged || bridged.to !== id.eoa)) return')
  })

  it('records the bridge-bound offer as the call offer and its sender as the peer', () => {
    expect(CHAT).toContain('} else if (bridged) {')
    expect(CHAT).toContain('voiceCallOfferRef.current = {callId:id.callId,sessionId:id.sessionId,proto:4,from:bridged.from,timestamp:bridged.timestamp,expiresAt:bridged.expiresAt}')
    expect(CHAT).toContain('const peer = incoming?.from || bridged?.from || toAddress')
    expect(CHAT).toContain(`direction:incoming||bridged?'incoming':'outgoing',`)
    expect(CHAT).toContain('createdAt:Number((incoming||bridged)?.createdAt)||Date.now(),')
  })
})
