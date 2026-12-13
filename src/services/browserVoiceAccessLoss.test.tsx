jest.mock('@/services/shellContext', () => {
	const actual = jest.requireActual('@/services/shellContext')
	const support = jest.requireActual('./browserVoiceAccessLossHarness.testSupport')
	return { ...actual, isShellContext: () => {
		support.accessLossContext.shellReads += 1
		return support.accessLossContext.shell || actual.isShellContext()
	} }
})
jest.mock('@/utils/cashTreesNativeNfc', () => {
	const actual = jest.requireActual('@/utils/cashTreesNativeNfc')
	const support = jest.requireActual('./browserVoiceAccessLossHarness.testSupport')
	return { ...actual, isCashTreesNativeWebView: () => {
		support.accessLossContext.nativeReads += 1
		return support.accessLossContext.nativeWebView || actual.isCashTreesNativeWebView()
	} }
})

import { endBrowserVoiceForAccessLoss, finishBrowserVoiceCall, isBrowserVoiceCallLeaseActive, isBrowserVoiceLogoutLockEvent, markBrowserVoiceLogoutLockEvent } from './browserVoiceCallLifecycle'
import { accessLossContext, makeAccessLossHarness } from './browserVoiceAccessLossHarness.testSupport'

describe('browser voice access loss', () => {
	let harness: ReturnType<typeof makeAccessLossHarness> | null = null
	beforeEach(() => {
		accessLossContext.shellReads = 0
		accessLossContext.nativeReads = 0
	})
	afterEach(() => {
		accessLossContext.shell = false
		accessLossContext.nativeWebView = false
		if (harness && isBrowserVoiceCallLeaseActive(harness.lease)) harness.resetWithLocalFinish()
		harness = null
	})

	it('ends an active call synchronously without any notification or media send', async () => {
		harness = makeAccessLossHarness(true)
		expect(harness.tracks).toHaveLength(2)
		expect(harness.tracks.every(track => track.readyState === 'live')).toBe(true)
		expect(harness.closed).toBe(false)
		expect(harness.captureStopped()).toBe(false)
		expect(harness.devicesReleased()).toBe(false)
		expect(harness.sendGateClosed()).toBe(false)
		harness.pushCaptureInput()
		expect(harness.capturedAudioFrames).toBe(1)
		expect(await harness.driveLateEncryption()).toBe(true)
		const sendsBeforeAccessLoss = { ...harness.counters }
		endBrowserVoiceForAccessLoss('lock')
		expect(harness.closed).toBe(true)
		expect(harness.captureStopped()).toBe(true)
		expect(harness.devicesReleased()).toBe(true)
		expect(harness.sendGateClosed()).toBe(true)
		expect(harness.controllerEnds).toBe(1)
		expect(harness.controllerNotifyFlags).toEqual([false])
		harness.pushCaptureInput()
		expect(harness.capturedAudioFrames).toBe(1)
		expect(harness.counters.chatEndPosts - sendsBeforeAccessLoss.chatEndPosts).toBe(0)
		expect(harness.counters.sdkNotifyCommands - sendsBeforeAccessLoss.sdkNotifyCommands).toBe(0)
		expect(harness.counters.workerFrames - sendsBeforeAccessLoss.workerFrames).toBe(0)
		expect(await harness.driveLateEncryption()).toBe(false)
		expect(harness.counters.workerFrames).toBe(sendsBeforeAccessLoss.workerFrames)
	})

	it('ends a pre-active call and ignores repeated lock/logout triggers', () => {
		harness = makeAccessLossHarness(false)
		endBrowserVoiceForAccessLoss('logout')
		endBrowserVoiceForAccessLoss('lock')
		expect(harness.closed).toBe(true)
		expect(harness.captureStopped()).toBe(true)
		expect(harness.devicesReleased()).toBe(true)
		expect(harness.sendGateClosed()).toBe(true)
		expect(harness.controllerEnds).toBe(1)
		expect(harness.counters.chatEndPosts).toBe(0)
		expect(harness.counters.sdkNotifyCommands).toBe(0)
		expect(harness.counters.workerFrames).toBe(0)
	})

	it('skips native shell context and resumes ownership after the context guard clears', () => {
		harness = makeAccessLossHarness(true)
		accessLossContext.nativeWebView = true
		endBrowserVoiceForAccessLoss('lock')
		expect(harness.closed).toBe(false)
		expect(isBrowserVoiceCallLeaseActive(harness.lease)).toBe(true)
		expect(harness.counters.chatEndPosts).toBe(0)
		expect(harness.counters.sdkNotifyCommands).toBe(0)
		expect(harness.counters.workerFrames).toBe(0)
		accessLossContext.nativeWebView = false
		endBrowserVoiceForAccessLoss('lock')
		expect(harness.closed).toBe(true)
	})

	it('marks only the logout-generated vault lock event for the existing gate handler', () => {
		const event = new Event('beamio:vault-locked')
		expect(isBrowserVoiceLogoutLockEvent(event)).toBe(false)
		markBrowserVoiceLogoutLockEvent(event)
		expect(isBrowserVoiceLogoutLockEvent(event)).toBe(true)
	})

	it('treats a missing lease as a no-op', () => {
		expect(() => endBrowserVoiceForAccessLoss('logout')).not.toThrow()
		expect(accessLossContext.shellReads).toBeGreaterThan(0)
	})

	it('ignores callbacks from an expired A lease after A → B → A replacement', () => {
		const firstA = makeAccessLossHarness(true)
		expect(firstA.captureStopped()).toBe(false)
		endBrowserVoiceForAccessLoss('lock')
		const b = makeAccessLossHarness(false)
		const bLease = b.lease
		endBrowserVoiceForAccessLoss('logout')
		const secondA = makeAccessLossHarness(false)
		const beforeStaleCallbacks = { ...secondA.counters }
		expect(finishBrowserVoiceCall(firstA.lease, { cause: 'local_hangup', notifyPeer: false })).toBe(false)
		expect(finishBrowserVoiceCall(bLease, { cause: 'local_hangup', notifyPeer: false })).toBe(false)
		expect(isBrowserVoiceCallLeaseActive(secondA.lease)).toBe(true)
		expect(secondA.counters.chatEndPosts).toBe(beforeStaleCallbacks.chatEndPosts)
		expect(secondA.counters.sdkNotifyCommands).toBe(beforeStaleCallbacks.sdkNotifyCommands)
		expect(secondA.counters.workerFrames).toBe(beforeStaleCallbacks.workerFrames)
		finishBrowserVoiceCall(secondA.lease, { cause: 'local_hangup', notifyPeer: false })
	})

	it('allows a new call after access returns with a fresh lease', () => {
		const oldCall = makeAccessLossHarness(true)
		endBrowserVoiceForAccessLoss('lock')
		const newCall = makeAccessLossHarness(true)
		expect(newCall.captureStopped()).toBe(false)
		expect(newCall.devicesReleased()).toBe(false)
		expect(newCall.sendGateClosed()).toBe(false)
		newCall.pushCaptureInput()
		expect(newCall.capturedAudioFrames).toBe(1)
		expect(isBrowserVoiceCallLeaseActive(newCall.lease)).toBe(true)
		expect(isBrowserVoiceCallLeaseActive(oldCall.lease)).toBe(false)
		endBrowserVoiceForAccessLoss('lock')
		expect(newCall.captureStopped()).toBe(true)
		expect(newCall.devicesReleased()).toBe(true)
		expect(newCall.sendGateClosed()).toBe(true)
		expect(newCall.counters.chatEndPosts).toBe(0)
		expect(newCall.counters.sdkNotifyCommands).toBe(0)
		expect(newCall.counters.workerFrames).toBe(0)
	})
})
