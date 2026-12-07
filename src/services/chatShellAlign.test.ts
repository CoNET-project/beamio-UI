/**
 * @jest-environment node
 *
 * S1 (D199 / D200 续): the mailbox alignment of a shell account with no page key. A shell's own address is the host's public
 * EOA; with none yet, the alignment returns false without reading a wallet from an empty key (which used to throw).
 */
let mockShell = true
jest.mock('@/services/shellChatCapability', () => ({
	...jest.requireActual('@/services/shellChatCapability'),
	isShellContext: () => mockShell,
}))
jest.mock('./nativeIdentityPublic', () => ({
	...jest.requireActual('./nativeIdentityPublic'),
	shellPublicEoaOrEmpty: () => '',
	readNativeIdentityPublic: async () => null,
	shellAccountKeyOrEmpty: () => '',
}))

jest.mock('./chatWorkerBridge', () => ({}))
jest.mock('./argon2WorkerBridge', () => ({}))
jest.mock('./chatMediaWorkerBridge', () => ({}))
jest.mock('@/workers/beamioTag/client', () => ({}))
jest.mock('@/workers/appDaemon/client', () => ({}))
jest.mock('./passcode/mnemonicCipherV3', () => ({}))
jest.mock('./passcode/walletWrap', () => ({}))

import { alignLiveGossipRouteToChain } from './chat'

beforeEach(() => {
	mockShell = true
})

describe('alignLiveGossipRouteToChain with no page key (S1)', () => {
	test('a shell with no host address yet returns false and does not throw', async () => {
		await expect(alignLiveGossipRouteToChain('', [])).resolves.toBe(false)
	})

	test('a shell with no page key, while the host address is unknown, does not read a wallet from the empty key', async () => {
		mockShell = true
		await expect(alignLiveGossipRouteToChain('', [{ domain: 'node.example' } as never])).resolves.toBe(false)
	})
})
