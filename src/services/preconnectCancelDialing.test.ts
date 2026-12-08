/**
 * @jest-environment node
 *
 * J1017 Q2c (jf1): the caller's own browser dial, before its accept is processed, takes the callee's verified
 * pre-connect cancel of that same call. The callee sends that cancel only after it accepted, so the caller that is
 * still ringing must end on it instead of waiting for the 60 s setup deadline (Chat call protocol §2.8 J1017:
 * "收方（主叫、被叫皆然）在建通中收到即结束本通并清本端钥"). Decision level; the page wiring is pinned by
 * voicePreconnectCancelDialing.static.test.ts.
 */
jest.mock('@/services/beamioTagWorkerBridge', () => ({}), { virtual: true })
jest.mock('@/utils/cashTreesNativePwaLog', () => ({ publishNativePwaLog: () => {} }))
jest.mock('@/utils/cashTreesNativeNfc', () => ({ dispatchNativeSystemCallAction: jest.fn() }))
jest.mock('./nativeIdentityPublic', () => ({ shellPublicEoaOrEmpty: jest.fn(() => '') }))

import { Wallet } from 'ethers'
import { incomingCancelApplies, sendBrowserPreAnswerCancel } from './preconnectCancelSend'

type CancelState = Parameters<typeof incomingCancelApplies>[0]

const Y = { callId: 'y'.repeat(32), sessionId: 'y'.repeat(32) }
const X = { callId: 'x'.repeat(32), sessionId: 'x'.repeat(32) }
// The caller is still ringing: its own dial is set on the page, its accept is not processed, so it is not answered.
const dialingCaller = (ids: { callId: string; sessionId: string } | null): CancelState =>
	({ ringing: false, accepting: false, acceptingIds: null, connected: null, dialing: ids }) as CancelState

describe('J1017 Q2c: a caller still ringing ends on the callee cancel of that same call', () => {
	test('a dialing caller takes the cancel of its own call', () => {
		expect(incomingCancelApplies(dialingCaller(Y), Y)).toBe(true)
	})

	test('a dialing caller ignores the cancel of another call', () => {
		expect(incomingCancelApplies(dialingCaller(Y), X)).toBe(false)
	})

	test('negative control: with no dialing call and nothing else, the cancel does not apply (unchanged)', () => {
		expect(incomingCancelApplies(dialingCaller(null), Y)).toBe(false)
	})
})

// J1155 ⑤ (receiver, caller side): the caller whose accept was applied, not yet active, is "connected" on the page (chat.tsx connectedIds).
// The callee's 建通中 cancel of that same call ends it; the callee side is pinned in preconnectCancelSend.test.ts (accepting Y).
describe('J1155 ⑤: the answered caller, not yet active, takes the 建通中 cancel of its own call', () => {
	const answeredCaller = (ids: { callId: string; sessionId: string } | null): CancelState =>
		({ ringing: false, accepting: false, acceptingIds: null, connected: ids, dialing: null }) as CancelState

	test('the answered caller takes the cancel of its own call', () => {
		expect(incomingCancelApplies(answeredCaller(Y), Y)).toBe(true)
	})

	test('the answered caller ignores the cancel of another call', () => {
		expect(incomingCancelApplies(answeredCaller(Y), X)).toBe(false)
	})

	test('negative control: nothing answered or connected, the cancel does not apply', () => {
		expect(incomingCancelApplies(answeredCaller(null), Y)).toBe(false)
	})
})

describe('J1017 d: a caller that has received the accept, not yet active, hangs up: one cancel, no row filter', () => {
	const PEER = '0x' + '2'.repeat(40)
	const mockSend = jest.fn<Promise<boolean>, unknown[]>()
	const mockPeer = jest.fn<Promise<{ peerPgp: string; peerRoute: string }>, unknown[]>()

	beforeEach(() => {
		jest.clearAllMocks()
		mockSend.mockResolvedValue(true)
		mockPeer.mockResolvedValue({ peerPgp: 'PEER-PGP', peerRoute: 'PEER-ROUTE' })
	})

	test('the answered caller sends one cancel with the page filter lifted (callRows null)', async () => {
		const args = {
			offer: { callId: 'd'.repeat(32), sessionId: 'e'.repeat(32), to: PEER, expiresAt: Date.now() + 900_000, proto: 4 },
			toAddress: PEER, proto: 4, wasConnected: false, notifyPeer: true, requestedStatus: 'ended',
			privateKey: Wallet.createRandom().privateKey, chats: [], nodes: [{ domain: 'node.example' }],
			callRows: null, shell: false, send: mockSend, resolvePeer: mockPeer,
		}
		expect(await sendBrowserPreAnswerCancel(args)).toBe(true)
		expect(mockSend).toHaveBeenCalledTimes(1)
		expect(mockSend.mock.calls[0][4]).toMatchObject({ beamioNoPush: true })
		expect(await sendBrowserPreAnswerCancel(args)).toBe(false)
		expect(mockSend).toHaveBeenCalledTimes(1)
	})
})
