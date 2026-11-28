import { ACTIVE_WALLET_SIGNAL_KEY, announceActiveWalletChanged, watchActiveWalletChanges } from './walletSwitchSignal'

describe('active wallet signal between tabs', () => {
	it('announcing writes a value that carries no wallet data', () => {
		window.localStorage.removeItem(ACTIVE_WALLET_SIGNAL_KEY)
		announceActiveWalletChanged()
		expect(window.localStorage.getItem(ACTIVE_WALLET_SIGNAL_KEY)).toMatch(/^\d+-[a-z0-9]*$/)
	})
	it('another tab\'s signal reloads; other keys do not; the remover stops it', () => {
		let reloads = 0
		const stop = watchActiveWalletChanges(() => { reloads += 1 })
		window.dispatchEvent(new StorageEvent('storage', { key: 'something-else' }))
		expect(reloads).toBe(0)
		window.dispatchEvent(new StorageEvent('storage', { key: ACTIVE_WALLET_SIGNAL_KEY }))
		expect(reloads).toBe(1)
		stop()
		window.dispatchEvent(new StorageEvent('storage', { key: ACTIVE_WALLET_SIGNAL_KEY }))
		expect(reloads).toBe(1)
	})
})
