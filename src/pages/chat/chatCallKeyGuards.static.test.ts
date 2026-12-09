import { readFileSync } from 'fs'
import { join } from 'path'

// Source-level pins for the two call paths that build a wallet from the page
// signing key. A missing key must not throw out of a timer callback, and a
// rejected call must still reach the finally that resets incomingVoiceAction.
const CHAT = readFileSync(join(__dirname, 'chat.tsx'), 'utf8')

describe('chat call signing-key guards (static)', () => {
	it('C1: ring-timeout callback returns before building a wallet when no signing key is loaded', () => {
		const start = CHAT.indexOf("if (current?.status === 'ringing') {")
		expect(start).toBeGreaterThan(-1)
		const slice = CHAT.slice(start, start + 1200)
		const guardAt = slice.indexOf('if (!privateKey) return')
		const walletAt = slice.indexOf('new ethers.Wallet(privateKey)')
		expect(walletAt).toBeGreaterThan(-1)
		expect(guardAt).toBeGreaterThan(-1)
		expect(guardAt).toBeLessThan(walletAt)
	})

	it('C2: rejectVoiceCall builds the wallet inside try so finally resets incomingVoiceAction', () => {
		const start = CHAT.indexOf('const rejectVoiceCall = useCallback(')
		expect(start).toBeGreaterThan(-1)
		const end = CHAT.indexOf('}, [', start)
		const body = CHAT.slice(start, end)
		const tryAt = body.indexOf('try {')
		const walletAt = body.indexOf('new ethers.Wallet(privateKey)')
		expect(tryAt).toBeGreaterThan(-1)
		expect(walletAt).toBeGreaterThan(-1)
		expect(walletAt).toBeGreaterThan(tryAt)
		expect(body.indexOf("setIncomingVoiceAction('declining')")).toBeLessThan(tryAt)
		// the finally block comes after the wallet build and resets the state to idle (a rejected call must not leave it declining)
		const finallyAt = body.indexOf('finally {')
		expect(finallyAt).toBeGreaterThan(walletAt)
		expect(body.indexOf("setIncomingVoiceAction('idle')", finallyAt)).toBeGreaterThan(finallyAt)
	})
})
