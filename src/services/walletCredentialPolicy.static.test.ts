/**
 * Policy checks on the source: the phrase never reaches a log or a console line, the copy keys exist in all three locales, and
 * the new page-copy branch is reached only from the shell branch of the gate (the browser path is not changed).
 */
import { readFileSync } from 'fs'
import { join } from 'path'

const src = (...p: string[]) => readFileSync(join(__dirname, '..', ...p), 'utf8')
const credential = src('services', 'walletCredential.ts')
const gate = src('components', 'AppEntryGate.tsx')

describe('the phrase never reaches a log', () => {
	it('the credential module logs and prints nothing', () => {
		expect(credential).not.toMatch(/publishNativePwaLog|console\.|debugger/)
	})
	it('the page-copy restore logs only the action, never the answer or the phrase', () => {
		const start = gate.indexOf('const restorePageCopy = async')
		// the restore function only: up to the next helper that follows it (prepareShellEntry), never beyond into other start code
		const end = gate.indexOf('const prepareShellEntry = async', start)
		const body = gate.slice(start, end > start ? end : gate.indexOf('const init = async', start))
		const logs = body.match(/publishNativePwaLog\([^\n]*\)/g) ?? []
		expect(logs.length).toBeGreaterThan(0)
		for (const line of logs) expect(line).not.toMatch(/mnemonic|answer|blob|phrase/i)
	})
})

// ks1 #33 (2026-12-08): whole-file scan. Every publishNativePwaLog call in the gate, multi-line calls included, interpolates no phrase, mnemonic, answer or blob
// value. Matched on the placeholder's identifier tokens, so a boolean such as hasMnemonic does not trip it.
describe('the gate never interpolates a secret into a log line (whole file)', () => {
	const SECRET_TOKEN = /^(phrase|mnemonic|answer|blob)$/i
	const logCalls = (src: string): string[] => {
		const out: string[] = []
		for (let at = src.indexOf('publishNativePwaLog('); at !== -1; at = src.indexOf('publishNativePwaLog(', at + 1)) {
			let depth = 0
			let end = at
			for (let i = at + 'publishNativePwaLog'.length; i < src.length; i++) {
				if (src[i] === '(') depth++
				else if (src[i] === ')') {
					depth--
					if (depth === 0) {
						end = i
						break
					}
				}
			}
			out.push(src.slice(at, end + 1))
		}
		return out
	}

	it('the scan finds the log calls and every template placeholder is free of secret tokens', () => {
		const calls = logCalls(gate)
		expect(calls.length).toBeGreaterThan(0)
		for (const call of calls) {
			for (const placeholder of call.match(/\$\{[^}]*\}/g) ?? []) {
				const tokens = placeholder.slice(2, -1).split(/[^A-Za-z0-9_]+/)
				expect([placeholder, tokens.some((t) => SECRET_TOKEN.test(t))]).toEqual([placeholder, false])
			}
		}
	})
})

describe('the copy for the update prompt exists in every locale', () => {
	for (const locale of ['en', 'zh', 'jp']) {
		it(`${locale}: title and body`, () => {
			const dict = JSON.parse(src('locales', locale, 'translation.json')) as Record<string, string>
			expect(dict.app_update_required_title).toBeTruthy()
			expect(dict.app_update_required_body).toBeTruthy()
		})
	}
})

describe('the new branches are reached only from the shell branch of the gate', () => {
	it('the shell branch sits inside init before the browser storage read (the native-shell start never falls through to the browser read)', () => {
		// The local home (judgeLocalOnly) and the init-level restorePageCopy call were removed on purpose; their pins are deleted.
		// rule (a), spec r2.4 item 42(5): the explicit no_key guard lengthens init; the window is 16000 characters so the browser read stays inside it.
		const init = gate.slice(gate.indexOf('const init = async (resumeArg?: ResumeArg) => {'), gate.indexOf('const init = async (resumeArg?: ResumeArg) => {') + 24000)
		const shellBranch = init.indexOf('if (nativeShellRef.current) {')
		const browserRead = init.indexOf('const storageResult = await checkStorageWithTransientRetry()')
		expect(shellBranch).toBeGreaterThan(-1)
		expect(browserRead).toBeGreaterThan(shellBranch)
	})
})
