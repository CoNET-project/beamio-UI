export const accessLossContext = {
	shell: false,
	nativeWebView: false,
	shellReads: 0,
	nativeReads: 0,
}

export const makeAccessLossHarness = (active = true) => {
	const counters = { chatEndPosts: 0, sdkNotifyCommands: 0, workerFrames: 0 }
	let captureClosed = false
	let processorDisconnected = false
	let heartbeatCancelled = false
	let rafCancelled = false
	let trackRefs: Array<{ readyState: string; stop: () => void }> = []
	let captureContext: { state: string; close: () => Promise<void> } | null = null
	let playbackContext: { state: string; close: () => Promise<void> } | null = null
	let analyserAttached = true
	let startToken = 7
	let live = true
	let capturedAudioFrames = 0
	let closed = false
	let controllerEnds = 0
	let controllerNotifyFlags: boolean[] = []
	const { beginBrowserVoiceCall, bindBrowserVoiceCall, attachBrowserVoiceController, acceptBrowserVoiceActive } =
		require('./browserVoiceCallLifecycle') as typeof import('./browserVoiceCallLifecycle')
	const makeContext = () => ({ state: 'running', close: async function(this: { state: string }) { this.state = 'closed' } })
	const tracks = [
		{ readyState: 'live', stop() { this.readyState = 'ended' } },
		{ readyState: 'live', stop() { this.readyState = 'ended' } },
	]
	trackRefs = tracks
	captureContext = makeContext()
	playbackContext = makeContext()
	const lease = beginBrowserVoiceCall('0x1111111111111111111111111111111111111111', {
		stop(reason) {
			captureClosed = true
			processorDisconnected = true
			heartbeatCancelled = true
			rafCancelled = true
			startToken += 1
			live = false
			for (const track of trackRefs) {
				try { track.stop() } catch { /* continue releasing every track */ }
			}
			trackRefs = []
			if (captureContext) void captureContext.close()
			if (reason && playbackContext) void playbackContext.close()
			analyserAttached = false
		},
		close() { closed = true },
	})!
	const identity = {
		eoa: lease.eoa,
		callId: 'call-a',
		sessionId: 'session-a',
		generation: 'a'.repeat(32),
	}
	bindBrowserVoiceCall(lease, identity)
	if (active) acceptBrowserVoiceActive(identity)
	attachBrowserVoiceController(lease, { end(notifyPeer) {
		controllerEnds += 1
		controllerNotifyFlags.push(notifyPeer)
		if (notifyPeer) counters.sdkNotifyCommands += 1
		return Promise.resolve()
	} })
	const captureStopped = () => captureClosed && processorDisconnected && heartbeatCancelled
	const pushCaptureInput = () => { if (!captureClosed && processorDisconnected === false) capturedAudioFrames += 1 }
	const devicesReleased = () => tracks.every(track => track.readyState === 'ended') && trackRefs.length === 0 &&
		rafCancelled && captureContext?.state === 'closed' && playbackContext?.state === 'closed' && !analyserAttached
	const sendAllowed = () => live && startToken === 7 && require('./browserVoiceCallLifecycle').isBrowserVoiceCallLeaseActive(lease)
	const driveLateEncryption = async () => {
		await Promise.resolve()
		if (!sendAllowed()) return false
		counters.workerFrames += 1
		return true
	}
	return {
		lease, identity, counters, tracks, captureStopped, devicesReleased, pushCaptureInput,
		get capturedAudioFrames() { return capturedAudioFrames },
		sendGateClosed: () => startToken !== 7 && !live &&
			!require('./browserVoiceCallLifecycle').isBrowserVoiceCallLeaseActive(lease),
		driveLateEncryption, get closed() { return closed }, get controllerEnds() { return controllerEnds },
		get controllerNotifyFlags() { return controllerNotifyFlags },
		resetWithLocalFinish() {
			const lifecycle = require('./browserVoiceCallLifecycle') as typeof import('./browserVoiceCallLifecycle')
			lifecycle.finishBrowserVoiceCall(lease, { cause: 'local_hangup', notifyPeer: false })
		},
	}
}
