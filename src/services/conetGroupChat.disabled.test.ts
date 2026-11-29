/** @jest-environment jsdom */
import 'fake-indexeddb/auto'
Object.assign(globalThis, { structuredClone: (value: unknown) => JSON.parse(JSON.stringify(value)) })

const mockOnInbound = jest.fn(() => jest.fn())
const mockRoster = jest.fn()
const mockSend = jest.fn()
const mockTombstone = jest.fn()
jest.mock('./chatWorkerBridge', () => ({
	issueWorkerGroupRoster: (...args: unknown[]) => mockRoster(...args),
	issueWorkerGroupTombstone: (...args: unknown[]) => mockTombstone(...args),
	onGroupInbound: (...args: unknown[]) => mockOnInbound(...args),
	sendWorkerGroupMessage: (...args: unknown[]) => mockSend(...args),
}))
jest.mock('@conet.project/chat-sdk', () => ({
	GroupStateV1: class {},
	assertGroupAdminProposalV1: jest.fn(),
}))

import {
	createGroupChat,
	endGroupChat,
	listGroupChats,
	loadGroupChats,
	sendGroupChatMessage,
	startGroupChatInbound,
} from './conetGroupChat'

const DB = 'beamio-group-chat-v1'
const OWNER = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const preserved = {
	v: 1,
	groups: {
		'group-sentinel': {
			roster: { groupId: 'group-sentinel', issuedAt: 123 },
			tombstone: null,
			messages: [{ sendId: 'legacy-pending-sentinel', seq: 4, body: 'preserve-me' }],
			proposals: [],
			nextSeq: 5,
		},
	},
}

function request<T>(req: IDBRequest<T>): Promise<T> {
	return new Promise((resolve, reject) => {
		req.onsuccess = () => resolve(req.result)
		req.onerror = () => reject(req.error)
	})
}

async function readStored(): Promise<unknown> {
	const db = await request(indexedDB.open(DB, 1))
	const value = await request(db.transaction('groups', 'readonly').objectStore('groups').get(OWNER))
	db.close()
	return value
}

beforeEach(async () => {
	mockOnInbound.mockClear()
	mockRoster.mockReset()
	mockSend.mockReset()
	mockTombstone.mockReset()
	const open = indexedDB.open(DB, 1)
	open.onupgradeneeded = () => {
		if (!open.result.objectStoreNames.contains('groups')) open.result.createObjectStore('groups')
	}
	const db = await request(open)
	await new Promise<void>((resolve, reject) => {
		const tx = db.transaction('groups', 'readwrite')
		tx.objectStore('groups').put(preserved, OWNER)
		tx.oncomplete = () => resolve()
		tx.onerror = () => reject(tx.error)
	})
	db.close()
})

it('does not subscribe, load, mutate, consume, confirm or delete stored group state while disabled', async () => {
	const openSpy = jest.spyOn(indexedDB, 'open')
	startGroupChatInbound()
	await loadGroupChats(OWNER)
	expect(listGroupChats()).toEqual([])
	await expect(createGroupChat({ name: 'x', memberEoas: [], routes: [] })).rejects.toThrow('group_chat_disabled')
	await expect(sendGroupChatMessage('group-sentinel', 'x', [])).rejects.toThrow('group_chat_disabled')
	await expect(endGroupChat('group-sentinel', [])).rejects.toThrow('group_chat_disabled')
	expect(openSpy).not.toHaveBeenCalled()
	expect(mockOnInbound).not.toHaveBeenCalled()
	expect(mockRoster).not.toHaveBeenCalled()
	expect(mockSend).not.toHaveBeenCalled()
	expect(mockTombstone).not.toHaveBeenCalled()
	openSpy.mockRestore()
	expect(await readStored()).toEqual(preserved)
})
