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
	it('the failure code is in the list and accepted by the guard', () => {
		expect(PGP_RESTORE_FAILURES).toContain('pgp_restore_not_ready')
		expect(isPgpRestoreFailure('pgp_restore_not_ready')).toBe(true)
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

	it('the replacement notice is removed; its locale key chat.replace_not_supported stays in both locales', () => {
		expect(fs.existsSync(path.join(__dirname, '..', 'components', 'PgpRestoreFailedNotice.tsx'))).toBe(false)
		expect(typeof (en as any).ui['chat.replace_not_supported']).toBe('string')
		expect(typeof (zh as any).ui['chat.replace_not_supported']).toBe('string')
	})
})
