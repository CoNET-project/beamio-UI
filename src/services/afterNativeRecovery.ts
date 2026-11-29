/**
 * What follows a native recovery that answered ok: the pre-read is asked and waited for; a phrase is adopted; then the recovery exit ends, once, and either the passcode page is shown (a ciphertext) or the
 * native wallet is asked. One run: a repeated answer starts nothing, and after cancel (the exit was left or the gate unmounted) nothing of the run takes effect any more.
 */
import type { MnemonicPreread } from './nativeRecovery'

export interface AfterNativeRecoveryDeps {
	ask: () => Promise<MnemonicPreread>
	adopt: (pre: { eoa: string; phrase: string }) => Promise<void>
	endExit: () => void
	showCipher: (cipher: unknown) => void
	reachWallet: () => void
	failed: () => void
}

export function createAfterNativeRecovery(deps: AfterNativeRecoveryDeps): { start: () => boolean; cancel: () => void } {
	let started = false
	let cancelled = false
	const run = async (): Promise<void> => {
		const pre = await deps.ask()
		if (cancelled) return
		if (pre.kind === 'valid') await deps.adopt(pre)
		if (cancelled) return
		deps.endExit()
		if (pre.kind === 'cipher') deps.showCipher(pre.cipher)
		else deps.reachWallet()
	}
	return {
		/** false: a run was started already (or the exit was left) */
		start: () => {
			if (started || cancelled) return false
			started = true
			void run().catch(() => {
				if (!cancelled) deps.failed()
			})
			return true
		},
		cancel: () => {
			cancelled = true
		},
	}
}
