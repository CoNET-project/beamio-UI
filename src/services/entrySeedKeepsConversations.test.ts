/**
 * @jest-environment node
 */
/**
 * The entry gate runs again while the app is open. What it puts in the module record must not take the conversations of the same account
 * away from a later writer that builds the page state from that record. Real seed and real writer; SYNTHETIC values only.
 */
const mockFlush = jest.fn(async () => true)
jest.mock('@/services/beamio', () => ({ flushStoreSystemData: () => mockFlush() }))
jest.mock('@/utils/resolveBeamioAaFromCardFactory', () => ({ resolveBeamioAaOnConet: async () => '0x' + 'ee'.repeat(20) }))
jest.mock('@/services/chat', () => ({}))
jest.mock('./chatWorkerBridge', () => ({ initShellIdentityOnly: jest.fn(), forgetInitRefusal: jest.fn() }))
jest.mock('./coNETNodeRead', () => ({ readNodeListForInit: async () => [] }))
jest.mock('./nativeRecovery', () => ({ queryNativeWalletStatus: jest.fn() }))
jest.mock('./nativeChatRouteRegister', () => ({ probeNativeCapabilities: jest.fn() }))

import * as fs from 'fs'
import * as path from 'path'
import { keepConversations } from './entrySeed'
import { publicWalletSeed } from './nativeWallet'
import * as globals from '@/utils/globals'
import { ensureConetAaForProfileAndPersist } from '@/utils/ensureConetAa'

const seedFor = (eoa: string, current: unknown) => keepConversations(publicWalletSeed(eoa), current)
const EOA = '0x' + '11'.repeat(20)
const OTHER = '0x' + '22'.repeat(20)
const row = { address: '0x' + 'ab'.repeat(20), messages: [{ id: '1', sendId: 'syn-1', text: 'synthetic' }] }
const held = () => ({ mnemonicPhrase: 'synthetic phrase', profiles: [{ keyID: EOA, privateKeyArmor: 'synthetic key', chats: [row], phoneCalls: [{ callId: 'c' }] }] })

describe('the public seed of the same account', () => {
	it('a writer that runs after the gate ran again publishes the conversations, not an empty list', async () => {
		globals.setCoNET_Data(held() as never)
		globals.setCoNET_Data(seedFor(EOA, globals.CoNET_Data))
		const published: any[] = []
		await ensureConetAaForProfileAndPersist(globals.CoNET_Data!.profiles![0], (next) => published.push(next))
		expect(published).toHaveLength(1)
		expect(published[0][0].chats).toEqual([row])
		expect(published[0][0].phoneCalls).toEqual([{ callId: 'c' }])
	})
	it('carries no key and no phrase', () => {
		const seed: any = seedFor(EOA.toUpperCase().replace('0X', '0x'), held())
		expect(seed.mnemonicPhrase).toBeUndefined()
		expect(seed.profiles[0].privateKeyArmor).toBeUndefined()
		expect(seed.profiles[0].chats).toEqual([row])
	})
	it('carries the smart-account address, so the writer that would set it again publishes nothing', async () => {
		const record: any = held()
		record.profiles[0].aaAccount = '0x' + 'ee'.repeat(20)
		globals.setCoNET_Data(record as never)
		globals.setCoNET_Data(seedFor(EOA, globals.CoNET_Data))
		expect((globals.CoNET_Data as any).profiles[0].aaAccount).toBe('0x' + 'ee'.repeat(20))
		const published: any[] = []
		await ensureConetAaForProfileAndPersist(globals.CoNET_Data!.profiles![0], (next) => published.push(next))
		expect(published).toHaveLength(0)
	})
	it('another account carries nothing', () => {
		const seed: any = seedFor(OTHER, held())
		expect(seed.profiles[0].chats).toBeUndefined()
		expect(seed.profiles[0].phoneCalls).toBeUndefined()
	})
	it('both entries of the gate use it', () => {
		const gate = fs.readFileSync(path.join(__dirname, '..', 'components', 'AppEntryGate.tsx'), 'utf8')
		expect(gate.split('const seed = keepConversations(publicWalletSeed(eoa), CoNET_Data)').length - 1).toBe(2)
	})
})
