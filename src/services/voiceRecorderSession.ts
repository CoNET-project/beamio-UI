/**
 * One voice recording from the click that starts it to the end. The session owns the stream, the recorder and the
 * level meter, and ends them by one rule: any end (a stop, a delete, a recorder or track error, an unmount, a lock,
 * a change of account or conversation, background, an incoming or live call) stops the recorder, waits for its last
 * chunk, stops every track and releases the meter. A non-empty recording is kept under the owner it STARTED with
 * (wallet and conversation of the start), never under the current one.
 *
 * A stop while the stream is still being taken ends the session at once: when the stream arrives its tracks are stopped
 * and nothing is recorded or reported as an error. The chunks are the recorder's own array, so two recordings never mix.
 *
 * Browser APIs are injected, so the lifecycle is tested with fake tracks and recorders and synthetic bytes.
 */

export interface TrackLike {
	stop(): void
	addEventListener?(type: 'ended', listener: () => void): void
}

export interface StreamLike {
	getTracks(): TrackLike[]
}

export interface RecorderLike {
	readonly state: 'inactive' | 'recording' | 'paused'
	readonly mimeType: string
	ondataavailable: ((event: { data: Blob }) => void) | null
	onerror: ((event: unknown) => void) | null
	onstop: (() => void) | null
	start(timeslice?: number): void
	stop(): void
}

export interface MeterLike {
	stop(): void
}

export interface RecordingOwner {
	wallet: string
	peer: string
}

export interface RecordingSessionDeps {
	owner: RecordingOwner
	/** navigator.mediaDevices.getUserMedia({ audio: true }) */
	getStream: () => Promise<StreamLike>
	createRecorder: (stream: StreamLike) => RecorderLike
	/** the level meter of the stream, if any; its stop() is called on every end */
	startMeter?: (stream: StreamLike) => MeterLike | null
	/** a reason that forbids recording now (locked, a call, background, ...), or null */
	blockedReason: () => string | null
	/** keeps a non-empty recording under its owner; returns false when the slot is taken and nothing was kept */
	keep: (owner: RecordingOwner, recording: { recording: Blob; durationMs: number }) => boolean
	now: () => number
	/** every end, called at once (before the last chunk is awaited) */
	onEnded?: (reason: string) => void
	onBytes?: (bytes: number) => void
	onRecorderError?: () => void
}

export type RecordingStart = { ok: true } | { ok: false; reason: string; error: unknown }

export interface RecordingStop {
	/** the recording was kept under the owner of the start */
	kept: boolean
	/** nothing was recorded (no data) */
	empty: boolean
	bytes: number
	durationMs: number
}

export interface RecordingSession {
	readonly owner: RecordingOwner
	/** resolves once the recorder runs, or with the reason it did not start */
	readonly started: Promise<RecordingStart>
	/** true while the recorder runs */
	readonly active: () => boolean
	/** ends the session; calling it again returns the same result */
	stop(reason: string): Promise<RecordingStop>
}

export function beginRecordingSession(deps: RecordingSessionDeps): RecordingSession {
	let state: 'starting' | 'recording' | 'ended' = 'starting'
	let stream: StreamLike | null = null
	let recorder: RecorderLike | null = null
	let meter: MeterLike | null = null
	let chunks: Blob[] = []
	let startedAt = 0
	let stopping: Promise<RecordingStop> | null = null
	let resolveStarted: (value: RecordingStart) => void = () => undefined
	const started = new Promise<RecordingStart>(resolve => { resolveStarted = resolve })

	const releaseTracks = (): void => {
		const current = stream
		stream = null
		current?.getTracks().forEach(track => {
			try { track.stop() } catch { /* a track already ended */ }
		})
	}
	const releaseMeter = (): void => {
		const current = meter
		meter = null
		try { current?.stop() } catch { /* the meter already stopped */ }
	}

	/** stops the recorder, waits for its last chunk, then releases the tracks; resolves at once when there is no recorder */
	const halt = (): Promise<void> => {
		releaseMeter()
		const rec = recorder
		if (!rec || rec.state === 'inactive') {
			releaseTracks()
			return Promise.resolve()
		}
		return new Promise<void>(resolve => {
			// the microphone is released as soon as the recorder is asked to stop; the stop event only completes the last chunk
			rec.onstop = () => resolve()
			try {
				rec.stop()
			} catch {
				releaseTracks()
				resolve()
				return
			}
			releaseTracks()
		})
	}

	const ended = (reason: string): void => {
		deps.onEnded?.(reason)
	}

	const begin = async (): Promise<void> => {
		const blocked = deps.blockedReason()
		if (blocked) {
			state = 'ended'
			ended(blocked)
			resolveStarted({ ok: false, reason: blocked, error: new Error(blocked) })
			return
		}
		let taken: StreamLike
		try {
			taken = await deps.getStream()
		} catch (error) {
			state = 'ended'
			resolveStarted({ ok: false, reason: 'start_failed', error })
			return
		}
		// stopped while the stream was being taken: its tracks go at once, nothing is recorded or reported
		if (state !== 'starting') {
			taken.getTracks().forEach(track => {
				try { track.stop() } catch { /* already ended */ }
			})
			resolveStarted({ ok: false, reason: 'cancelled', error: new Error('cancelled') })
			return
		}
		const blockedNow = deps.blockedReason()
		if (blockedNow) {
			taken.getTracks().forEach(track => {
				try { track.stop() } catch { /* already ended */ }
			})
			state = 'ended'
			ended(blockedNow)
			resolveStarted({ ok: false, reason: blockedNow, error: new Error(blockedNow) })
			return
		}
		stream = taken
		try {
			const rec = deps.createRecorder(taken)
			recorder = rec
			chunks = []
			rec.ondataavailable = event => {
				if (event.data.size > 0) {
					chunks.push(event.data)
					deps.onBytes?.(event.data.size)
				}
			}
			rec.onerror = () => {
				deps.onRecorderError?.()
				void stop('recorder_error')
			}
			taken.getTracks().forEach(track => {
				track.addEventListener?.('ended', () => { void stop('track_ended') })
			})
			meter = deps.startMeter?.(taken) ?? null
			startedAt = deps.now()
			rec.start(250)
			state = 'recording'
			resolveStarted({ ok: true })
		} catch (error) {
			await halt()
			state = 'ended'
			resolveStarted({ ok: false, reason: 'start_failed', error })
		}
	}

	const stop = (reason: string): Promise<RecordingStop> => {
		if (stopping) return stopping
		stopping = (async (): Promise<RecordingStop> => {
			const wasStarting = state === 'starting'
			const durationMs = state === 'recording' ? Math.max(1, deps.now() - startedAt) : 0
			state = 'ended'
			ended(reason)
			if (wasStarting) return { kept: false, empty: true, bytes: 0, durationMs: 0 }
			await halt()
			const blob = new Blob(chunks, { type: recorder?.mimeType || 'audio/webm' })
			chunks = []
			if (!blob.size) return { kept: false, empty: true, bytes: 0, durationMs }
			const kept = deps.keep(deps.owner, { recording: blob, durationMs })
			return { kept, empty: false, bytes: blob.size, durationMs }
		})()
		return stopping
	}

	void begin()

	return {
		owner: deps.owner,
		started,
		active: () => state === 'recording',
		stop,
	}
}
