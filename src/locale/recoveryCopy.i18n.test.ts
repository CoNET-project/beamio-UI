/**
 * H1 (narrowed): the three recovery copy keys that remain (busy, retry, untrusted_origin) resolve to their text in en and zh-CN
 * through the real `tu`, never to a raw key (the `ui.` form is tried first, then the key as written). Real i18n instance; no mocks.
 */
import i18next from 'i18next'
import { tu } from '@/locale/beamioLocale'

const KEPT_RECOVERY_KEYS = ['recovery.native.busy', 'recovery.native.retry', 'recovery.native.untrusted_origin']

describe.each(['en', 'zh-CN'])('kept recovery copy resolves through tu (%s)', (lng) => {
	beforeAll(async () => {
		await i18next.changeLanguage(lng)
	})

	it('each kept recovery key shows text, not the key', () => {
		for (const key of KEPT_RECOVERY_KEYS) {
			const out = tu(key)
			expect(out).not.toBe(key)
			expect(out).not.toBe(`ui.${key}`)
			expect(out.trim().length).toBeGreaterThan(0)
		}
	})

	it('a top-level key still resolves as written, and a ui key resolves under ui', () => {
		expect(tu('import.unregister_refused')).not.toBe('import.unregister_refused')
		expect(tu('ui.something_went_wrong_while_restoring_your_wallet')).not.toBe('ui.something_went_wrong_while_restoring_your_wallet')
	})
})
