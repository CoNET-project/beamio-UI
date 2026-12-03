import { readFileSync } from 'fs'
import { join } from 'path'
import { finishVoiceCallLocally } from './voiceCallTeardown'

describe('local voice hangup', () => {
	test('the chat hangup wires every local capture and the shell before the worker delivery', () => {
		const chat = readFileSync(join(__dirname, '../pages/chat/chat.tsx'), 'utf8')
		const hangup = chat.slice(chat.indexOf('const endVoiceCall ='), chat.indexOf('const endOrDismissVoiceCall ='))
		const local = hangup.slice(hangup.indexOf('finishVoiceCallLocally('), hangup.indexOf('}, async () => {'))
		const devices = chat.slice(chat.indexOf('const stopVoiceDevices ='), chat.indexOf('stopBrowserMediaRef.current = stopVoiceDevices'))
		for (const stop of [
			'voiceCaptureStopRef.current?.()', 'voiceCallStreamRef.current?.getTracks()',
			'stopSoftLocalVideo()', 'clearSoftRemoteVideo()', 'stopAndroidIncomingMicPrewarm()',
		]) expect(devices).toContain(stop)
		expect(chat).toContain('stopBrowserMediaRef.current = stopVoiceDevices')
		expect(local).toContain('if (!browserEnd) stopVoiceDevices()')
		expect(local).toContain('sendNativeV4HangupIntent(')
		expect(hangup.indexOf("setVoiceCallState('idle')")).toBeLessThan(hangup.indexOf('finishVoiceCallLocally('))
		expect(local).not.toContain('controller.end(')
		expect(hangup.indexOf('await controller.end(notifyPeer)')).toBeGreaterThan(hangup.indexOf('}, async () => {'))
	})

	test.each(['pending', 'timeout'])('stops devices and UI in the same turn when relay delivery is %s', async (failure) => {
		jest.useFakeTimers()
		try {
			const stopAudio = jest.fn()
			const stopCamera = jest.fn()
			const disconnectVideo = jest.fn()
			const closeCall = jest.fn()
			const notifyHost = jest.fn()
			const deliverEnd = jest.fn(() => {
				expect(stopAudio).toHaveBeenCalledTimes(1)
				expect(stopCamera).toHaveBeenCalledTimes(1)
				expect(disconnectVideo).toHaveBeenCalledTimes(1)
				expect(closeCall).toHaveBeenCalledTimes(1)
				expect(notifyHost).toHaveBeenCalledTimes(1)
				return new Promise<void>((_, reject) => {
					if (failure === 'timeout') setTimeout(() => reject(new Error('relay timeout')), 12_000)
				})
			})
			finishVoiceCallLocally(() => {
				stopAudio()
				stopCamera()
				disconnectVideo()
				closeCall()
				notifyHost()
			}, deliverEnd)
			expect(stopAudio).toHaveBeenCalledTimes(1)
			expect(stopCamera).toHaveBeenCalledTimes(1)
			expect(notifyHost).toHaveBeenCalledTimes(1)
			expect(deliverEnd).not.toHaveBeenCalled()
			await Promise.resolve()
			expect(deliverEnd).toHaveBeenCalledTimes(1)
			jest.advanceTimersByTime(12_000)
			await Promise.resolve()
		} finally {
			jest.useRealTimers()
		}
	})
})
