/**
 * Source guard for the 0.53.83 retirement of key-only accounts (SPEC-v5 §8.4, J395; the retired wire value key_only, J404).
 * The PWA closed sets, the start judgement and the App's entry hold carry no retired key-only value or naming. Source-level only;
 * no key material. The guarded list is the production files this batch changes; the rest of the tree is handled by the batch that
 * owns each file (see the receipt).
 */
import { existsSync, readFileSync } from 'fs'
import { join } from 'path'

const SRC = join(__dirname, '..')
const GUARDED = [
	'App.tsx',
	'hooks/useAccountBindEffects.ts',
	'services/accountJudgement.ts',
	'services/accountPresence.ts',
	'services/nativeRecovery.ts',
	'services/startReasonCodes.ts',
	'services/diagnosticCodes.ts',
	'components/ShellIdentityClosedNotice.tsx',
	'utils/browserStartHold.ts',
]
const LOCALES = ['locale/en.json', 'locale/zh-CN.json']
// the retired value (key_only), the retired naming (keyOnly, keyOnlyEntry, hold_no_key), and the retired copy keys
const RETIRED = /key_only|keyonly|key-only|hold_no_key|refused_key_only|key_only_no_mnemonic/i

const read = (rel: string) => readFileSync(join(SRC, rel), 'utf8')

describe('0.53.83 key-only retirement: guarded production source', () => {
	it.each(GUARDED)('%s carries no retired key-only value or naming', (rel) => {
		const hits = read(rel).split('\n').filter((line) => RETIRED.test(line))
		expect(hits).toEqual([])
	})

	it.each(LOCALES)('%s carries no key_only copy key', (rel) => {
		expect(read(rel)).not.toMatch(/key_only/)
	})

	it('App enters through the mnemonic-only hold, not a key-only decision', () => {
		const app = read('App.tsx')
		expect(app).toContain("import { holdsBrowserStart } from \"@/utils/browserStartHold\"")
		expect(app).toContain('if (holdsBrowserStart(temp, isShellContext())) {')
	})

	it('the start judgement routes not_ready to onboarding with the one confirmed reason', () => {
		const judgement = read('services/accountJudgement.ts')
		expect(judgement).toContain("if (input.walletStatus === 'not_ready') return { route: 'onboard', reason: 'confirmed_absent' }")
	})

	it('beamio.ts carries no dead key-only reader, no key-only write permit and no import of the page key-state classifier', () => {
		// c3 item 4: readPageIdbKeyState had no caller; browser_key_only_established was never set. Comments on the key-only copy guard
		// (refused overwrite, isolation) are live behaviour and are not matched here.
		const beamio = read('services/beamio.ts')
		expect(beamio).not.toContain('readPageIdbKeyState')
		expect(beamio).not.toContain("'browser_key_only_established'")
		expect(beamio).not.toContain("from './pageRecordKeyState'")
	})

	it('the retired keyOnlyEntry module is gone', () => {
		expect(existsSync(join(SRC, 'utils', 'keyOnlyEntry.ts'))).toBe(false)
	})
})
