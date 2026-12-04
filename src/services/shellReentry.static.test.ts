/**
 * @jest-environment node
 */
/**
 * The shell start is re-entered after a real native wallet-ready event. Deprecated PGP status codes do not re-enter it.
 */
import * as fs from 'fs'
import * as path from 'path'

const chat = fs.readFileSync(path.join(__dirname, 'chat.ts'), 'utf8')

describe('shell start re-entry (chat.ts)', () => {
	it('listens to the native wallet-ready event once; deprecated PGP status is not a start trigger', () => {
		expect(chat).toMatch(/window\.addEventListener\(NATIVE_WALLET_READY_EVENT/)
		expect(chat).not.toContain('subscribePgpUpgradeState')
		expect(chat).toMatch(/installShellReentry\(\)\n\t\tinitChatInProgress = true/)
		expect(chat).toMatch(/if \(shellReentryInstalled \|\| typeof window === 'undefined'\) return/)
	})
	it('the wallet-ready restart has no count limit but a 1 s debounce, skips a running start and a started chat, and reuses initChat (its guards apply)', () => {
		const fn = chat.slice(chat.indexOf('export function restartShellChatAfterWalletReady'), chat.indexOf('/** Test hook'))
		expect(fn).toMatch(/initChatInProgress/)
		expect(fn).toMatch(/lastShellStartResult === 'started'/)
		expect(fn).toMatch(/nowMs - lastWalletReadyAskAt < REASK_DEBOUNCE_MS/)
		expect(fn).not.toMatch(/WALLET_READY_RESTART_MAX|walletReadyRestarts/)
		expect(fn).toMatch(/void initChat\(/)
		expect(chat).toMatch(/const REASK_DEBOUNCE_MS = 1_000/)
	})
	it('no WebSocket and no unbounded timer loop is introduced by the re-entry', () => {
		const block = chat.slice(chat.indexOf('const REASK_DEBOUNCE_MS'), chat.indexOf('const installShellReentry') + 600)
		expect(block).not.toMatch(/WebSocket|setInterval/)
	})
})
