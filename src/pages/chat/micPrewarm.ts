/**
 * The audio warm-up of an outgoing call (chat.tsx prewarmAudio): it arms the voice playback and asks for the microphone once, so the answer is not
 * held back by the first permission request. Inside the iOS native shell the shell owns the audio session and the mic; the page must not touch them,
 * or WKWebView's GPU process keeps the microphone and the Bluetooth hands-free link busy for the whole call. The Android shell is not affected.
 */

export interface MicPreopenSlot {
	get: () => MediaStream | null
	set: (stream: MediaStream | null) => void
}

export interface MicPrewarmInput {
	/** the page runs inside a native shell (iOS or Android): the page does not warm up at all */
	nativeShell: boolean
	/** the native NFC host of the shell, as before ('android' keeps the page's own mic request off) */
	nativeNfcHost: string | null
	hasMediaDevices: boolean
	/** the call is still live and was not cancelled while it was starting */
	live: () => boolean
	cancelled: () => boolean
	armVoicePlayback: () => void
	requestMic: () => Promise<MediaStream>
	stopStream: (stream: MediaStream | null) => void
	preopen: MicPreopenSlot
}

/** A warm-up function that runs its work once: every entry point of a call may call it, and only the first one that is allowed acts. */
export function createMicPrewarm(input: MicPrewarmInput): () => void {
	let done = false
	return () => {
		// iOS native shell: nothing here, from any entry point (the shell arms its own playback and holds its own mic)
		if (input.nativeShell) return
		if (done || !input.live() || input.cancelled()) return
		done = true
		input.armVoicePlayback()
		if (input.nativeNfcHost !== 'android' && input.hasMediaDevices) {
			void input.requestMic().then((stream) => {
				if (!input.live() || input.cancelled()) {
					input.stopStream(stream)
					return
				}
				const previous = input.preopen.get()
				input.preopen.set(stream)
				input.stopStream(previous)
			}).catch(() => { /* answer-time open is the fallback */ })
		}
	}
}

/** Leaving the page (or ending the call) stops a pre-opened microphone and empties the slot. */
export function releaseMicPreopen(slot: MicPreopenSlot, stopStream: (stream: MediaStream | null) => void): void {
	stopStream(slot.get())
	slot.set(null)
}
