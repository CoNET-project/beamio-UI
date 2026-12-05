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

let gate: Gate | null = null
let holders = 0
const syncsInFlight = new Set<Promise<unknown>>()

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
