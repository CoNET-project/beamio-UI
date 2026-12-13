/**
 * @jest-environment node
 *
 * D556c item 3 / continuation 6(a): before the shell forwards an accept to nativeVoiceV4Bridge.acceptReceived,
 * the caller's side must run acceptRelaysAreInfrastructure. On failure it must send one F7 frame
 * (expiresAt = createdAt + 15 min) via sendPreconnectCancelOnce({shell:true,f7:true}), then end the
 * local call as connection_lost — never an ordinary pre-connect cancel (offer.expiresAt).
 */
jest.mock('@/services/beamioTagWorkerBridge', () => ({}), { virtual: true })
jest.mock('@/utils/cashTreesNativePwaLog', () => ({ publishNativePwaLog: () => {} }))
jest.mock('./nativeIdentityPublic', () => ({ shellPublicEoaOrEmpty: jest.fn(() => '') }))

import { Wallet } from 'ethers'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import { shellPublicEoaOrEmpty } from './nativeIdentityPublic'
import { gateShellAcceptRelaysBeforeForward } from './shellAcceptRelayGate'
import { releasePreconnectCancelSend, F7_END_LIFETIME_MS } from '@/utils/voiceCallSession'

const PEER = '0x' + '2'.repeat(40)
const PEER_PGP = 'PEER-PGP-ARMOR'
const PEER_ROUTE = 'PEER-ROUTE-ARMOR'
const NODES = [{ domain: 'node.example' }]

const mockShellEoa = shellPublicEoaOrEmpty as jest.MockedFunction<typeof shellPublicEoaOrEmpty>

let key: string
let callerAddress: string
let nonce = 0

beforeEach(() => {
	jest.clearAllMocks()
	mockShellEoa.mockReturnValue('')
	const wallet = Wallet.createRandom()
	key = wallet.privateKey
	callerAddress = wallet.address
	nonce += 1
})

function callIds() {
	return { callId: String(nonce).padStart(2, '0').repeat(16), sessionId: 'e'.repeat(31) + String(nonce % 10) }
}

function offer(over: Partial<{ callId: string; sessionId: string; to: string; expiresAt: number }> = {}) {
	const ids = callIds()
	// Offer expires far from the F7 window so a mistaken cancel frame is distinguishable.
	return { callId: ids.callId, sessionId: ids.sessionId, to: PEER, expiresAt: Date.now() + 3_600_000, ...over }
}

function acceptOf(o: ReturnType<typeof offer>, okArmor: boolean) {
	const armor = okArmor ? '-----BEGIN PGP PUBLIC KEY BLOCK-----\nok\n-----END PGP PUBLIC KEY BLOCK-----' : ''
	return {
		type: 'voice_call_accept_v1' as const,
		proto: 4 as const,
		callId: o.callId,
		sessionId: o.sessionId,
		from: PEER,
		to: callerAddress,
		ev: { relayArmor: armor || undefined },
		eV: { relayArmor: armor || undefined },
	}
}

describe('gateShellAcceptRelaysBeforeForward (shell F7 before acceptReceived)', () => {
	test('infra pass → forward, no F7 send, no local end', async () => {
		const send = jest.fn(async () => true)
		const endLocal = jest.fn()
		const o = offer()
		const result = await gateShellAcceptRelaysBeforeForward({
			accept: acceptOf(o, true),
			offer: o,
			privateKey: key,
			chats: [],
			nodes: NODES,
			callRows: null,
			send,
			resolvePeer: async () => ({ peerPgp: PEER_PGP, peerRoute: PEER_ROUTE }),
			endLocalAsConnectionLost: endLocal,
			isInfra: async () => true,
		})
		expect(result).toBe('forward')
		expect(send).not.toHaveBeenCalled()
		expect(endLocal).not.toHaveBeenCalled()
	})

	test('infra fail → one F7 frame (not ordinary cancel), then connection_lost; never forward', async () => {
		const send = jest.fn(async () => true)
		const endLocal = jest.fn()
		const o = offer()
		const order: string[] = []
		send.mockImplementation(async () => {
			order.push('send')
			return true
		})
		endLocal.mockImplementation(() => {
			order.push('end')
		})
		mockShellEoa.mockReturnValue(callerAddress)

		const result = await gateShellAcceptRelaysBeforeForward({
			accept: acceptOf(o, true),
			offer: o,
			privateKey: '',
			chats: [],
			nodes: NODES,
			callRows: null,
			send,
			resolvePeer: async () => ({ peerPgp: PEER_PGP, peerRoute: PEER_ROUTE }),
			endLocalAsConnectionLost: endLocal,
			isInfra: async () => false,
		})
		expect(result).toBe('blocked')
		expect(send).toHaveBeenCalledTimes(1)
		expect(endLocal).toHaveBeenCalledTimes(1)
		expect(order).toEqual(['send', 'end'])

		const text = String(send.mock.calls[0][1])
		const signal = JSON.parse(text) as { type: string; expiresAt: number; createdAt: number; callId: string; sessionId: string }
		expect(signal.type).toBe('voice_end_v1')
		expect(signal.callId).toBe(o.callId)
		expect(signal.sessionId).toBe(o.sessionId)
		// F7: lifetime from its own createdAt, not the offer's expiresAt.
		expect(signal.expiresAt).toBe(signal.createdAt + F7_END_LIFETIME_MS)
		expect(signal.expiresAt).not.toBe(o.expiresAt)
		expect(send.mock.calls[0][4]).toEqual(expect.objectContaining({ beamioNoPush: true, pageDirect: true }))

		releasePreconnectCancelSend(o.callId, o.sessionId)
	})

	test('a second gate for the same call does not send a second F7 (claim once)', async () => {
		const send = jest.fn(async () => true)
		const endLocal = jest.fn()
		const o = offer()
		mockShellEoa.mockReturnValue(callerAddress)
		const args = {
			accept: acceptOf(o, true),
			offer: o,
			privateKey: '',
			chats: [] as never[],
			nodes: NODES,
			callRows: null as null,
			send,
			resolvePeer: async () => ({ peerPgp: PEER_PGP, peerRoute: PEER_ROUTE }),
			endLocalAsConnectionLost: endLocal,
			isInfra: async () => false,
		}
		expect(await gateShellAcceptRelaysBeforeForward(args)).toBe('blocked')
		expect(await gateShellAcceptRelaysBeforeForward(args)).toBe('blocked')
		expect(send).toHaveBeenCalledTimes(1)
		expect(endLocal).toHaveBeenCalledTimes(2)
		releasePreconnectCancelSend(o.callId, o.sessionId)
	})

	test('a stale call binding after relay lookup suppresses F7 and forwarding', async () => {
		const send = jest.fn(async () => true)
		const endLocal = jest.fn()
		const o = offer()
		const result = await gateShellAcceptRelaysBeforeForward({
			accept: acceptOf(o, true), offer: o, privateKey: '', chats: [], nodes: NODES,
			callRows: null, send,
			resolvePeer: async () => ({ peerPgp: PEER_PGP, peerRoute: PEER_ROUTE }),
			endLocalAsConnectionLost: endLocal,
			isInfra: async () => false,
			isStillBound: () => false,
		})
		expect(result).toBe('blocked')
		expect(send).not.toHaveBeenCalled()
		expect(endLocal).not.toHaveBeenCalled()
	})

	test('accept relay matching own mailbox armor blocks, sends F7, and ends local call', async () => {
		const send = jest.fn(async () => true)
		const endLocal = jest.fn()
		const o = offer()
		const accept = acceptOf(o, true)
		mockShellEoa.mockReturnValue(callerAddress)
		const result = await gateShellAcceptRelaysBeforeForward({
			accept,
			offer: o,
			privateKey: '',
			chats: [],
			nodes: NODES,
			callRows: null,
			send,
			resolvePeer: async () => ({ peerPgp: PEER_PGP, peerRoute: PEER_ROUTE }),
			mailboxes: { ownMailboxArmor: accept.ev.relayArmor, peerMailboxArmor: PEER_ROUTE },
			endLocalAsConnectionLost: endLocal,
			isInfra: async () => true,
		})
		expect(result).toBe('blocked')
		expect(send).toHaveBeenCalledTimes(1)
		expect(endLocal).toHaveBeenCalledTimes(1)
		releasePreconnectCancelSend(o.callId, o.sessionId)
	})

	test('accept relay matching peer mailbox armor blocks, sends F7, and ends local call', async () => {
		const send = jest.fn(async () => true)
		const endLocal = jest.fn()
		const o = offer()
		const accept = acceptOf(o, true)
		mockShellEoa.mockReturnValue(callerAddress)
		const result = await gateShellAcceptRelaysBeforeForward({
			accept,
			offer: o,
			privateKey: '',
			chats: [],
			nodes: NODES,
			callRows: null,
			send,
			resolvePeer: async () => ({ peerPgp: PEER_PGP, peerRoute: accept.eV.relayArmor }),
			endLocalAsConnectionLost: endLocal,
			isInfra: async () => true,
		})
		expect(result).toBe('blocked')
		expect(send).toHaveBeenCalledTimes(1)
		expect(endLocal).toHaveBeenCalledTimes(1)
		releasePreconnectCancelSend(o.callId, o.sessionId)
	})
})

describe('App.tsx wires the gate before acceptReceived', () => {
	test('shell accept path calls gateShellAcceptRelaysBeforeForward before acceptReceived', () => {
		const app = readFileSync(resolve(__dirname, '../App.tsx'), 'utf8')
		const gateImpl = readFileSync(resolve(__dirname, './shellAcceptRelayGate.ts'), 'utf8')
		expect(app).toContain("from '@/services/shellAcceptRelayGate'")
		expect(app).toContain('gateShellAcceptRelaysBeforeForward')
		const gate = app.indexOf('gateShellAcceptRelaysBeforeForward')
		const forward = app.indexOf('nativeVoiceV4Bridge.acceptReceived')
		expect(gate).toBeGreaterThan(0)
		expect(forward).toBeGreaterThan(gate)
		const block = app.slice(gate, forward)
		expect(block).toContain('connection_lost')
		// F7 flags live in the gate helper (sendPreconnectCancelOnce({shell:true,f7:true})).
		expect(gateImpl).toContain('shell: true')
		expect(gateImpl).toContain('f7: true')
		expect(block).toContain('mailboxes')
	})
})
