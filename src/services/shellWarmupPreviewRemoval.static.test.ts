/**
 * Source-level residual guard for commit B (remove the read-only preview and the warmup preview grant).
 * The removed identifiers must not come back. The A-1 failed-report exclusion and the first-identity overlay line stay as decided.
 * Reads source text only; no key material.
 */
import fs from 'fs'
import path from 'path'

const SRC = path.resolve(__dirname, '..')
const SELF = path.basename(__filename)

function walk(dir: string, out: string[] = []): string[] {
	for (const name of fs.readdirSync(dir)) {
		const p = path.join(dir, name)
		if (fs.statSync(p).isDirectory()) walk(p, out)
		else if (/\.(ts|tsx)$/.test(name) && name !== SELF) out.push(p)
	}
	return out
}

const RESIDUAL_TERMS = [
	'shellChatWarmupPreview',
	'readOnlyPreview',
	'warmupPreview',
	'grantShellChatWarmup',
	'clearShellChatWarmupPreview',
	'readNativeHistoryForWarmup',
	'WarmupHistoryRead',
	'shellChatWarmupOwnerFromProfile',
	'onAlreadyExists',
	'previewAccount',
	'data-warmup-preview',
]

describe('the read-only preview and the warmup preview grant are removed (commit B)', () => {
	it('no residual term is left in the PWA source', () => {
		const hits = walk(SRC).flatMap((file) => {
			const text = fs.readFileSync(file, 'utf8')
			return RESIDUAL_TERMS.filter((term) => text.includes(term)).map((term) => `${path.relative(SRC, file)}: ${term}`)
		})
		expect(hits).toEqual([])
	})

	it('the locale keys of the removed local-first banner are gone', () => {
		for (const file of ['locale/en.json', 'locale/zh-CN.json']) {
			expect(fs.readFileSync(path.join(SRC, file), 'utf8')).not.toContain('chat.local_first.update')
		}
	})

	it('the failed report excludes pgp_restored and pgp_not_ready (A-1, adopted under the decided-presumption rule, r4a 7.1)', () => {
		const chat = fs.readFileSync(path.join(SRC, 'services/chat.ts'), 'utf8')
		expect(chat).toContain("result !== 'pgp_restored' && result !== 'pgp_not_ready'")
	})

	it('the first-identity overlay line is the same as 0e37b48c (same trigger; the PWA DOM, not a native popup)', () => {
		const gate = fs.readFileSync(path.join(SRC, 'components/AppEntryGate.tsx'), 'utf8')
		expect(gate).toContain('{!storageUnavailable && !(splashVisible && startupRetryOffered) && <IdentityEntryPrompt />}')
	})
})
