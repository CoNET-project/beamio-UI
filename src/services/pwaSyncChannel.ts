/**
 * H-3 (PM J68 ①, 2026-12-05): no pwaWalletSync may be in flight while a pgpRestore is pending.
 *
 * Reachability (checked in the code, not assumed): the PWA does send pwaWalletSync during a restore. The background cipher sync
 * (shellMnemonicSync), the disable-passcode sync (beamio.ts), the home bridge handoff (homeBridgeHandoff.ts) and the passcode
 * unlock sync all go through sendPwaWalletSync / sendPwaWalletSyncCipher, and nothing stopped them while restoreNativePgp was pending.
 *
 * The gate is the PWA's own serialization, and it changes nothing on the wire: the reqId, the seq, the request body and the reply mapping
 * are as before, and no reply is changed. While a restore is pending:
 *   - a new pwaWalletSync waits before it is sent (throughPwaSyncGate);
 *   - the restore first waits for the pwaWalletSync requests already sent to settle (withPgpRestoreGate);
 *   - the gate opens when the last pending restore has finished, also when it failed.
 * A waiting sync keeps its reqId and seq, so a superseded one is still answered by the native side (stale_seq), as before.
 */

type Gate = { promise: Promise<void>; open: () => void }

/**
 * S2 (H27 approved): the one background channel. Every pwaWalletSync send from the three entries (the home bridge handoff, the cold start
 * and the mnemonic sync) and the empty signal passes this module, so the channel state lives here and is judged here only:
 *   - the in-flight state (pwaSyncInFlight), read by the resend (F2);
 *   - the seq: a seq older than the highest one sent in this page session is refused locally (stale_seq, nothing sent); equal is allowed (a retry);
 *   - the generation: a sign-out or a sign-in bumps it; a reply of an older generation is discarded (stale_seq to the caller, no state change).
 */
let syncGeneration = 0
let highestSeqSent = 0

let gate: Gate | null = null
let holders = 0
const syncsInFlight = new Set<Promise<unknown>>()

/**
 * The one send entry of the channel (S2, H27 c3). Every pwaWalletSync request of the PWA goes through it: the seq is admitted here, the request
 * waits for a restore in progress (the gate), and a reply of an older generation is not returned to the caller (`stale`).
 * A throw from `send` propagates; the caller maps it (no_answer for the transport, not confirmed for the empty signal).
 */
export type ChannelAnswer<T> = { kind: 'answered'; value: T } | { kind: 'stale' }

export async function channelSend<T>(seq: number, send: () => Promise<T>): Promise<ChannelAnswer<T>> {
	if (!admitSeq(seq)) return { kind: 'stale' }
	const generation = syncGeneration
	const value = await throughPwaSyncGate(send)
	if (generation !== syncGeneration) return { kind: 'stale' }
	return { kind: 'answered', value }
}

/** True while a pwaWalletSync request sent through the channel has not settled. */
export function pwaSyncInFlight(): boolean {
	return syncsInFlight.size > 0
}

/** The current channel generation. A send captures it before it is queued. */
export function currentSyncGeneration(): number {
	return syncGeneration
}

/** Bumped at every sign-out and every sign-in: the replies of the older generation are discarded. */
export function bumpSyncGeneration(): void {
	syncGeneration += 1
}

/** False (nothing recorded) when the seq is older than the highest one sent in this page session; equal is a retry and is allowed. */
export function admitSeq(seq: number): boolean {
	if (!Number.isInteger(seq) || seq < highestSeqSent) return false
	highestSeqSent = seq
	return true
}

/** Sends one pwaWalletSync request once no pgpRestore is pending, and tracks it until it settles. */
export async function throughPwaSyncGate<T>(send: () => Promise<T>): Promise<T> {
	while (gate) await gate.promise
	const p = send()
	syncsInFlight.add(p)
	try {
		return await p
	} finally {
		syncsInFlight.delete(p)
	}
}

/**
 * Runs one pgpRestore with the gate closed: new pwaWalletSync requests wait, the requests already in flight settle first, then `run` runs.
 * Restores may overlap; the gate opens only when the last of them has finished.
 */
export async function withPgpRestoreGate<T>(run: () => Promise<T>): Promise<T> {
	holders += 1
	if (gate === null) {
		let open: () => void = () => undefined
		const promise = new Promise<void>((resolve) => {
			open = resolve
		})
		gate = { promise, open }
	}
	try {
		await Promise.allSettled([...syncsInFlight])
		return await run()
	} finally {
		holders -= 1
		if (holders === 0 && gate !== null) {
			const g = gate
			gate = null
			g.open()
		}
	}
}

/** Test-only: a new page session starts with no seq sent (the production page keeps the one monotonic counter, nextShellTxSeq). */
export function resetPwaSyncChannelForTests(): void {
	highestSeqSent = 0
}
