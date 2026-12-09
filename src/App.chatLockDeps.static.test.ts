import { readFileSync } from 'fs'
import { join } from 'path'

// Source-level pins for the unlock regression (a React effect that reads the signing key must run again when the chat lock changes).
// App mounts before the lock screen and stays mounted, so an unlock is caught only through the lock state in its dependency arrays.
const APP = readFileSync(join(__dirname, 'App.tsx'), 'utf8')
const LOADING = readFileSync(join(__dirname, 'pages/Home/LoadingPage.tsx'), 'utf8')
const EPHEMERAL = readFileSync(join(__dirname, 'utils/ephemeralCouponClaimWallet.ts'), 'utf8')

describe('chat lock: effects that read the signing key (static)', () => {
	it('App subscribes to the chat lock, so a lock change re-renders App and recomputes the render-time keys', () => {
		expect(APP).toContain('const chatLockedNow = useSyncExternalStore(subscribeChatAccess, () => getChatAccessState().locked)')
	})

	it('the coupon share-click effect depends on the chat lock', () => {
		expect(APP).toMatch(/\}, \[isInitialLoading, couponClaimIntent, profiles\?\.\[0\], chatLockedNow\]\)/)
	})

	it('the keyReady sync effect depends on the chat lock', () => {
		expect(APP).toMatch(/\}, \[historyKeyPresent, workerEpoch, shellStartedTick, nativeEoaTick, profiles, corpusAccountOf, chatLockedNow\]\)/)
	})

	it('the local-wallet unlock effect depends on the chat lock', () => {
		expect(APP).toMatch(/\}, \[gossip, historyEoa, chatLockedNow\]\)/)
	})

	it('the entry files reach the derivation only through the one gated export', () => {
		expect(APP).toContain('temp = ensureProfilePrivateKeyArmorFromMnemonic(temp) ?? temp')
		expect(LOADING).toContain('working = ensureProfilePrivateKeyArmorFromMnemonic(working) ?? working')
		expect(EPHEMERAL).toContain('ensureProfilePrivateKeyArmorFromMnemonic(stored)')
	})
})
