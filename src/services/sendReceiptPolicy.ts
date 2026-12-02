/**
 * what an entry answer lets the send queue do with an item (sendStatus rule, beamio-conet-chat-protocol.mdc core principle 24, decided 2026-12-02).
 *
 * The entry ACCEPTED the message when it answered with one of the two acceptance answers (sendAnswer.ts):
 *   - bound receipt `{"ok":true,"stored":true|"duplicate":true,"h":"0x<keccak256 of the inner armor>"}` -> confirmed: the message is shown as Sent and the item leaves the queue;
 *   - an empty 200 (legacy_empty) -> confirmed as well: the entry accepted the post, so the message is shown as Sent and is NOT posted again. The awaiting state and its Retry are gone.
 *   - the recipient's delivery receipt for this sendId (the message turns "delivered") -> confirmed (releaseDecision.ts, chat.tsx resume)
 * No answer at all (null: nothing was classified) is not an acceptance and stays awaiting. A read failure, ok:false, another digest, a body that is not ours -> a failed attempt (sendAnswer.ts), retried.
 * Receipt verification itself is unchanged: how the answer is classified is still sendAnswer.ts.
 */
import type { SendReceipt } from './sendAnswer'

export type ReceiptDecision = 'confirmed' | 'awaiting'

export function decideReceipt(receipt: SendReceipt | null): ReceiptDecision {
	return receipt && (receipt.kind === 'bound' || receipt.kind === 'legacy_empty') ? 'confirmed' : 'awaiting'
}
