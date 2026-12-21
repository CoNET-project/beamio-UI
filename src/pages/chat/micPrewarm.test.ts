/**
 * @jest-environment node
 */
// The outgoing call's audio warm-up (micPrewarm.ts) and the release of a pre-opened microphone.
import * as fs from 'fs'
import * as path from 'path'
import { createMicPrewarm, releaseMicPreopen, type MicPreopenSlot, type MicPrewarmInput } from './micPrewarm'

const stopStream = (stream: MediaStream | null) => { stream?.getTracks().forEach(track => track.stop()) }

function fakeStream() {
	const track = { stop: jest.fn() }
	return { stream: { getTracks: () => [track] } as unknown as MediaStream, track }
}

function harness(over: Partial<MicPrewarmInput> = {}) {
	let current: MediaStream | null = null
	const preopen: MicPreopenSlot = { get: () => current, set: stream => { current = stream } }
	const mic = fakeStream()
	const input: MicPrewarmInput = {
		nativeShell: false,
		nativeNfcHost: null,
		hasMediaDevices: true,
		live: () => true,
		cancelled: () => false,
		armVoicePlayback: jest.fn(),
		requestMic: jest.fn(async () => mic.stream),
		stopStream: jest.fn(stopStream),
		preopen,
		...over,
	}
	return { input, prewarm: createMicPrewarm(input), get slot() { return current }, setSlot: (s: MediaStream | null) => { current = s }, mic }
}

describe('warm-up inside the native shell', () => {
	it('iOS native shell: every entry point makes no mic request and arms no playback', async () => {
		const h = harness({ nativeShell: true })
		// the three entry points of a call: the delayed one after the offer, the immediate one, and the one after the offer is ready
		h.prewarm()
		h.prewarm()
		h.prewarm()
		await Promise.resolve()
		expect(h.input.requestMic).toHaveBeenCalledTimes(0)
		expect(h.input.armVoicePlayback).toHaveBeenCalledTimes(0)
		expect(h.slot).toBeNull()
	})

	it('page exit after a native call: the pre-opened track is stopped and the slot is empty', () => {
		const h = harness({ nativeShell: true })
		const pre = fakeStream()
		h.setSlot(pre.stream)
		releaseMicPreopen({ get: () => h.slot, set: stream => h.setSlot(stream) }, stopStream)
		expect(pre.track.stop).toHaveBeenCalledTimes(1)
		expect(h.slot).toBeNull()
	})
})

describe('warm-up in the browser is unchanged', () => {
	it('arms the playback once, asks for the mic once, and keeps the newest stream while stopping the one before', async () => {
		const h = harness()
		const older = fakeStream()
		h.setSlot(older.stream)
		h.prewarm()
		h.prewarm()
		await Promise.resolve()
		await Promise.resolve()
		expect(h.input.armVoicePlayback).toHaveBeenCalledTimes(1)
		expect(h.input.requestMic).toHaveBeenCalledTimes(1)
		expect(h.slot).toBe(h.mic.stream)
		expect(older.track.stop).toHaveBeenCalledTimes(1)
	})

	it('Android native NFC host: the playback is armed, the page does not request the mic', async () => {
		const h = harness({ nativeNfcHost: 'android' })
		h.prewarm()
		await Promise.resolve()
		expect(h.input.armVoicePlayback).toHaveBeenCalledTimes(1)
		expect(h.input.requestMic).toHaveBeenCalledTimes(0)
	})

	it('a call that is no longer live does nothing', async () => {
		const h = harness({ live: () => false })
		h.prewarm()
		await Promise.resolve()
		expect(h.input.armVoicePlayback).toHaveBeenCalledTimes(0)
		expect(h.input.requestMic).toHaveBeenCalledTimes(0)
	})
})

describe('chat.tsx is wired to the helper', () => {
	it('prewarmAudio is made by createMicPrewarm with the native shell flag, and the page exit releases the pre-open', () => {
		const src = fs.readFileSync(path.join(__dirname, 'chat.tsx'), 'utf8')
		expect(src).toContain('const prewarmAudio = createMicPrewarm({')
		expect(src).toContain("nativeShell: getCashTreesNativeNfcHost() === 'ios',")
		expect(src).toContain('useEffect(() => () => releaseMicPreopen(')
		expect(src).not.toContain("if (getCashTreesNativeNfcHost() !== 'android' && navigator.mediaDevices?.getUserMedia) {")
	})
})
