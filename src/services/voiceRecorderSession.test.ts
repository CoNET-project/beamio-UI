/* Recording lifecycle with fake tracks and recorders and synthetic bytes. No browser media is touched. */
import { beginRecordingSession, type RecorderLike, type RecordingOwner, type StreamLike, type TrackLike } from './voiceRecorderSession'

const OWNER: RecordingOwner = { wallet: '0x' + 'a'.repeat(40), peer: '0x' + 'b'.repeat(40) }

function fakeTrack(): TrackLike & { stop: jest.Mock; fireEnded: () => void } {
	const listeners: Array<() => void> = []
	return {
		stop: jest.fn(),
		addEventListener: (_type: 'ended', fn: () => void) => { listeners.push(fn) },
		fireEnded: () => listeners.forEach(fn => fn()),
	} as TrackLike & { stop: jest.Mock; fireEnded: () => void }
}

function fakeStream(count = 2) {
	const tracks = Array.from({ length: count }, () => fakeTrack())
	const stream: StreamLike = { getTracks: () => tracks }
	return { stream, tracks }
}

/** a recorder that emits the synthetic chunks it was given, and its final chunk when stopped */
function fakeRecorder(chunks: Uint8Array[] = [new Uint8Array(100)], finalChunk: Uint8Array | null = null) {
	const rec = {
		state: 'inactive' as 'inactive' | 'recording' | 'paused',
		mimeType: 'audio/webm',
		ondataavailable: null as ((event: { data: Blob }) => void) | null,
		onerror: null as ((event: unknown) => void) | null,
		onstop: null as (() => void) | null,
		start: jest.fn(function (this: { state: string }) {
			this.state = 'recording'
			for (const c of chunks) rec.ondataavailable?.({ data: new Blob([c]) })
		}),
		stop: jest.fn(() => {
			if (rec.state === 'inactive') return
			rec.state = 'inactive'
			if (finalChunk) rec.ondataavailable?.({ data: new Blob([finalChunk]) })
			rec.onstop?.()
		}),
	}
	return rec
}

function deps(overrides: Partial<Parameters<typeof beginRecordingSession>[0]> & { recorder?: ReturnType<typeof fakeRecorder>; stream?: StreamLike } = {}) {
	const { stream, tracks } = overrides.stream ? { stream: overrides.stream, tracks: [] as ReturnType<typeof fakeTrack>[] } : fakeStream()
	const recorder = overrides.recorder ?? fakeRecorder()
	const keep = jest.fn(() => true)
	const onEnded = jest.fn()
	let t = 0
	const d = {
		owner: OWNER,
		getStream: jest.fn(async () => stream),
		createRecorder: jest.fn(() => recorder as unknown as RecorderLike),
		blockedReason: () => null,
		keep,
		now: () => t,
		onEnded,
		...overrides,
	}
	return { d, stream, tracks, recorder, keep, onEnded, setNow: (v: number) => { t = v } }
}

describe('a stop keeps the recording under the account and conversation it started in', () => {
	it('the stop keeps the bytes of every chunk, including the last one, under the start owner', async () => {
		const rec = fakeRecorder([new Uint8Array(100), new Uint8Array(50)], new Uint8Array(25))
		const { d, keep, setNow } = deps({ recorder: rec })
		setNow(0)
		const session = beginRecordingSession(d)
		expect(await session.started).toEqual({ ok: true })
		setNow(2000)
		const result = await session.stop('stopped')
		expect(result).toEqual({ kept: true, empty: false, bytes: 175, durationMs: 2000 })
		expect(keep).toHaveBeenCalledTimes(1)
		expect(keep.mock.calls[0][0]).toEqual(OWNER)
		expect(keep.mock.calls[0][1].recording.size).toBe(175)
	})

	it('a second stop returns the same result and keeps once', async () => {
		const { d, keep } = deps()
		const session = beginRecordingSession(d)
		await session.started
		const first = session.stop('stopped')
		const second = session.stop('stopped')
		expect(await first).toEqual(await second)
		expect(keep).toHaveBeenCalledTimes(1)
	})

	it('an empty recording keeps nothing and reports empty', async () => {
		const { d, keep, tracks } = deps({ recorder: fakeRecorder([], null) })
		const session = beginRecordingSession(d)
		await session.started
		const result = await session.stop('stopped')
		expect(result.empty).toBe(true)
		expect(keep).not.toHaveBeenCalled()
		expect(tracks).toHaveLength(2)
		for (const track of tracks) expect(track.stop).toHaveBeenCalledTimes(1)
	})

	it('when the holder refuses the slot, the stop says not kept (never silent)', async () => {
		const { d } = deps({ keep: () => false })
		const session = beginRecordingSession(d)
		await session.started
		const result = await session.stop('stopped')
		expect(result.kept).toBe(false)
		expect(result.empty).toBe(false)
	})
})

describe('every end stops the recorder, waits for the last chunk, and releases every track once', () => {
	it('an unmount, a native call-live, a background or an account change each stops all tracks exactly once', async () => {
		for (const reason of ['unmount', 'native_call', 'background', 'session_changed', 'locked', 'incoming']) {
			const { d, stream, recorder, keep } = deps()
			const session = beginRecordingSession(d)
			await session.started
			const tracks = stream.getTracks() as Array<ReturnType<typeof fakeTrack>>
			await session.stop(reason)
			for (const track of tracks) expect(track.stop).toHaveBeenCalledTimes(1)
			expect(recorder.stop).toHaveBeenCalledTimes(1)
			expect(keep.mock.calls[0][0]).toEqual(OWNER)
		}
	})

	it('a native call-live ends the session at once, from the call itself, before any await', async () => {
		const { d, onEnded } = deps()
		const session = beginRecordingSession(d)
		await session.started
		const pending = session.stop('native_call')
		expect(onEnded).toHaveBeenCalledWith('native_call')
		await pending
	})

	it('the stop waits for the final chunk: the last chunk is in the kept bytes and the tracks stop after it', async () => {
		const order: string[] = []
		const rec = fakeRecorder([new Uint8Array(10)], new Uint8Array(5))
		const originalStop = rec.stop
		rec.stop = jest.fn(() => {
			order.push('recorder.stop')
			originalStop()
		})
		const { d, stream } = deps({ recorder: rec, keep: (owner, input) => { order.push(`keep:${input.recording.size}`); return true } })
		const session = beginRecordingSession(d)
		await session.started
		for (const track of stream.getTracks() as Array<ReturnType<typeof fakeTrack>>) {
			track.stop.mockImplementation(() => order.push('track.stop'))
		}
		await session.stop('stopped')
		expect(order).toEqual(['recorder.stop', 'track.stop', 'track.stop', 'keep:15'])
	})

	it('the microphone is released at once when the recorder is stopped, even if its stop event is late; a last chunk that arrives later still goes into the draft', async () => {
		const rec = fakeRecorder([new Uint8Array(10)])
		rec.stop = jest.fn(() => { rec.state = 'inactive' })
		const { d, stream, keep } = deps({ recorder: rec })
		const session = beginRecordingSession(d)
		await session.started
		const tracks = stream.getTracks() as Array<ReturnType<typeof fakeTrack>>
		const pending = session.stop('native_call')
		for (const track of tracks) expect(track.stop).toHaveBeenCalledTimes(1)
		rec.ondataavailable?.({ data: new Blob([new Uint8Array(5)]) })
		rec.onstop?.()
		const result = await pending
		expect(result.bytes).toBe(15)
		expect(keep).toHaveBeenCalledTimes(1)
	})

	it('a track that ends by itself stops the session with track_ended', async () => {
		const { d, stream, onEnded } = deps()
		const session = beginRecordingSession(d)
		await session.started
		;(stream.getTracks()[0] as ReturnType<typeof fakeTrack>).fireEnded()
		await new Promise(resolve => setTimeout(resolve, 0))
		expect(onEnded).toHaveBeenCalledWith('track_ended')
		expect(session.active()).toBe(false)
	})

	it('a recorder error reports the error and ends the session', async () => {
		const rec = fakeRecorder()
		const onRecorderError = jest.fn()
		const { d } = deps({ recorder: rec, onRecorderError })
		const session = beginRecordingSession(d)
		await session.started
		rec.onerror?.(new Error('boom'))
		await new Promise(resolve => setTimeout(resolve, 0))
		expect(onRecorderError).toHaveBeenCalledTimes(1)
		expect(session.active()).toBe(false)
	})

	it('the level meter is released on every end', async () => {
		const meter = { stop: jest.fn() }
		const { d } = deps({ startMeter: () => meter })
		const session = beginRecordingSession(d)
		await session.started
		await session.stop('stopped')
		expect(meter.stop).toHaveBeenCalledTimes(1)
	})
})

describe('a stop or a call while the stream is still being taken', () => {
	it('a stop while the stream is pending: nothing is recorded, no error is reported, the late tracks are stopped', async () => {
		let resolveStream: (s: StreamLike) => void = () => undefined
		const { stream, tracks } = fakeStream()
		const createRecorder = jest.fn()
		const session = beginRecordingSession({
			owner: OWNER,
			getStream: () => new Promise<StreamLike>(resolve => { resolveStream = resolve }),
			createRecorder: createRecorder as unknown as () => RecorderLike,
			blockedReason: () => null,
			keep: jest.fn(() => true),
			now: () => 0,
		})
		const result = await session.stop('stopped')
		expect(result).toEqual({ kept: false, empty: true, bytes: 0, durationMs: 0 })
		resolveStream(stream)
		const started = await session.started
		expect(started).toMatchObject({ ok: false, reason: 'cancelled' })
		expect(createRecorder).not.toHaveBeenCalled()
		for (const track of tracks) expect(track.stop).toHaveBeenCalledTimes(1)
	})

	it('a call that is live when the stream arrives stops the late tracks and records nothing', async () => {
		let blocked: string | null = null
		const { d, stream, tracks, keep } = deps({ blockedReason: () => blocked })
		const pending = d.getStream
		d.getStream = jest.fn(async () => {
			const s = await pending()
			blocked = 'call'
			return s
		})
		const session = beginRecordingSession(d)
		const started = await session.started
		expect(started).toMatchObject({ ok: false, reason: 'call' })
		expect(d.createRecorder).not.toHaveBeenCalled()
		for (const track of tracks) expect(track.stop).toHaveBeenCalledTimes(1)
		expect(keep).not.toHaveBeenCalled()
		expect(stream).toBeDefined()
	})

	it('a start blocked before the stream is taken asks for no stream', async () => {
		const { d } = deps({ blockedReason: () => 'call' })
		const session = beginRecordingSession(d)
		expect(await session.started).toMatchObject({ ok: false, reason: 'call' })
		expect(d.getStream).not.toHaveBeenCalled()
	})

	it('a refused microphone is a start_failed with its error', async () => {
		const err = new Error('NotAllowedError')
		const { d } = deps({ getStream: async () => { throw err } })
		const session = beginRecordingSession(d)
		expect(await session.started).toMatchObject({ ok: false, reason: 'start_failed', error: err })
	})
})
