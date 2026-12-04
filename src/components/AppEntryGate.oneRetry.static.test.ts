/**
 * S25 r88: the not-ready page showed Try again and Retry together. While any gate start screen is shown (not only the retry screen), the
 * identity prompt (its own Try again) is not mounted. 2026-11-21: the hold page shows only the gate's retry, the unlock control when
 * locked, and one restore button (existing restore route, no onboarding entry). Static pin of these conditions; removing them must fail.
 */
import { readFileSync } from 'fs'
import { join } from 'path'

const src = readFileSync(join(__dirname, 'AppEntryGate.tsx'), 'utf8')

describe('one retry control on the start screens (S25 r88; hold page 2026-11-21)', () => {
	it('the Chat identity prompt is not mounted over the app entry gate', () => {
		expect(src).toContain('const onChatRoute = /^\\/chat(?:\\/|$)/i.test(location.pathname)')
		expect(src).toContain("{!onChatRoute && !storageUnavailable && !(splashVisible && startupRetryOffered) && <IdentityEntryPrompt />}")
	})
	it('the hold page does not open the identity prompt (no dispatch of its event from the gate)', () => {
		expect(src).not.toContain('IDENTITY_ENTRY_PROMPT_EVENT')
	})
	it('the hold page restore button enters the existing restore route only (no onboarding or create entry)', () => {
		expect(src).not.toContain("onClick={openRestoreFromHold}")  // 0.53.44: retired startup control (two-landing rule); must be absent
		expect(src).not.toContain("{tu('restore_wallet')}")  // 0.53.44: retired startup control (two-landing rule); must be absent
		expect(src).toContain('openRestoreFromHold={restoreFromHold}')
	})
})
