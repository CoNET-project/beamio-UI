/**
 * @jest-environment node
 *
 * Pre-connect cancel in the accept-to-active window (Chat call protocol §5A, B6 §7,守则 §2.7 J1017 / J1019), decision level:
 * - a setup failure before active notifies the peer (browser end);
 * - an active call and a peer end never send back, and a connection lost after active never sends back;
 * - a hang-up in the accept-to-active window sends through the page path (callRows gating lifted for an accepted call);
 * - the receiving page ends the accepted call it names, and only that call.
 */
jest.mock('@/services/beamioTagWorkerBridge', () => ({}), { virtual: true })
jest.mock('@/utils/cashTreesNativePwaLog', () => ({ publishNativePwaLog: () => {} }))
jest.mock('@/utils/cashTreesNativeNfc', () => ({ dispatchNativeSystemCallAction: jest.fn() }))
jest.mock('./nativeIdentityPublic', () => ({ shellPublicEoaOrEmpty: jest.fn(() => '') }))

import { Wallet } from 'ethers'
import { incomingCancelApplies, preconnectCancelDue, sendBrowserPreAnswerCancel } from './preconnectCancelSend'

const PEER = '0x' + '2'.repeat(40)
const NODES = [{ domain: 'node.example' }]

const mockSend = jest.fn<Promise<boolean>, unknown[]>()
const mockPeer = jest.fn<Promise<{ peerPgp: string; peerRoute: string }>, unknown[]>()
let nonce = 0

beforeEach(() => {
	jest.clearAllMocks()
	mockSend.mockResolvedValue(true)
	mockPeer.mockResolvedValue({ peerPgp: 'PEER-PGP', peerRoute: 'PEER-ROUTE' })
	nonce += 1
})

describe('J1017 failSetup: a setup failure before active notifies the peer', () => {
	test('a browser setup failure before active is due', () => {
		expect(preconnectCancelDue({
			browserEnd: { cause: 'voice_accept_or_relay_failed', notifyPeer: false },
			proto: 4, wasConnected: false, notifyPeer: false,
		})).toBe(true)
	})

	test('the same failure on a call that is already active sends nothing', () => {
		expect(preconnectCancelDue({
			browserEnd: { cause: 'voice_accept_or_relay_failed', notifyPeer: false },
			proto: 4, wasConnected: true, notifyPeer: false,
		})).toBe(false)
	})

	test('a V4 failure of a call that is not V4 (proto 3) sends nothing', () => {
		expect(preconnectCancelDue({
			browserEnd: { cause: 'voice_accept_or_relay_failed', notifyPeer: false },
			proto: 3, wasConnected: false, notifyPeer: false,
		})).toBe(false)
	})
})

describe('J1019: a call the peer ended never sends back, and a connection lost after active never sends back', () => {
	test('the peer ended the call: this side does not send', () => {
		expect(preconnectCancelDue({
			browserEnd: { cause: 'authenticated_peer_end', notifyPeer: false },
			proto: 4, wasConnected: false, notifyPeer: false,
		})).toBe(false)
	})

	test('a connection lost after active sends nothing', () => {
		expect(preconnectCancelDue({
			browserEnd: { cause: 'connection_lost', notifyPeer: false },
			proto: 4, wasConnected: true, notifyPeer: false,
		})).toBe(false)
	})

	test('an active call that is hung up normally keeps the original path: no pre-connect cancel', () => {
		expect(preconnectCancelDue({ proto: 4, wasConnected: true, notifyPeer: true })).toBe(false)
	})
})

describe('accept-to-active window: a hang-up before active sends the cancel once', () => {
	const ids = () => ({ callId: String(nonce).padStart(2, '0').repeat(16), sessionId: 'e'.repeat(31) + String(nonce % 10) })

	const base = () => ({
		offer: { ...ids(), to: PEER, expiresAt: Date.now() + 900_000 },
		toAddress: PEER, proto: 4, wasConnected: false, notifyPeer: true, requestedStatus: 'ended',
		privateKey: Wallet.createRandom().privateKey, chats: [], nodes: NODES,
		// The page passes null for an accepted call (the callee holds no outgoing row for it).
		callRows: null, shell: false, send: mockSend, resolvePeer: mockPeer,
	})

	test('an accepted callee hung up before active sends one cancel to the caller', async () => {
		const args = base()
		expect(await sendBrowserPreAnswerCancel(args)).toBe(true)
		expect(mockSend).toHaveBeenCalledTimes(1)
		expect(await sendBrowserPreAnswerCancel(args)).toBe(false)
		expect(mockSend).toHaveBeenCalledTimes(1)
	})

	test('the same call hung up after it became active sends nothing from this path', async () => {
		expect(await sendBrowserPreAnswerCancel({ ...base(), wasConnected: true })).toBe(false)
		expect(mockSend).not.toHaveBeenCalled()
	})
})

describe('J1025 二: the cancel goes only to the relay the peer has announced (fail-closed)', () => {
	const offer = { callId: 'j'.repeat(32), sessionId: 'k'.repeat(32), expiresAt: Date.now() + 900_000 }
	const args = () => ({
		offer, toAddress: PEER, proto: 4, wasConnected: false, notifyPeer: true, requestedStatus: 'ended',
		privateKey: Wallet.createRandom().privateKey, chats: [], nodes: NODES,
		callRows: null, shell: false, send: mockSend, resolvePeer: mockPeer,
	})

	test('a peer that has not announced a relay gets no cancel, and a later hang-up may still send', async () => {
		mockPeer.mockResolvedValue({ peerPgp: 'PEER-PGP', peerRoute: '' })
		expect(await sendBrowserPreAnswerCancel(args())).toBe(false)
		expect(mockSend).not.toHaveBeenCalled()
		mockPeer.mockResolvedValue({ peerPgp: 'PEER-PGP', peerRoute: 'PEER-ROUTE' })
		expect(await sendBrowserPreAnswerCancel(args())).toBe(true)
		expect(mockSend).toHaveBeenCalledTimes(1)
	})
})

describe('the receiving page ends an accepted call that is not active yet, and only that call', () => {
	const Y = { callId: 'y'.repeat(32), sessionId: 'y'.repeat(32) }
	const X = { callId: 'x'.repeat(32), sessionId: 'x'.repeat(32) }

	test('an accepted call not yet active takes the cancel of that call', () => {
		expect(incomingCancelApplies({ ringing: false, accepting: false, acceptingIds: null, connected: Y }, Y)).toBe(true)
	})

	test('an accepted call not yet active ignores the cancel of another call', () => {
		expect(incomingCancelApplies({ ringing: false, accepting: false, acceptingIds: null, connected: Y }, X)).toBe(false)
	})

	test('with nothing ringing, accepting or connected, nothing applies (unchanged)', () => {
		expect(incomingCancelApplies({ ringing: false, accepting: false, acceptingIds: null, connected: null }, Y)).toBe(false)
	})
})
