/**
 * H27 wiring, checked on the source: the page-copy restore path runs the one silent resend only in the page-copy branch, after the
 * decision says native_key_missing, and the resend goes through the shell sync (not the dedupe sets of the page) and is consumed once.
 */
import { readFileSync } from 'fs'
import { join } from 'path'

const SRC = join(__dirname, '..')
const text = (f: string) => readFileSync(join(SRC, f), 'utf8')

describe('no_key resend wiring (H27)', () => {
	it('the page-copy branch calls the resend only for native_key_missing with a loaded copy', () => {
		const s = text('components/AppEntryGate.tsx')
		expect(s).toContain("if (entry === 'native_key_missing' && read.status === 'loaded' && (await tryNoKeyResend(read.data, eoa))) return 'retry'")
		expect(s).toContain('decideNoKeyResend(facts) !== \'send\'')
		expect(s).toContain('noKeyResendOnce.take(current)')
	})

	it('the resend reads the native side again (rereadNativeAccountState and identityPublic) before it sends', () => {
		const s = text('components/AppEntryGate.tsx')
		expect(s).toContain('const reread = await rereadNativeAccountState()')
		expect(s).toContain('const identity = await readNativeIdentityPublic()')
		// the resend body never uses the preread command (its comment says why); other parts of the file may
		const body = s.slice(s.indexOf('const tryNoKeyResend'), s.indexOf("return out.kind === 'synced'"))
		expect(body.length).toBeGreaterThan(200)
		expect(body).not.toContain('nativeMnemonicPreread')
	})

	it('decideNoKeyEntry keeps its decision (kPresent true stays recovery entry only; the tests for it are unchanged)', () => {
		const s = text('services/noKeyEntry.ts')
		expect(s).toContain("if (facts.kPresent === true) return 'native_key_missing'")
	})
})
