/**
 * H27 wiring, checked on the source: the one silent resend runs from the live native no_key watcher (the gate has decided on a page account);
 * F1 reads the page account and its generation before and after the reads; F2 reads the channel in-flight state (pwaSyncInFlight); F3 reads the page lock.
 * restorePageCopy has no caller in the gate, so it is not the trigger.
 */
import { readFileSync } from 'fs'
import { join } from 'path'

const SRC = join(__dirname, '..')
const text = (f: string) => readFileSync(join(SRC, f), 'utf8')

describe('no_key resend wiring (H27)', () => {
	it('the live native no_key watcher calls the resend when the gate has decided on a page account', () => {
		const s = text('components/AppEntryGate.tsx')
		const i = s.indexOf('installNativeNoKeyWatcher(() => {')
		expect(i).toBeGreaterThan(0)
		const body = s.slice(i, i + 1200)
		expect(body).toContain('if (!noKeyCtl.onNativeNoKey())')
		expect(body).toContain('await tryNoKeyResend(stored.data, account)')
	})

	it('the resend checks the page account before and after the reads (F1), the lock (F3) and the in-flight state (F2)', () => {
		const s = text('components/AppEntryGate.tsx')
		const i = s.indexOf('const tryNoKeyResend')
		const body = s.slice(i, s.indexOf("publishNativePwaLog('info', `[AppEntryGate] no_key resend (once)", i))
		expect(body).toContain('const account0 = acceptedEoaRef.current')
		expect(body).toContain('pageAccountStable({ current, before: account0, after: acceptedEoaRef.current')
		expect(body).toContain('locked: lockedBefore || vaultLockedRef.current')
		expect(body).toContain('inFlight: pwaSyncInFlight()')
		// the native no_key fact is read from the walletEoaAddress answer made after the reads (not a constant)
		expect(body).toContain("walletEoaNoKey: after.kind === 'refused' && after.code === NO_KEY_ERROR")
		expect(body).toContain('decideNoKeyResend(facts) !== \'send\'')
		expect(body).toContain('noKeyResendOnce.take(current)')
		expect(body).not.toContain('nativeMnemonicPreread') // the resend never uses the preread command
	})

	it('restorePageCopy is unchanged (no caller; the static test that counts its name stays as it was)', () => {
		const s = text('components/AppEntryGate.tsx')
		expect(s.match(/\brestorePageCopy\b/g)?.length).toBe(1)
	})

	it('decideNoKeyEntry keeps its decision (kPresent true stays recovery entry only)', () => {
		const s = text('services/noKeyEntry.ts')
		expect(s).toContain("if (facts.kPresent === true) return 'native_key_missing'")
	})
})
