/**
 * @jest-environment node
 *
 * Pre-connect cancel send rules (Chat call protocol §5A), exercised at runtime: the caller's send decision, the send itself
 * (who, to which route, once, released on failure) and the callee's cancel filter during an accept. The page and the relay
 * are mocked; the signal is real and signed by the same code path as the page.
 */
jest.mock('@/services/beamioTagWorkerBridge', () => ({}), { virtual: true })
jest.mock('@/utils/cashTreesNativePwaLog', () => ({ publishNativePwaLog: () => {} }))
jest.mock('@/utils/cashTreesNativeNfc', () => ({ dispatchNativeSystemCallAction: jest.fn() }))
jest.mock('./nativeIdentityPublic', () => ({ shellPublicEoaOrEmpty: jest.fn(() => '') }))

import { Wallet } from 'ethers'
import { shellPublicEoaOrEmpty } from './nativeIdentityPublic'
import { incomingCancelApplies, nativeV4ActiveKeyIsCall, preconnectCancelDue, preconnectCancelTerminalDecision, sendBrowserPreAnswerCancel, sendPreconnectCancelOnce } from './preconnectCancelSend'
import { claimPreconnectCancelSend, releasePreconnectCancelSend, verifiedPreconnectCancelFromLine } from '@/utils/voiceCallSession'

const CALL = 'c'.repeat(32)
const SESSION = 'd'.repeat(32)
const PEER = '0x' + '2'.repeat(40)
const PEER_PGP = 'PEER-PGP-ARMOR'
const PEER_ROUTE = 'PEER-ROUTE-ARMOR'
const NODES = [{ domain: 'node.example' }]

// The page passes these in (chat.tsx); the module imports neither the chat service nor the controller.
const mockSend = jest.fn<Promise<boolean>, unknown[]>()
const mockPeer = jest.fn<Promise<{ peerPgp: string; peerRoute: string }>, unknown[]>()
const mockShellEoa = shellPublicEoaOrEmpty as jest.MockedFunction<typeof shellPublicEoaOrEmpty>

let key: string
let callerAddress: string
let nonce = 0

beforeEach(() => {
	jest.clearAllMocks()
	mockSend.mockResolvedValue(true)
	mockPeer.mockResolvedValue({ peerPgp: PEER_PGP, peerRoute: PEER_ROUTE })
	mockShellEoa.mockReturnValue('')
	const wallet = Wallet.createRandom()
	key = wallet.privateKey
	callerAddress = wallet.address
	// A fresh call per test: the once-per-call claim is process-wide.
	nonce += 1
})

function callIds(): { callId: string; sessionId: string } {
	return { callId: String(nonce).padStart(2, '0').repeat(16), sessionId: 'e'.repeat(31) + String(nonce % 10) }
}

function offer(over: Partial<{ callId: string; sessionId: string; to: string; expiresAt: number }> = {}) {
	const ids = callIds()
	return { callId: ids.callId, sessionId: ids.sessionId, to: PEER, expiresAt: Date.now() + 900_000, ...over }
}

describe('preconnectCancelDue: the caller decides when to send', () => {
	test('a page hang-up that notifies the peer sends, through the browser end too', () => {
		expect(preconnectCancelDue({
			browserEnd: { cause: 'local_hangup', notifyPeer: true, status: undefined },
			proto: 4, wasConnected: false, notifyPeer: false,
		})).toBe(true)
	})

	test('a browser ring timeout (timed_out) sends', () => {
		expect(preconnectCancelDue({
			browserEnd: { cause: 'local_hangup', notifyPeer: false, status: 'timed_out' },
			proto: 4, wasConnected: false, notifyPeer: false,
		})).toBe(true)
	})

	test('an account change or a local detach with no notify does not send', () => {
		expect(preconnectCancelDue({
			browserEnd: { cause: 'account_changed', notifyPeer: false },
			proto: 4, wasConnected: false, notifyPeer: false,
		})).toBe(false)
		expect(preconnectCancelDue({
			browserEnd: { cause: 'local_hangup', notifyPeer: false },
			proto: 4, wasConnected: false, notifyPeer: false,
		})).toBe(false)
	})

	test('a connected call, or a call that is not V4, never sends the pre-connect cancel', () => {
		expect(preconnectCancelDue({ proto: 4, wasConnected: true, notifyPeer: true })).toBe(false)
		expect(preconnectCancelDue({ proto: 3, wasConnected: false, notifyPeer: true })).toBe(false)
	})

	test('the page path without a browser end: notify or timed_out sends', () => {
		expect(preconnectCancelDue({ proto: 4, wasConnected: false, notifyPeer: true })).toBe(true)
		expect(preconnectCancelDue({ proto: 4, wasConnected: false, notifyPeer: false, requestedStatus: 'timed_out' })).toBe(true)
		expect(preconnectCancelDue({ proto: 4, wasConnected: false, notifyPeer: false })).toBe(false)
	})
})

describe('R6-1 (J1017, J1129, J1169 (a)): a browser connection lost before active notifies the peer', () => {
	const lostBeforeActive = { cause: 'connection_lost', notifyPeer: false, status: 'ended' }

	test('a connection lost before active is due from the browser end (voice_temp_reused ends the setup as connection_lost)', () => {
		expect(preconnectCancelDue({ browserEnd: lostBeforeActive, proto: 4, wasConnected: false, notifyPeer: false })).toBe(true)
	})

	test('the send is one voice_end_v1 with NoPush, once per call', async () => {
		const o = offer()
		const args = { offer: o, privateKey: key, chats: [], nodes: NODES, callRows: null, shell: false, send: mockSend, resolvePeer: mockPeer }
		expect(preconnectCancelDue({ browserEnd: lostBeforeActive, proto: 4, wasConnected: false, notifyPeer: false })).toBe(true)
		expect(await sendPreconnectCancelOnce(args)).toBe(true)
		expect(await sendPreconnectCancelOnce(args)).toBe(false)
		expect(mockSend).toHaveBeenCalledTimes(1)
		const [, text, , , opts] = mockSend.mock.calls[0]
		expect(opts).toEqual({ beamioNoPush: true, pageDirect: true, recipientRouteArmored: PEER_ROUTE })
		expect(JSON.parse(text as string)).toMatchObject({ type: 'voice_end_v1', callId: o.callId, sessionId: o.sessionId })
	})

	test('receiving side (J1219): the peer verifies the caller\'s cancel, which applies to its accepted call that is not active yet', async () => {
		const o = offer()
		expect(preconnectCancelDue({ browserEnd: lostBeforeActive, proto: 4, wasConnected: false, notifyPeer: false })).toBe(true)
		expect(await sendPreconnectCancelOnce({ offer: o, privateKey: key, chats: [], nodes: NODES, callRows: null, shell: false, send: mockSend, resolvePeer: mockPeer })).toBe(true)
		const text = mockSend.mock.calls[0][1] as string
		const wire = JSON.stringify({
			timestamp: Date.now(), text, from: callerAddress.toLowerCase(), signMessage: await new Wallet(key).signMessage(text),
		})
		const callerOffer = { type: 'voice_call_offer_v1', callId: o.callId, sessionId: o.sessionId, from: callerAddress.toLowerCase(), to: PEER.toLowerCase() }
		const cancel = verifiedPreconnectCancelFromLine(wire, {
			localAddress: PEER,
			offerFor: (c, s) => (c === o.callId && s === o.sessionId ? (callerOffer as never) : null),
			isActive: () => false,
		})
		expect(cancel).not.toBeNull()
		expect(incomingCancelApplies(
			{ ringing: false, accepting: false, acceptingIds: null, connected: { callId: o.callId, sessionId: o.sessionId }, dialing: null },
			{ callId: o.callId, sessionId: o.sessionId },
		)).toBe(true)
	})

	test('negative control (J1059): a peer whose relay is not announced gets nothing, and a later attempt with the route may send', async () => {
		mockPeer.mockResolvedValueOnce({ peerPgp: PEER_PGP, peerRoute: '' })
		const o = offer()
		const args = { offer: o, privateKey: key, chats: [], nodes: NODES, callRows: null, shell: false, send: mockSend, resolvePeer: mockPeer }
		expect(preconnectCancelDue({ browserEnd: lostBeforeActive, proto: 4, wasConnected: false, notifyPeer: false })).toBe(true)
		expect(await sendPreconnectCancelOnce(args)).toBe(false)
		expect(mockSend).not.toHaveBeenCalled()
		expect(await sendPreconnectCancelOnce(args)).toBe(true)
		expect(mockSend).toHaveBeenCalledTimes(1)
	})

	test('negative control: the same connection loss after active sends nothing', () => {
		expect(preconnectCancelDue({ browserEnd: lostBeforeActive, proto: 4, wasConnected: true, notifyPeer: false })).toBe(false)
		expect(mockSend).not.toHaveBeenCalled()
	})
})

describe('sendPreconnectCancelOnce: the send', () => {
	test('a page-key caller sends one voice_end_v1 to the peer, with the dial route passed as recipientRouteArmored', async () => {
		const o = offer()
		const ok = await sendPreconnectCancelOnce({ offer: o, privateKey: key, chats: [], nodes: NODES, callRows: null, shell: false, send: mockSend, resolvePeer: mockPeer })
		expect(ok).toBe(true)
		expect(mockSend).toHaveBeenCalledTimes(1)
		const [pgp, text, privateKey, nodes, opts] = mockSend.mock.calls[0]
		expect(pgp).toBe(PEER_PGP)
		expect(privateKey).toBe(key)
		expect(nodes).toBe(NODES)
		expect(opts).toEqual({ beamioNoPush: true, pageDirect: true, recipientRouteArmored: PEER_ROUTE })
		const signal = JSON.parse(text)
		expect(signal).toMatchObject({ type: 'voice_end_v1', callId: o.callId, sessionId: o.sessionId, from: callerAddress.toLowerCase(), to: PEER.toLowerCase() })
	})

	test('a second hang-up of the same call sends nothing (once per call)', async () => {
		const o = offer()
		await sendPreconnectCancelOnce({ offer: o, privateKey: key, chats: [], nodes: NODES, callRows: null, shell: false, send: mockSend, resolvePeer: mockPeer })
		const again = await sendPreconnectCancelOnce({ offer: o, privateKey: key, chats: [], nodes: NODES, callRows: null, shell: false, send: mockSend, resolvePeer: mockPeer })
		expect(again).toBe(false)
		expect(mockSend).toHaveBeenCalledTimes(1)
	})

	test('a call this account did not place (no outgoing row) is never cancelled', async () => {
		const o = offer()
		const ok = await sendPreconnectCancelOnce({
			offer: o, privateKey: key, chats: [], nodes: NODES, shell: false, send: mockSend, resolvePeer: mockPeer,
			callRows: [{ callId: o.callId, sessionId: o.sessionId, direction: 'incoming' }],
		})
		expect(ok).toBe(false)
		expect(mockSend).not.toHaveBeenCalled()
	})

	test('a failed send releases the claim, so a later hang-up of the same call may send', async () => {
		mockSend.mockResolvedValueOnce(false)
		const o = offer()
		const first = await sendPreconnectCancelOnce({ offer: o, privateKey: key, chats: [], nodes: NODES, callRows: null, shell: false, send: mockSend, resolvePeer: mockPeer })
		expect(first).toBe(false)
		mockSend.mockResolvedValueOnce(true)
		const second = await sendPreconnectCancelOnce({ offer: o, privateKey: key, chats: [], nodes: NODES, callRows: null, shell: false, send: mockSend, resolvePeer: mockPeer })
		expect(second).toBe(true)
		expect(mockSend).toHaveBeenCalledTimes(2)
	})

	test('a thrown send error releases the claim and is rethrown', async () => {
		mockSend.mockRejectedValueOnce(new Error('relay down'))
		const o = offer()
		await expect(sendPreconnectCancelOnce({ offer: o, privateKey: key, chats: [], nodes: NODES, callRows: null, shell: false, send: mockSend, resolvePeer: mockPeer })).rejects.toThrow('relay down')
		mockSend.mockResolvedValueOnce(true)
		await expect(sendPreconnectCancelOnce({ offer: o, privateKey: key, chats: [], nodes: NODES, callRows: null, shell: false, send: mockSend, resolvePeer: mockPeer })).resolves.toBe(true)
	})

	test('no peer material (empty route or key) sends nothing and frees the claim', async () => {
		mockPeer.mockResolvedValueOnce({ peerPgp: '', peerRoute: '' })
		const o = offer()
		expect(await sendPreconnectCancelOnce({ offer: o, privateKey: key, chats: [], nodes: NODES, callRows: null, shell: false, send: mockSend, resolvePeer: mockPeer })).toBe(false)
		expect(mockSend).not.toHaveBeenCalled()
		expect(claimPreconnectCancelSend(o.callId, o.sessionId)).toBe(true)
		releasePreconnectCancelSend(o.callId, o.sessionId)
	})

	test('a shell with no page key sends, signed by the host, to the peer', async () => {
		mockShellEoa.mockReturnValue('0x' + 'f'.repeat(40))
		const o = offer()
		const ok = await sendPreconnectCancelOnce({ offer: o, privateKey: '', chats: [], nodes: NODES, callRows: null, shell: true, send: mockSend, resolvePeer: mockPeer })
		expect(ok).toBe(true)
		expect(mockPeer).toHaveBeenCalledWith([], PEER, '', { hostSigned: true })
		const signal = JSON.parse(mockSend.mock.calls[0][1])
		expect(signal.from).toBe('0x' + 'f'.repeat(40))
	})

	test('a browser with no page key sends nothing', async () => {
		const o = offer()
		expect(await sendPreconnectCancelOnce({ offer: o, privateKey: '', chats: [], nodes: NODES, callRows: null, shell: false, send: mockSend, resolvePeer: mockPeer })).toBe(false)
		expect(mockSend).not.toHaveBeenCalled()
	})

	test('a shell whose host address is not yet known sends nothing', async () => {
		const o = offer()
		expect(await sendPreconnectCancelOnce({ offer: o, privateKey: '', chats: [], nodes: NODES, callRows: null, shell: true, send: mockSend, resolvePeer: mockPeer })).toBe(false)
		expect(mockSend).not.toHaveBeenCalled()
	})

	test('a call with no ring deadline (expiry) or missing ids sends nothing', async () => {
		expect(await sendPreconnectCancelOnce({ offer: offer({ expiresAt: 0 }), privateKey: key, chats: [], nodes: NODES, callRows: null, shell: false, send: mockSend, resolvePeer: mockPeer })).toBe(false)
		expect(await sendPreconnectCancelOnce({ offer: { to: PEER, expiresAt: Date.now() + 1 }, privateKey: key, chats: [], nodes: NODES, callRows: null, shell: false, send: mockSend, resolvePeer: mockPeer })).toBe(false)
		expect(mockSend).not.toHaveBeenCalled()
	})
})

describe('shell end decision (J1017 / J1025 一): accepted but not active sends once; active or a peer end sends nothing', () => {
	const SHELL_EOA = '0x' + '5'.repeat(40)

	test('accepted, not yet active: a local hang-up sends the cancel once (the entry.end() and onTerminal paths share the claim)', async () => {
		mockShellEoa.mockReturnValue(SHELL_EOA)
		const o = offer()
		// Before active the shell's active key does not name this call, so wasConnected is false and the hang-up is due.
		expect(preconnectCancelDue({ proto: 4, wasConnected: false, notifyPeer: true, requestedStatus: 'ended' })).toBe(true)
		const send = () => sendPreconnectCancelOnce({
			offer: o, privateKey: '', chats: [], nodes: NODES, callRows: null, shell: true, send: mockSend, resolvePeer: mockPeer,
		})
		expect(await send()).toBe(true)
		expect(await send()).toBe(false)
		expect(mockSend).toHaveBeenCalledTimes(1)
	})

	test('active: the same hang-up sends nothing (the active key names this call, so wasConnected is true)', () => {
		expect(preconnectCancelDue({ proto: 4, wasConnected: true, notifyPeer: true, requestedStatus: 'ended' })).toBe(false)
		expect(mockSend).not.toHaveBeenCalled()
	})

	test('a peer end (no notify) sends nothing', () => {
		expect(preconnectCancelDue({ proto: 4, wasConnected: false, notifyPeer: false, requestedStatus: 'ended' })).toBe(false)
		expect(mockSend).not.toHaveBeenCalled()
	})

	test('the chat shell active key names this call only when both handles match', () => {
		const key = `${SHELL_EOA}:${CALL}:${SESSION}:${'f'.repeat(32)}`
		expect(nativeV4ActiveKeyIsCall(key, CALL, SESSION)).toBe(true)
		expect(nativeV4ActiveKeyIsCall(key, CALL, 'e'.repeat(32))).toBe(false)
		expect(nativeV4ActiveKeyIsCall(key, 'e'.repeat(32), SESSION)).toBe(false)
		expect(nativeV4ActiveKeyIsCall('', CALL, SESSION)).toBe(false)
		expect(nativeV4ActiveKeyIsCall(key, undefined, SESSION)).toBe(false)
	})
})

describe('preconnectCancelTerminalDecision (J1127): the page end on the shell terminal, before and after active', () => {
	test('a local hang-up before active sends (the active key does not name this call)', () => {
		expect(preconnectCancelTerminalDecision({ cause: 'local_hangup', sameCall: true, activeKeyIsCall: false }).send).toBe(true)
	})

	test('a local hang-up after active sends nothing (the active key names this call)', () => {
		expect(preconnectCancelTerminalDecision({ cause: 'local_hangup', sameCall: true, activeKeyIsCall: true }).send).toBe(false)
	})

	test('a setup failure (voice_accept_or_relay_failed, B6 §7) sends and the active key does not limit it', () => {
		expect(preconnectCancelTerminalDecision({ cause: 'voice_accept_or_relay_failed', sameCall: true, activeKeyIsCall: true }).send).toBe(true)
		expect(preconnectCancelTerminalDecision({ cause: 'voice_accept_or_relay_failed', sameCall: true, activeKeyIsCall: false }).send).toBe(true)
	})

	test('an authenticated peer end, or any other cause, sends nothing', () => {
		expect(preconnectCancelTerminalDecision({ cause: 'authenticated_peer_end', sameCall: true, activeKeyIsCall: false }).send).toBe(false)
		expect(preconnectCancelTerminalDecision({ cause: 'transport_stopped', sameCall: true, activeKeyIsCall: false }).send).toBe(false)
	})

	test('a terminal that is not this V4 call sends nothing', () => {
		expect(preconnectCancelTerminalDecision({ cause: 'local_hangup', sameCall: false, activeKeyIsCall: false }).send).toBe(false)
	})
})

describe('preconnectCancelTerminalDecision with the page answered state (J1127 2b, pc1)', () => {
	// The page passes callRows null when callerKnown is true (chat.tsx sendPreconnectCancelRef), otherwise the call rows.
	const rowsFor = (callerKnown: boolean, direction: 'incoming' | 'outgoing', o: { callId: string; sessionId: string }) =>
		callerKnown ? null : [{ callId: o.callId, sessionId: o.sessionId, direction }]

	test('2b: an accepted callee (answered at accept, before active) is known, so its incoming row does not filter the cancel', async () => {
		const d = preconnectCancelTerminalDecision({ cause: 'local_hangup', sameCall: true, activeKeyIsCall: false, answered: true })
		expect(d).toEqual({ send: true, callerKnown: true })
		const o = offer()
		const ok = await sendPreconnectCancelOnce({ offer: o, privateKey: key, chats: [], nodes: NODES, callRows: rowsFor(d.callerKnown, 'incoming', o), shell: false, send: mockSend, resolvePeer: mockPeer })
		expect(ok).toBe(true)
		expect(mockSend).toHaveBeenCalledTimes(1)
	})

	test('2b: an unanswered callee is filtered by its incoming row (no outgoing row), so nothing is sent', async () => {
		const d = preconnectCancelTerminalDecision({ cause: 'local_hangup', sameCall: true, activeKeyIsCall: false, answered: false })
		expect(d.callerKnown).toBe(false)
		const o = offer()
		const ok = await sendPreconnectCancelOnce({ offer: o, privateKey: key, chats: [], nodes: NODES, callRows: rowsFor(d.callerKnown, 'incoming', o), shell: false, send: mockSend, resolvePeer: mockPeer })
		expect(ok).toBe(false)
		expect(mockSend).not.toHaveBeenCalled()
	})

	test('2b: the caller\'s own unanswered outgoing call sends (the outgoing row is present)', async () => {
		const d = preconnectCancelTerminalDecision({ cause: 'local_hangup', sameCall: true, activeKeyIsCall: false, answered: false })
		const o = offer()
		const ok = await sendPreconnectCancelOnce({ offer: o, privateKey: key, chats: [], nodes: NODES, callRows: rowsFor(d.callerKnown, 'outgoing', o), shell: false, send: mockSend, resolvePeer: mockPeer })
		expect(ok).toBe(true)
		expect(mockSend).toHaveBeenCalledTimes(1)
	})

	test('a setup failure of an accepted callee also carries callerKnown true', () => {
		expect(preconnectCancelTerminalDecision({ cause: 'voice_accept_or_relay_failed', sameCall: true, activeKeyIsCall: false, answered: true })).toEqual({ send: true, callerKnown: true })
	})

	test('pc1: a connection loss before active sends once (the claim makes a second terminal a no-op)', async () => {
		const d = preconnectCancelTerminalDecision({ cause: 'connection_lost', sameCall: true, activeKeyIsCall: false, answered: true })
		expect(d.send).toBe(true)
		const o = offer()
		const send = () => sendPreconnectCancelOnce({ offer: o, privateKey: key, chats: [], nodes: NODES, callRows: rowsFor(d.callerKnown, 'incoming', o), shell: false, send: mockSend, resolvePeer: mockPeer })
		expect(await send()).toBe(true)
		expect(await send()).toBe(false)
		expect(mockSend).toHaveBeenCalledTimes(1)
	})

	test('pc1: a connection loss after active sends nothing', () => {
		expect(preconnectCancelTerminalDecision({ cause: 'connection_lost', sameCall: true, activeKeyIsCall: true, answered: true }).send).toBe(false)
	})

	test('an authenticated peer end sends nothing, even when the call was accepted', () => {
		expect(preconnectCancelTerminalDecision({ cause: 'authenticated_peer_end', sameCall: true, activeKeyIsCall: false, answered: true }).send).toBe(false)
	})
})

describe('incomingCancelApplies: the callee filters a cancel while accepting', () => {
	const X = { callId: 'x'.repeat(32), sessionId: 'x'.repeat(32) }
	const Y = { callId: 'y'.repeat(32), sessionId: 'y'.repeat(32) }

	test('while accepting Y, a cancel of another call X does not apply', () => {
		expect(incomingCancelApplies({ ringing: false, accepting: true, acceptingIds: Y }, X)).toBe(false)
	})

	test('while accepting Y, a cancel of Y applies', () => {
		expect(incomingCancelApplies({ ringing: false, accepting: true, acceptingIds: Y }, Y)).toBe(true)
	})

	test('accepting with no recorded ids applies nothing', () => {
		expect(incomingCancelApplies({ ringing: false, accepting: true, acceptingIds: null }, X)).toBe(false)
	})

	test('a call that is ringing keeps the existing behaviour: the cancel applies', () => {
		expect(incomingCancelApplies({ ringing: true, accepting: false, acceptingIds: null }, X)).toBe(true)
	})

	test('neither ringing nor accepting: nothing applies', () => {
		expect(incomingCancelApplies({ ringing: false, accepting: false, acceptingIds: Y }, Y)).toBe(false)
	})
})

describe('sendBrowserPreAnswerCancel: the browser caller cancels before its early return', () => {
	beforeEach(() => {
		mockSend.mockResolvedValue(true)
		mockPeer.mockResolvedValue({ peerPgp: PEER_PGP, peerRoute: PEER_ROUTE })
	})
	const base = () => ({
		offer: offer(), toAddress: PEER, proto: 4, wasConnected: false, notifyPeer: true, requestedStatus: 'ended',
		privateKey: key, chats: [], nodes: NODES, callRows: null, shell: false, send: mockSend, resolvePeer: mockPeer,
	})

	test('a hang-up before the answer that notifies the peer sends one cancel', async () => {
		const ok = await sendBrowserPreAnswerCancel(base())
		expect(ok).toBe(true)
		expect(mockSend).toHaveBeenCalledTimes(1)
	})

	test('a ring timeout before the answer sends one cancel, even without notify', async () => {
		const ok = await sendBrowserPreAnswerCancel({ ...base(), notifyPeer: false, requestedStatus: 'timed_out' })
		expect(ok).toBe(true)
		expect(mockSend).toHaveBeenCalledTimes(1)
	})

	test('a hang-up before the answer with no notify and no timeout sends nothing', async () => {
		const ok = await sendBrowserPreAnswerCancel({ ...base(), notifyPeer: false, requestedStatus: 'ended' })
		expect(ok).toBe(false)
		expect(mockSend).not.toHaveBeenCalled()
	})

	test('negative control: an answered call hung up from the browser sends no pre-connect cancel', async () => {
		const ok = await sendBrowserPreAnswerCancel({ ...base(), wasConnected: true })
		expect(ok).toBe(false)
		expect(mockSend).not.toHaveBeenCalled()
	})

	test('a call that is not V4 (proto 3) sends nothing', async () => {
		const ok = await sendBrowserPreAnswerCancel({ ...base(), proto: 3 })
		expect(ok).toBe(false)
		expect(mockSend).not.toHaveBeenCalled()
	})

	test('no offer in hand sends nothing', async () => {
		const ok = await sendBrowserPreAnswerCancel({ ...base(), offer: null })
		expect(ok).toBe(false)
		expect(mockSend).not.toHaveBeenCalled()
	})

	test('the same call hung up twice sends once (once per call)', async () => {
		const args = base()
		await sendBrowserPreAnswerCancel(args)
		const again = await sendBrowserPreAnswerCancel(args)
		expect(again).toBe(false)
		expect(mockSend).toHaveBeenCalledTimes(1)
	})

	test('a thrown send resolves to false (not thrown) and frees the claim for a later attempt', async () => {
		mockSend.mockRejectedValueOnce(new Error('relay down'))
		const args = base()
		await expect(sendBrowserPreAnswerCancel(args)).resolves.toBe(false)
		await expect(sendBrowserPreAnswerCancel(args)).resolves.toBe(true)
		expect(mockSend).toHaveBeenCalledTimes(2)
	})
})
