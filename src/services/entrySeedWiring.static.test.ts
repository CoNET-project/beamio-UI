/** @jest-environment node */
import { readFileSync } from 'fs'
import { join } from 'path'

const read = (rel: string) => readFileSync(join(__dirname, rel), 'utf8')
const count = (text: string, needle: string) => text.split(needle).length - 1

describe('same-account chat protection is wired at the writers (static)', () => {
	const app = read('../App.tsx')
	const chat = read('../pages/chat/chat.tsx')
	const gate = read('../components/AppEntryGate.tsx')

	it('App.tsx: the four call-row writers keep the React chats; the start stores the module record after its awaits', () => {
		expect(count(app, 'chats: chatsKeptForAccount(')).toBe(4)
		expect(app).toContain('setCoNET_Data(recordAfterAwait(temp, CoNET_Data))')
		expect(app).not.toMatch(/setCoNET_Data\(temp\)\s*\n\s*await storeSystemData\(\)/)
	})

	it('chat.tsx: the call-row upsert keeps the React chats', () => {
		expect(count(chat, 'chats: chatsKeptForAccount(currentProfiles[0], profiles?.[0])')).toBe(1)
	})

	it('AppEntryGate.tsx: every memory or page-copy record written to the module is built with keepConversations', () => {
		expect(count(gate, 'keepConversations(publicWalletSeed(eoa), CoNET_Data)')).toBe(4)
		expect(count(gate, '\n\t\t\t\tkeepConversations(seed, CoNET_Data)\n')).toBe(1)
		expect(gate).toContain('const writtenRecord = recoveredPageRecord(seed, answer.mnemonic, answer.blob)')
		expect(gate).toContain('const memoryRecord = recoveredPageRecord(keepConversations(publicWalletSeed(eoa), CoNET_Data), phrase)')
		expect(gate).toContain('const writtenRecord = recoveredPageRecord(keepConversations(publicWalletSeed(eoa), CoNET_Data), phrase)')
	})
})
