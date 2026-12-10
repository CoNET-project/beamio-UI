/**
 * AUTHORITY_SUMS_EXCEPTIONS harness: four scenarios against new-named sibling copies
 * of the suite authority tree. Does not delete or mutate r16-authority-clean.
 *
 * Requires BEAMIO_VOICE_V4_AUTHORITY_DIR ending in …/r16-authority/spec/voice-v4
 * (set by the full-suite entry). Sibling harness roots live next to r16-authority.
 */
import path from 'node:path'
import fs from 'node:fs'

const LIVE_REL = 'fixtures/live-bb64e2db230f4ea3-encoded-key.json'
const LIVE_SHA = '825e796cab422cb2825e0e9b326f03ae5e097ad05f2e89a3aa7b8c31d9460c96'

function resolveHarnessRoots(): null | {
	extra: string
	corrupt: string
	missing: string
	clean: string
	cleanCanonical: string
} {
	const authorityDir = process.env.BEAMIO_VOICE_V4_AUTHORITY_DIR
	if (!authorityDir) return null
	const marker = `${path.sep}r16-authority${path.sep}spec${path.sep}voice-v4`
	const idx = authorityDir.lastIndexOf(marker)
	if (idx < 0) return null
	const taskRoot = authorityDir.slice(0, idx)
	return {
		extra: path.join(taskRoot, 'r16-authority-harness-extra/spec/voice-v4'),
		corrupt: path.join(taskRoot, 'r16-authority-harness-corrupt/spec/voice-v4'),
		missing: path.join(taskRoot, 'r16-authority-harness-missing/spec/voice-v4'),
		clean: path.join(taskRoot, 'r16-authority-harness-clean/spec/voice-v4'),
		cleanCanonical: path.join(taskRoot, 'r16-authority-clean/spec/voice-v4'),
	}
}

const roots = resolveHarnessRoots()

function loadAuthority() {
	const abs = require.resolve('../../test/voiceV4Authority.cjs')
	delete require.cache[abs]
	return require('../../test/voiceV4Authority.cjs') as {
		verify: () => unknown
		AUTHORITY_SUMS_EXCEPTIONS: ReadonlyArray<{ relative: string; sha256: string }>
	}
}

function withAuthorityDir<T>(dir: string, run: () => T): T {
	const prev = process.env.BEAMIO_VOICE_V4_AUTHORITY_DIR
	process.env.BEAMIO_VOICE_V4_AUTHORITY_DIR = dir
	try {
		return run()
	} finally {
		if (prev === undefined) delete process.env.BEAMIO_VOICE_V4_AUTHORITY_DIR
		else process.env.BEAMIO_VOICE_V4_AUTHORITY_DIR = prev
	}
}

const describeHarness = roots ? describe : describe.skip

describeHarness('AUTHORITY_SUMS_EXCEPTIONS harness', () => {
	test('exception table lists exactly four entries with path+sha256', () => {
		const { AUTHORITY_SUMS_EXCEPTIONS } = loadAuthority()
		expect(AUTHORITY_SUMS_EXCEPTIONS).toHaveLength(4)
		for (const entry of AUTHORITY_SUMS_EXCEPTIONS) {
			expect(entry.relative).toMatch(/^[a-z0-9./-]+$/i)
			expect(entry.sha256).toMatch(/^[a-f0-9]{64}$/)
		}
		expect(AUTHORITY_SUMS_EXCEPTIONS.map(e => e.relative).sort()).toEqual([
			'fixtures/live-bb64e2db230f4ea3-encoded-key.json',
			'vectors/wire/inbound-pipeline-shared.json',
			'vectors/wire/non-offer-admission-shared.json',
			'vectors/wire/offer-admission-shared.json',
		].sort())
	})

	test('harness trees exist and r16-authority-clean is intact', () => {
		expect(fs.existsSync(path.join(roots!.extra, 'UNAUTHORIZED_EXTRA.txt'))).toBe(true)
		expect(fs.existsSync(path.join(roots!.corrupt, LIVE_REL))).toBe(true)
		expect(fs.existsSync(path.join(roots!.missing, 'SHA256SUMS'))).toBe(true)
		expect(fs.existsSync(path.join(roots!.missing, 'CONTRACT-V4.md'))).toBe(false)
		expect(fs.existsSync(path.join(roots!.clean, 'SHA256SUMS'))).toBe(true)
		expect(fs.existsSync(path.join(roots!.cleanCanonical, 'CONTRACT-V4.md'))).toBe(true)
		expect(fs.existsSync(path.join(roots!.cleanCanonical, 'SHA256SUMS'))).toBe(true)
	})

	test('extra non-exception file fails verify', () => {
		const { verify } = loadAuthority()
		expect(() => withAuthorityDir(roots!.extra, () => verify())).toThrow(/extra authority file/)
	})

	test('corrupt allowlisted exception digest fails verify', () => {
		const crypto = require('node:crypto') as typeof import('node:crypto')
		const digest = crypto.createHash('sha256').update(fs.readFileSync(path.join(roots!.corrupt, LIVE_REL))).digest('hex')
		expect(digest).not.toBe(LIVE_SHA)
		const { verify } = loadAuthority()
		expect(() => withAuthorityDir(roots!.corrupt, () => verify())).toThrow(/exception file digest mismatch/)
	})

	test('missing SUMS-listed file fails verify', () => {
		const { verify } = loadAuthority()
		expect(() => withAuthorityDir(roots!.missing, () => verify())).toThrow(/authority file (missing|set mismatch)/)
	})

	test('clean SUMS-only tree passes verify', () => {
		const { verify } = loadAuthority()
		expect(() => withAuthorityDir(roots!.clean, () => verify())).not.toThrow()
		// Canonical clean left untouched for the suite.
		expect(() => withAuthorityDir(roots!.cleanCanonical, () => {
			const mod = loadAuthority()
			return mod.verify()
		})).not.toThrow()
	})
})
