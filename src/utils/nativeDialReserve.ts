/**
 * Chat call, page side of the shell's dial reserve and live-call answers (contract C1–C4, C7).
 * Pure decisions plus the two shell reads. Nothing here adds a message type or changes a shell answer.
 */
import { shellCapabilityDeclared } from '@/services/nativeRecovery'
import { NATIVE_DIALER_ACK_MS } from './nativeDialerAck'

/** The shell reserves the dialer before the offer goes out (C7). Without it the page keeps the old order. */
export const DIAL_RESERVE_CAPABILITY = 'voice.dial-reserve.v1'

export type PrepareOutcome = 'started' | 'failed' | 'timeout'

/** Whether the shell declares C7. Call it only when the shell is present. */
export function dialReserveDeclared(): Promise<boolean> {
	return shellCapabilityDeclared(DIAL_RESERVE_CAPABILITY)
}

/** Whether the offer waits for the shell's prepare answer (C1). A browser and an older shell do not wait. */
export function awaitsPrepareReply(input: { nativePrepared: boolean; reserveDeclared: boolean }): boolean {
	return input.nativePrepared && input.reserveDeclared
}

/** Only a started dialer lets the offer go out. A refusal and a timeout both end the dial (C1). */
export function prepareOutcomeProceeds(outcome: PrepareOutcome): boolean {
	return outcome === 'started'
}

/** The shell's answer to prepareSystemCall: callDialerStarted or callDialerFailed that carries a prepareId (C2). */
export function isPrepareDialerReply(detail: { action?: unknown; prepareId?: unknown } | null | undefined): boolean {
	if (!detail) return false
	return (detail.action === 'callDialerStarted' || detail.action === 'callDialerFailed')
		&& typeof detail.prepareId === 'string' && detail.prepareId.length > 0
}

export type PrepareWaiter = {
	readonly prepareId: string
	/** Settles once: started or failed from the reply, timeout after NATIVE_DIALER_ACK_MS. */
	readonly outcome: Promise<PrepareOutcome>
	/** Settles the waiter when the reply carries this prepareId. A reply for another prepareId is ignored. */
	reply(detail: { action?: unknown; prepareId?: unknown }): boolean
}

/**
 * Starts waiting for the prepare answer. The waiter exists from the dispatch on, so an answer that arrives while the route is still
 * being looked up is kept, not lost.
 */
export function awaitPrepareReply(prepareId: string, timeoutMs: number = NATIVE_DIALER_ACK_MS): PrepareWaiter {
	let finish: ((outcome: PrepareOutcome) => void) | null = null
	const outcome = new Promise<PrepareOutcome>((resolve) => {
		let timer: ReturnType<typeof setTimeout> | undefined
		finish = (result) => {
			if (timer !== undefined) clearTimeout(timer)
			finish = null
			resolve(result)
		}
		timer = setTimeout(() => finish?.('timeout'), timeoutMs)
	})
	return {
		prepareId,
		outcome,
		reply(detail) {
			const settle = finish
			if (!settle || !isPrepareDialerReply(detail) || detail.prepareId !== prepareId) return false
			settle(detail.action === 'callDialerStarted' ? 'started' : 'failed')
			return true
		},
	}
}

