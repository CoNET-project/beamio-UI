import { useRef } from 'react'
import { mediaManifestIdentity } from './mediaFragment'

export type MediaKind = 'voice' | 'video'

/** Message for a rejected play(). */
export function playbackErrorMessage(kind: MediaKind, error: unknown): string {
	const name = (error as { name?: string } | null)?.name || ''
	const what = kind === 'voice' ? 'Voice message' : 'Video'
	if (name === 'NotSupportedError') return `${what} format is not supported on this device.`
	if (name === 'NotAllowedError') return `Tap again to play the ${kind === 'voice' ? 'voice message' : 'video'}.`
	return `${what} could not be played.`
}

type PlayableElement = Pick<HTMLMediaElement, 'paused' | 'play' | 'pause'> &
	Partial<Pick<HTMLMediaElement, 'ended' | 'currentTime' | 'duration'>>

export type ToggleResult = { state: 'playing' } | { state: 'paused' } | { state: 'error'; message: string }

/** Same delay as the video start retry (startVideoFromTap). */
const START_RETRY_MS = 50

/** A clip this short that has ended inside the start window has played through: it is not replayed. */
const SHORT_CLIP_SEC = 0.3

/** Sampling of the end watchdog: 250 ms steps, stalled for 4 samples (about 1 s) at the end of the clip. */
export const END_WATCHDOG = {
	intervalMs: 250,
	stallSamples: 4,
	stallEpsilonSec: 0.01,
	endToleranceSec: 0.25,
} as const

export type PlaybackScheduler = (cb: () => void, ms: number) => () => void

const defaultSchedule: PlaybackScheduler = (cb, ms) => {
	const id = setTimeout(cb, ms)
	return () => clearTimeout(id)
}

type PendingStart = { cancelled: boolean; abort: () => void }

/** One start in flight per element (including its 50 ms window). A tap during a start cancels it. */
const pendingStarts = new WeakMap<object, PendingStart>()

const errorName = (error: unknown): string => (error as { name?: string } | null)?.name || ''

/** Not paused and not at its end: the element is audibly running. */
export function isActivelyPlaying(el: { paused: boolean; ended?: boolean }): boolean {
	return !el.paused && !el.ended
}

function isNearEnd(el: PlayableElement): boolean {
	if (el.ended) return true
	const duration = el.duration
	return typeof duration === 'number' && Number.isFinite(duration) && duration > 0 && (el.currentTime ?? 0) >= duration - 0.05
}

function isShortClipEnded(el: PlayableElement): boolean {
	const duration = el.duration
	return el.ended === true && typeof duration === 'number' && Number.isFinite(duration) && duration > 0 && duration <= SHORT_CLIP_SEC
}

function rewind(el: PlayableElement): void {
	try {
		el.currentTime = 0
	} catch {
		/* some WebViews throw if seek before metadata */
	}
}

/**
 * Stops a start that is in flight (the tap was a pause, the message changed or the player unmounted).
 * A cancelled start does not retry and does not leave the element playing.
 */
export function cancelMediaStart(el: PlayableElement | null): void {
	if (!el) return
	const pending = pendingStarts.get(el)
	if (!pending) return
	pendingStarts.delete(el)
	pending.cancelled = true
	pending.abort()
	el.pause()
}

export type ToggleOptions = {
	schedule?: PlaybackScheduler
	/** Called as soon as play() settles, so the icon follows the element without waiting for the window. */
	onChange?: () => void
}

/**
 * Play when paused, pause when playing. play() is called in the same tick as
 * the tap, so the user gesture still counts.
 * A position at the end is rewound first. After play() settles, the 50 ms
 * window runs and the real state is checked again: a start that is not
 * running by then (an AbortError, an instant end, a stop inside the window) is
 * retried once. A clip of 0.3 s or less that has ended inside the window is
 * not replayed. NotAllowedError and other errors are reported at once.
 */
export async function toggleMediaPlayback(
	el: PlayableElement | null,
	kind: MediaKind,
	opts: ToggleOptions = {},
): Promise<ToggleResult> {
	if (!el) return { state: 'error', message: playbackErrorMessage(kind, null) }
	if (pendingStarts.has(el)) {
		cancelMediaStart(el)
		return { state: 'paused' }
	}
	if (isActivelyPlaying(el)) {
		el.pause()
		return { state: 'paused' }
	}
	if (isNearEnd(el)) rewind(el)
	const handle: PendingStart = { cancelled: false, abort: () => {} }
	pendingStarts.set(el, handle)
	const finish = (result: ToggleResult): ToggleResult => {
		if (pendingStarts.get(el) === handle) pendingStarts.delete(el)
		return result
	}
	const schedule = opts.schedule ?? defaultSchedule
	const notify = () => opts.onChange?.()
	try {
		await el.play()
	} catch (error) {
		if (handle.cancelled) return finish({ state: 'paused' })
		if (errorName(error) !== 'AbortError') return finish({ state: 'error', message: playbackErrorMessage(kind, error) })
		notify()
		return afterWindow(el, kind, handle, finish, notify, schedule)
	}
	if (handle.cancelled) {
		el.pause()
		return finish({ state: 'paused' })
	}
	notify()
	return afterWindow(el, kind, handle, finish, notify, schedule)
}

/** Waits the 50 ms window, then checks the real state: keep it, or retry once. */
async function afterWindow(
	el: PlayableElement,
	kind: MediaKind,
	handle: PendingStart,
	finish: (result: ToggleResult) => ToggleResult,
	notify: () => void,
	schedule: PlaybackScheduler,
): Promise<ToggleResult> {
	await new Promise<void>(resolve => {
		const cancelTimer = schedule(resolve, START_RETRY_MS)
		handle.abort = () => {
			cancelTimer()
			resolve()
		}
	})
	if (handle.cancelled) {
		el.pause()
		return finish({ state: 'paused' })
	}
	if (isActivelyPlaying(el)) return finish({ state: 'playing' })
	if (isShortClipEnded(el)) return finish({ state: 'paused' })
	return retryStart(el, kind, handle, finish, notify)
}

/** The one retry. */
async function retryStart(
	el: PlayableElement,
	kind: MediaKind,
	handle: PendingStart,
	finish: (result: ToggleResult) => ToggleResult,
	notify: () => void,
): Promise<ToggleResult> {
	if (el.ended) rewind(el)
	try {
		await el.play()
	} catch (error) {
		if (handle.cancelled) {
			el.pause()
			return finish({ state: 'paused' })
		}
		if (errorName(error) === 'AbortError') return finish({ state: 'paused' })
		return finish({ state: 'error', message: playbackErrorMessage(kind, error) })
	}
	if (handle.cancelled) {
		el.pause()
		return finish({ state: 'paused' })
	}
	notify()
	return finish(isActivelyPlaying(el) ? { state: 'playing' } : { state: 'paused' })
}

/**
 * Playable length in seconds. The element's duration is used when it is a
 * usable number (NaN, Infinity and 0 are not); otherwise the manifest's
 * durationMs. null when neither is usable: no time-based judgement then.
 */
export function playbackDurationSeconds(elementDuration: number, manifestDurationMs?: number): number | null {
	if (Number.isFinite(elementDuration) && elementDuration > 0) return elementDuration
	if (typeof manifestDurationMs === 'number' && Number.isFinite(manifestDurationMs) && manifestDurationMs > 0) {
		return manifestDurationMs / 1000
	}
	return null
}

/**
 * Feed it currentTime every END_WATCHDOG.intervalMs while playing. It returns
 * true only when the position is at the end of the clip and has not moved for
 * stallSamples samples in a row, so a buffering pause before the end, or a
 * manifest length shorter than the audio while it keeps moving, never ends it.
 */
export function createStallDetector(durationSec: number): (currentTime: number) => boolean {
	let last = Number.NEGATIVE_INFINITY
	let stalled = 0
	return currentTime => {
		stalled = currentTime - last < END_WATCHDOG.stallEpsilonSec ? stalled + 1 : 0
		last = currentTime
		return currentTime >= durationSec - END_WATCHDOG.endToleranceSec && stalled >= END_WATCHDOG.stallSamples
	}
}

export type WatchdogSample = { paused: boolean; ended: boolean; currentTime: number; duration: number }
export type WatchdogVerdict = 'continue' | 'stop' | 'finish'

/**
 * One watchdog per playing period, fed one sample per tick.
 * 'stop': paused without ended (a manual pause, or a lost pause event): the icon returns to Play, the position is kept.
 * 'finish': ended (paused or not), or stalled at the end of the clip: pause, rewind to 0, icon to Play.
 * The duration is read on every sample. An element duration that is Infinity (MediaRecorder webm) and later finite
 * switches the time source, and the stall detector is rebuilt on each change.
 */
export function createEndWatchdog(manifestDurationMs?: number): (sample: WatchdogSample) => WatchdogVerdict {
	let durationSec: number | null = null
	let isStalledAtEnd: ((currentTime: number) => boolean) | null = null
	return sample => {
		if (sample.paused && !sample.ended) return 'stop'
		const next = playbackDurationSeconds(sample.duration, manifestDurationMs)
		if (next !== durationSec) {
			durationSec = next
			isStalledAtEnd = next === null ? null : createStallDetector(next)
		}
		if (sample.ended) return 'finish'
		if (isStalledAtEnd && isStalledAtEnd(sample.currentTime)) return 'finish'
		return 'continue'
	}
}

/** End of a voice message: pause first, then rewind, so an element still running after ended does not resume from the end. */
export function finishVoicePlayback(el: PlayableElement): void {
	el.pause()
	rewind(el)
}

/** Applies one watchdog sample to the element and reports the icon change through onStop. */
export function tickEndWatchdog(el: PlayableElement, watchdog: (sample: WatchdogSample) => WatchdogVerdict, onStop: () => void): void {
	const verdict = watchdog({
		paused: el.paused,
		ended: el.ended === true,
		currentTime: el.currentTime ?? 0,
		duration: el.duration ?? Number.NaN,
	})
	if (verdict === 'continue') return
	if (verdict === 'finish') finishVoicePlayback(el)
	onStop()
}

/**
 * The same manifest object as long as its fragment/key/iv do not change.
 * Chat rebuilds message objects on each profile refresh; keying a player's
 * download effect on the object re-downloaded the media and revoked the blob
 * URL of a clip that was playing.
 */
export function useStableMediaManifest<T extends { fragmentHash?: string; key?: string; iv?: string }>(manifest: T): T {
	const ref = useRef<{ id: string; manifest: T } | null>(null)
	const id = mediaManifestIdentity(manifest)
	if (!ref.current || ref.current.id !== id) ref.current = { id, manifest }
	return ref.current.manifest
}

type VideoLike = Pick<HTMLMediaElement, 'paused' | 'play' | 'ended' | 'duration' | 'currentTime'>

/**
 * Video play button. Android/WebView often leaves short clips at their end
 * after load/ended, so play() fires ended at once and looks like "cannot
 * play": seek to 0 first and retry once after 50 ms if still paused.
 * An AbortError (this play() interrupted by the retry, a seek or a pause) is
 * not a failure, and no error is shown once the video is playing.
 */
export function startVideoFromTap(
	video: VideoLike,
	onError: (message: string) => void,
	setTimer: (cb: () => void, ms: number) => unknown = (cb, ms) => setTimeout(cb, ms),
): void {
	const nearEnd =
		video.ended ||
		(Number.isFinite(video.duration) && video.duration > 0 && video.currentTime >= video.duration - 0.05)
	if (nearEnd) {
		try {
			video.currentTime = 0
		} catch {
			/* some WebViews throw if seek before metadata */
		}
	}
	const attempt = () => {
		void Promise.resolve(video.play()).catch((error: { name?: string }) => {
			if (error?.name === 'AbortError') return
			if (!video.paused) return
			onError(playbackErrorMessage('video', error))
		})
	}
	attempt()
	if (nearEnd) setTimer(() => { if (video.paused) attempt() }, 50)
}
