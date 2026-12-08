/**
 * @jest-environment node
 *
 * Copy keys of the chat identity notices are the chat.* set. The old pgp_* and
 * shell_identity_retry_* keys are internal and are not shown. Reads source and locale only; no key material.
 */
import fs from 'fs'
import path from 'path'

const read = (rel: string) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8')

describe('chat identity copy keys', () => {
	it('the browser failure notice is removed, and no component reads its copy keys', () => {
		expect(fs.existsSync(path.join(__dirname, 'PgpRestoreFailedNotice.tsx'))).toBe(false)
		expect(read('components/ShellChatUnavailableNotice.tsx')).not.toMatch(/chat\.restore_(failed|generate|not_ready)/)
	})

	it('the shell retry notice uses the chat.* retry key', () => {
		const src = read('components/ShellChatUnavailableNotice.tsx')
		expect(src).toMatch(/tu\('chat\.restore_retry\.body'\)/)
		expect(src).not.toMatch(/shell_identity_retry_/)
	})

	it('the locale has the chat.* keys in both languages, and none of the retired keys', () => {
		for (const f of ['locale/en.json', 'locale/zh-CN.json']) {
			const ui = (JSON.parse(read(f)) as { ui: Record<string, string> }).ui
			for (const k of ['chat.restore_failed.body', 'chat.restore_failed.entry', 'chat.restore_generate.entry', 'chat.restore_not_ready.body']) {
				expect(ui[k]).toBeUndefined()
			}
			for (const k of ['chat.restore_retry.body']) {
				expect(typeof ui[k]).toBe('string')
			}
			const retired = Object.keys(ui).filter((k) => /^(pgp_regen_|pgp_restore_failed_|pgp_restore_generate_|shell_identity_retry_)/.test(k))
			expect(retired).toEqual([])
		}
	})
})
