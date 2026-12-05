/**
 * The storage hint of the restore failure line (P3) and its fixed line resolve through the real `tu` in en and zh-CN.
 * Real i18n instance; no mocks.
 */
import i18next from 'i18next'
import { tu } from '@/locale/beamioLocale'

describe.each(['en', 'zh-CN'])('restore failure copy resolves through tu (%s)', (lng) => {
	beforeAll(async () => {
		await i18next.changeLanguage(lng)
	})

	it('the storage hint and the fixed line show text, not the key', () => {
		for (const key of ['restore_storage_full_hint', 'something_went_wrong_while_restoring_your_wallet']) {
			const out = tu(key)
			expect(out).not.toBe(key)
			expect(out.trim().length).toBeGreaterThan(0)
		}
	})
})

it('the zh-CN storage hint is the decided sentence', async () => {
	await i18next.changeLanguage('zh-CN')
	expect(tu('restore_storage_full_hint')).toBe('存储空间不足，请清理磁盘空间后重试')
})
