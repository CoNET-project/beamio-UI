/**
 * the not_ready failure of the PGP restore has its own failure code, copy keys (both locales) and a notice
 * that offers the explicit replacement. Source-level checks; the notice itself is covered by the render tests where present.
 */
import fs from 'fs'
import path from 'path'
import { PGP_RESTORE_FAILURES, isPgpRestoreFailure } from './pgpRestore'
import en from '../locale/en.json'
import zh from '../locale/zh-CN.json'

const read = (rel: string) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8')

describe('pgp restore not_ready', () => {
	it('J823 行为 6: the retired code pgp_restore_not_ready is out of the list and refused by the guard; pgp_invalid_private is in', () => {
		expect(PGP_RESTORE_FAILURES).not.toContain('pgp_restore_not_ready')
		expect(PGP_RESTORE_FAILURES).toContain('pgp_invalid_private')
		expect(isPgpRestoreFailure('pgp_restore_not_ready')).toBe(false)
		expect(isPgpRestoreFailure('pgp_invalid_private')).toBe(true)
	})
	it('the browser notice is removed, so no copy key is picked from it', () => {
		expect(fs.existsSync(path.join(__dirname, '..', 'components', 'PgpRestoreFailedNotice.tsx'))).toBe(false)
	})
	it('the retired copy keys of the browser notice are gone from both locales', () => {
		for (const locale of [en as any, zh as any]) {
			for (const k of ['chat.restore_not_ready.body', 'chat.restore_generate.entry', 'chat.restore_failed.entry', 'chat.restore_failed.body']) {
				expect(locale.ui[k]).toBeUndefined()
			}
		}
	})
	it('no browser path generates a key from a failure: regeneratePgpKeyByUser is gone from chat.ts', () => {
		expect(read('services/chat.ts')).not.toMatch(/regeneratePgpKeyByUser/)
	})

	it('the shell start ends on already_exists and not_ready, and only other codes retry', () => {
		const start = read('services/shellChatStart.ts')
		expect(start).toContain("if (r.code === 'not_ready') {")
		expect(start).toContain("if (r.code === 'cancelled') {")
		expect(start).not.toContain("deps.showPgpFailure('pgp_restore_not_ready')")
		const tail = start.slice(start.indexOf("if (r.code === 'not_ready') {"))
		expect(start.slice(start.indexOf("if (r.code === 'cancelled') {"), start.indexOf('deps.retry(`pgp restore ${r.code}`)'))).not.toContain('showPgpFailure')
	})

	it('J823 行为 6: the replacement notice is removed and its locale key chat.replace_not_supported is gone from both locales', () => {
		expect(fs.existsSync(path.join(__dirname, '..', 'components', 'PgpRestoreFailedNotice.tsx'))).toBe(false)
		expect((en as any).ui['chat.replace_not_supported']).toBeUndefined()
		expect((zh as any).ui['chat.replace_not_supported']).toBeUndefined()
	})
})
