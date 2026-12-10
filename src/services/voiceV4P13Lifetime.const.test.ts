/**
 * @jest-environment node
 *
 * D556c item 2 (B6 §6 P13): reconnect pay lifetime is 172500 s
 * (48 h node limit minus 300 s clock-skew margin), not 15 min.
 */
jest.mock('@/services/beamioTagWorkerBridge', () => ({}), { virtual: true })
jest.mock('@/utils/cashTreesNativePwaLog', () => ({ publishNativePwaLog: () => {} }))
jest.mock('@/utils/cashTreesNativeNfc', () => ({
	isCashTreesNativeWebView: () => false,
	dispatchNativeSystemCallAction: () => {},
}))
jest.mock('./callCapability', () => ({ callAllowed: () => true }))
jest.mock('./callCapabilityRuntime', () => ({ getCallCapabilityState: () => ({}) }))
jest.mock('./voiceV4Media', () => ({ V4_RELAY_INTEROP_READY: true }))
jest.mock('./infraNodeTable', () => ({ relayArmorIsInfrastructureNode: async () => true }))
jest.mock('./voiceV4Inbox', () => ({
	retainOutgoingV4: jest.fn(async () => true),
	retainIncomingV4: jest.fn(async () => true),
	forgetOutgoingV4: jest.fn(),
}))
jest.mock('./chatWorkerBridge', () => ({
	startWorkerVoiceListen: jest.fn(async () => true),
	stopWorkerVoiceListen: jest.fn(async () => {}),
	forgetWorkerVoiceCall: jest.fn(),
}))
jest.mock('./nativeVoiceV4Bridge', () => ({ nativeVoiceV4Bridge: { cancelCaller: () => {} } }))
jest.mock('./nativeVoiceV4Handoff', () => ({
	createNativeVoiceV4Offer: jest.fn(),
	nativeV4HostRuntimeReady: () => false,
}))
jest.mock('./nativeIdentityPublic', () => ({ shellPublicEoaOrEmpty: () => '' }))
jest.mock('./chat', () => ({
	sendMessage: jest.fn(async () => true),
	sendVoiceV4Offer: jest.fn(async () => ({ ok: true, pushed: true })),
	getOwnMailboxRouteArmor: () => 'OWN-ROUTE',
}))

import {
	VOICE_V4_RECONNECT_PAY_LIFETIME_SEC,
	reconnectPayNotAfterSec,
} from './voiceCallController'

describe('P13 reconnect pay lifetime (172500)', () => {
	test('VOICE_V4_RECONNECT_PAY_LIFETIME_SEC is exactly 172500', () => {
		expect(VOICE_V4_RECONNECT_PAY_LIFETIME_SEC).toBe(172500)
	})

	test('reconnectPayNotAfterSec = floor(nowMs/1000) + 172500', () => {
		const nowMs = 1_800_000_000_000 + 21 * 60_000
		expect(reconnectPayNotAfterSec(nowMs)).toBe(Math.floor(nowMs / 1000) + 172500)
	})
})
