/**
 * Source-level checks for the read deadline (PM J39, 2026-12-05).
 * - One 12 s constant: the read failure step (services/mnemonicReadFailure) and the splash deadline share it.
 * - A late read answer after a decision is dropped: it opens no write permit and no Home (the decided guard runs before any adoption).
 * - goOnboarding marks the start decided, so a late answer after the onboarding is dropped by that guard.
 */
import { readFileSync } from 'fs'
import { join } from 'path'
import { MNEMONIC_READ_DEADLINE_MS } from '@/services/mnemonicReadFailure'

const SRC = readFileSync(join(__dirname, 'AppEntryGate.tsx'), 'utf8')

describe('AppEntryGate read deadline (J39)', () => {
	it('the read deadline is 12 s', () => {
		expect(MNEMONIC_READ_DEADLINE_MS).toBe(12_000)
	})

	it('the splash deadline is the same constant as the read deadline', () => {
		expect(SRC).toContain('const SPLASH_FORCE_DISMISS_MS = MNEMONIC_READ_DEADLINE_MS')
		expect(SRC).toMatch(/import \{ MNEMONIC_READ_DEADLINE_MS, readFailureStep \} from '@\/services\/mnemonicReadFailure'/)
		expect(SRC).not.toMatch(/const SPLASH_FORCE_DISMISS_MS = 12_000/)
	})

	it('a late answer after a decision is discarded before any adoption (no write permit, no Home)', () => {
		const decided = SRC.indexOf("cause=decided`)")
		const adopt = SRC.indexOf('void initRef.current?.({ ticket, pre: answer })')
		expect(decided).toBeGreaterThan(-1)
		expect(adopt).toBeGreaterThan(decided)
	})

	it('goOnboarding marks the start decided, so every late answer after the onboarding is dropped', () => {
		const at = SRC.indexOf('const goOnboarding = (')
		expect(at).toBeGreaterThan(-1)
		expect(SRC.slice(at, at + 200)).toContain('markDecided()')
	})
})
