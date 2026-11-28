/**
 * Tells the other tabs of this app that the active wallet changed, so that a tab still holding the earlier wallet reloads instead of reading the new
 * wallet's record into its memory. The signal is a localStorage value (the browser delivers it to the other tabs only); it carries no wallet data.
 * The reload goes through the page's controlled reload, so it waits while that tab holds unsaved or unsent chat work. A tab without localStorage gets no signal.
 */
import { requestControlledReload } from './chatWriteLock'

export const ACTIVE_WALLET_SIGNAL_KEY = 'beamio:active-wallet-changed'

export const announceActiveWalletChanged = (): void => {
	try {
		globalThis.localStorage?.setItem(ACTIVE_WALLET_SIGNAL_KEY, `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`)
	} catch {
		/* storage not available: no signal */
	}
}

/** Reloads this tab when another tab changed the active wallet. Returns the remover. */
export const watchActiveWalletChanges = (reload: () => void = () => { requestControlledReload() }, target: Pick<Window, 'addEventListener' | 'removeEventListener'> = window): (() => void) => {
	const onStorage = (event: Event): void => {
		if ((event as StorageEvent).key === ACTIVE_WALLET_SIGNAL_KEY) reload()
	}
	target.addEventListener('storage', onStorage)
	return () => target.removeEventListener('storage', onStorage)
}
