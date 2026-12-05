/**
 * R4-05 (J75): a pgpRestore answered `cancelled` (the wallet is locked) stops the start at pgp_not_ready without error or counted retry. It is entered again by
 * the existing NATIVE_WALLET_READY_EVENT (restartShellChatAfterWalletReady) and by a send (askShellChatStartForSend); a result other than 'started' never blocks
 * those re-entries. If a cancelled ever came from something other than the lock, the start would wait silently at pgp_not_ready until one of these two events.
 */
import fs from 'fs'
import path from 'path'

const chat = fs.readFileSync(path.join(__dirname, 'chat.ts'), 'utf8')

describe('the cancelled restore is re-entered by the existing events', () => {
	it('the wallet-ready event calls restartShellChatAfterWalletReady, which starts again unless the chat is already started', () => {
		expect(chat).toMatch(/addEventListener\(NATIVE_WALLET_READY_EVENT, \(\) => \{\s*restartShellChatAfterWalletReady\(\)/)
		const fn = chat.slice(chat.indexOf('export function restartShellChatAfterWalletReady'), chat.indexOf('export function askShellChatStartForSend'))
		expect(fn).toContain("if (lastShellStartResult === 'started') return 'skipped'")
		expect(fn).not.toContain("pgp_not_ready'")
		expect(fn).toContain('void initChat(setProfiles, setAllNodes, setGossip, false, newMessage)')
	})
	it('a send also asks for a start while the result is not started', () => {
		const fn = chat.slice(chat.indexOf('export function askShellChatStartForSend'))
		expect(fn.slice(0, 900)).toContain("if (lastShellStartResult === 'started') return 'live'")
	})
	it('shellChatStart: cancelled returns pgp_not_ready before the generic counted-retry line (no deps.retry for it)', () => {
		const start = fs.readFileSync(path.join(__dirname, 'shellChatStart.ts'), 'utf8')
		const iCancelled = start.indexOf("if (r.code === 'cancelled') {")
		const iGeneric = start.indexOf('deps.retry(`pgp restore ${r.code}`)')
		expect(iCancelled).toBeGreaterThan(0)
		expect(iGeneric).toBeGreaterThan(iCancelled)
		const block = start.slice(iCancelled, iGeneric)
		expect(block).toContain("return 'pgp_not_ready'")
		expect(block).not.toContain('deps.retry(')
	})
})
