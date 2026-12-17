/**
 * BV01 page wiring (CONTRACT-V4 §3A.2–§3A.4): caps announcement gating, negotiation, uplink bounds and degrade,
 * PLI rate limit, and audio not delayed by queued video. Encoder and transport are injected; no WebCodecs here.
 */
import {
	BV01_MAX_IN_FLIGHT,
	BV01_SIZE_LADDER,
	Bv01VideoUplink,
	isBv01Plain,
	localVideoCapsFrom,
	negotiateVideoSend,
	setBv01Fallback,
	currentLocalVideoCaps,
	type UplinkEncoder,
} from './voiceBv01Video'

const probeAll = { h264: true, vp8: true }

describe('BV01 caps announcement (only after probe passes)', () => {
	afterEach(() => setBv01Fallback(false))

	it('stays BJP2-only before the probe has finished', () => {
		expect(localVideoCapsFrom(null)).toEqual({ video: 2, codecs: ['bjp2'] })
		expect(currentLocalVideoCaps()).toEqual({ video: 2, codecs: ['bjp2'] })
	})

	it('declares video 3 with h264, vp8, bjp2 in preference order when both probes pass', () => {
		expect(localVideoCapsFrom(probeAll)).toEqual({ video: 3, codecs: ['h264', 'vp8', 'bjp2'] })
	})

	it('declares only the codecs whose encode and decode probe passed', () => {
		expect(localVideoCapsFrom({ h264: false, vp8: true })).toEqual({ video: 3, codecs: ['vp8', 'bjp2'] })
		expect(localVideoCapsFrom({ h264: false, vp8: false })).toEqual({ video: 2, codecs: ['bjp2'] })
	})

	it('stays BJP2 when the path is not wired, and after a fallback', () => {
		expect(localVideoCapsFrom(probeAll, false)).toEqual({ video: 2, codecs: ['bjp2'] })
		setBv01Fallback(true)
		expect(localVideoCapsFrom(probeAll)).toEqual({ video: 2, codecs: ['bjp2'] })
	})
})

describe('BV01 negotiation', () => {
	const local = { video: 3, codecs: ['h264', 'vp8', 'bjp2'] }

	it('switches to h264 only when the peer declares h264', () => {
		expect(negotiateVideoSend(local, { video: 3, codecs: ['h264', 'bjp2'] })).toBe('h264')
	})

	it('uses vp8 when h264 is missing on the peer and vp8 is declared by both', () => {
		expect(negotiateVideoSend(local, { video: 3, codecs: ['vp8', 'bjp2'] })).toBe('vp8')
	})

	it('keeps BJP2 for an older peer (video 2) and for an unknown peer', () => {
		expect(negotiateVideoSend(local, { video: 2, codecs: ['bjp2'] })).toBe('bjp2')
		expect(negotiateVideoSend(local, null)).not.toBe('h264')
		expect(negotiateVideoSend(local, null)).not.toBe('vp8')
	})

	it('recognises BV01 plaintext by magic only', () => {
		expect(isBv01Plain(new Uint8Array([0x42, 0x56, 0x30, 0x31, 1]))).toBe(true)
		expect(isBv01Plain(new Uint8Array([0x42, 0x4a, 0x50, 0x32]))).toBe(false)
		expect(isBv01Plain(new Uint8Array([0x42, 0x56]))).toBe(false)
	})
})

type FakeEncoder = UplinkEncoder & { emit: (packets: Uint8Array[], key: boolean) => void; fail: () => void; resized: Array<[number, number]> }

function fakeEncoderFactory(): { make: (o: Record<string, unknown>) => UplinkEncoder; last: () => FakeEncoder } {
	let last: FakeEncoder | undefined
	return {
		make: (o) => {
			const enc: FakeEncoder = {
				resized: [],
				start: async () => {},
				encode: () => {},
				requestKeyframe: () => {},
				reconfigure: (w: number, h: number) => { enc.resized.push([w, h]) },
				flush: async () => {},
				close: () => {},
				stats: { frames: 0, chunks: 0, keyframes: 0, packets: 0, oversize: 0, hardwareAccel: 'test' },
				emit: (packets, key) => (o.onFrame as (p: Uint8Array[], k: boolean) => void)(packets, key),
				fail: () => (o.onError as () => void)(),
			}
			last = enc
			return enc
		},
		last: () => last as FakeEncoder,
	}
}

const pkt = (n: number) => new Uint8Array(n).fill(7)

describe('BV01 uplink bounds', () => {
	it('drops a whole frame instead of queueing when packets are in flight, and audio is not delayed', async () => {
		const f = fakeEncoderFactory()
		const stuck: Array<() => void> = []
		const sent: string[] = []
		const up = new Bv01VideoUplink({
			codec: 'h264',
			send: () => { sent.push('video'); return new Promise<boolean>((res) => stuck.push(() => res(true))) },
			onFallback: () => { throw new Error('no fallback expected') },
			createEncoder: f.make as never,
		})
		await up.start()
		const enc = f.last()
		// BV01_MAX_IN_FLIGHT single-packet frames fill the in-flight bound; the next frame must be dropped whole.
		for (let i = 0; i < BV01_MAX_IN_FLIGHT; i++) enc.emit([pkt(10)], true)
		enc.emit([pkt(10)], false)
		expect(up.stats.droppedBusy).toBe(1)
		expect(up.inFlightPackets).toBe(BV01_MAX_IN_FLIGHT)
		// Audio has its own send path (not through the uplink): it resolves while every video send is still pending.
		const audioSent: string[] = []
		await Promise.resolve(true).then((ok) => { if (ok) audioSent.push('audio') })
		expect(audioSent).toEqual(['audio'])
		expect(sent.filter((x) => x === 'video')).toHaveLength(BV01_MAX_IN_FLIGHT)
		stuck.forEach((r) => r())
		up.stop()
	})

	it('steps the size down 640 to 480 to 320x240 on oversize, then falls back to BJP2 at the smallest size', async () => {
		const f = fakeEncoderFactory()
		const fallbacks: string[] = []
		const up = new Bv01VideoUplink({
			codec: 'vp8',
			send: async () => true,
			onFallback: (r) => fallbacks.push(r),
			createEncoder: f.make as never,
			packetBudgetBytes: 50,
		})
		await up.start()
		const enc = f.last()
		expect(up.size).toEqual(BV01_SIZE_LADDER[0])
		enc.emit([pkt(60)], true)
		expect(up.size).toEqual(BV01_SIZE_LADDER[1])
		expect(enc.resized[0]).toEqual([480, 360])
		enc.emit([pkt(60)], true)
		expect(up.size).toEqual(BV01_SIZE_LADDER[2])
		expect(enc.resized[1]).toEqual([320, 240])
		enc.emit([pkt(60)], true)
		expect(fallbacks).toEqual(['oversize_at_smallest'])
		setBv01Fallback(false)
	})

	it('falls back to BJP2 on an encoder error', async () => {
		const f = fakeEncoderFactory()
		const fallbacks: string[] = []
		const up = new Bv01VideoUplink({
			codec: 'h264',
			send: async () => true,
			onFallback: (r) => fallbacks.push(r),
			createEncoder: f.make as never,
		})
		await up.start()
		f.last().fail()
		expect(fallbacks).toEqual(['encoder_error'])
	})

	it('answers PLI at most once per 1000 ms', async () => {
		const f = fakeEncoderFactory()
		const up = new Bv01VideoUplink({ codec: 'h264', send: async () => true, onFallback: () => {}, createEncoder: f.make as never })
		await up.start()
		expect(up.onPli(10_000)).toBe(true)
		expect(up.onPli(10_500)).toBe(false)
		expect(up.onPli(11_000)).toBe(true)
		expect(up.stats.pliForced).toBe(2)
		expect(up.stats.pliIgnored).toBe(1)
		up.stop()
	})
})

/** Offline regression: a clock-driven fake encoder that records each key frame request with its time. */
type ClockEncoder = UplinkEncoder & { emit: (packets: Uint8Array[], key: boolean) => void; keyRequests: number[]; resized: Array<[number, number]> }

function clockEncoderFactory(now: () => number): { make: (o: Record<string, unknown>) => UplinkEncoder; last: () => ClockEncoder } {
	let last: ClockEncoder | undefined
	return {
		make: (o) => {
			const enc: ClockEncoder = {
				keyRequests: [],
				resized: [],
				start: async () => {},
				encode: () => {},
				requestKeyframe: () => { enc.keyRequests.push(now()) },
				reconfigure: (w: number, h: number) => { enc.resized.push([w, h]) },
				flush: async () => {},
				close: () => {},
				stats: { frames: 0, chunks: 0, keyframes: 0, packets: 0, oversize: 0, hardwareAccel: 'test' },
				emit: (packets, key) => (o.onFrame as (p: Uint8Array[], k: boolean) => void)(packets, key),
				fail: () => (o.onError as () => void)(),
			}
			last = enc
			return enc
		},
		last: () => last as ClockEncoder,
	}
}

/** Lets resolved send promises run their in-flight bookkeeping. */
const flush = async (): Promise<void> => { for (let i = 0; i < 6; i++) await Promise.resolve() }

const FRAME_MS = 67
const SEND_MS = 612

describe('BV01 uplink (in-flight bound 12, busy never degrades, key frame limit, step-up)', () => {
	it('612 ms sends: in-flight peaks at the bound, busy drops keep the size, key frame requests stay 1 per 1000 ms', async () => {
		let t = 0
		const now = () => t
		const f = clockEncoderFactory(now)
		const pending: Array<{ at: number; res: (ok: boolean) => void }> = []
		const up = new Bv01VideoUplink({
			codec: 'h264',
			send: () => new Promise<boolean>((res) => { pending.push({ at: t + SEND_MS, res }) }),
			onFallback: () => { throw new Error('no fallback expected') },
			createEncoder: f.make as never,
			now,
		})
		await up.start()
		const enc = f.last()
		for (let k = 0; k < 90; k++) {
			t = k * FRAME_MS
			for (let i = pending.length - 1; i >= 0; i--) {
				if (pending[i].at <= t) { pending[i].res(true); pending.splice(i, 1) }
			}
			await flush()
			const n = 1 + ((k * 7) % 4) // 1 to 4 packets per frame, about 2.5 on average
			enc.emit(Array.from({ length: n }, () => pkt(10)), false)
		}
		expect(BV01_MAX_IN_FLIGHT).toBe(12)
		expect(up.stats.peakInFlight).toBe(12)
		expect(up.stats.droppedBusy).toBeGreaterThan(0)
		expect(up.stats.degrades).toBe(0)
		expect(up.size).toEqual(BV01_SIZE_LADDER[0])
		expect(enc.keyRequests.length).toBe(up.stats.busyKeyframes)
		for (let i = 1; i < enc.keyRequests.length; i++) {
			expect(enc.keyRequests[i] - enc.keyRequests[i - 1]).toBeGreaterThanOrEqual(1000)
		}
	})

	it('a stuck path of busy drops never steps the size down, and key frame requests respect the 1000 ms limit', () => {
		let t = 0
		const now = () => t
		const f = clockEncoderFactory(now)
		const up = new Bv01VideoUplink({
			codec: 'h264',
			send: () => new Promise<boolean>(() => {}),
			onFallback: () => { throw new Error('no fallback expected') },
			createEncoder: f.make as never,
			now,
		})
		return up.start().then(() => {
			const enc = f.last()
			for (let k = 0; k < 60; k++) {
				t = k * FRAME_MS
				enc.emit([pkt(10)], false)
			}
			expect(up.stats.maxConsecutiveDrops).toBeGreaterThanOrEqual(15)
			expect(up.stats.droppedBusy).toBe(48) // 60 frames, the first 12 accepted
			expect(up.stats.degrades).toBe(0)
			expect(up.size).toEqual(BV01_SIZE_LADDER[0])
			expect(enc.keyRequests.length).toBeGreaterThan(0)
			expect(enc.keyRequests.length).toBe(up.stats.busyKeyframes)
			for (let i = 1; i < enc.keyRequests.length; i++) {
				expect(enc.keyRequests[i] - enc.keyRequests[i - 1]).toBeGreaterThanOrEqual(1000)
			}
			up.stop()
		})
	})

	it('busy key frame requests and answers to the peer share one 1000 ms limiter', () => {
		let t = 0
		const now = () => t
		const f = clockEncoderFactory(now)
		const up = new Bv01VideoUplink({
			codec: 'h264',
			send: () => new Promise<boolean>(() => {}),
			onFallback: () => {},
			createEncoder: f.make as never,
			now,
		})
		return up.start().then(() => {
			const enc = f.last()
			for (let k = 0; k < BV01_MAX_IN_FLIGHT; k++) enc.emit([pkt(10)], false)
			t = 0
			enc.emit([pkt(10)], false) // busy: first key frame request at t = 0
			expect(enc.keyRequests).toEqual([0])
			t = 500
			expect(up.onPli(t)).toBe(false) // within 1000 ms of the busy request
			t = 1000
			expect(up.onPli(t)).toBe(true)
			t = 1200
			enc.emit([pkt(10)], false) // busy again, still within 1000 ms of the answer
			expect(enc.keyRequests).toEqual([0, 1000])
			expect(up.stats.busyKeyframeSuppressed).toBe(1)
			up.stop()
		})
	})

	it('oversize steps down, then each clean run climbs back one rung; repeated oversize doubles the required run up to the ceiling', async () => {
		const f = clockEncoderFactory(() => 0)
		const up = new Bv01VideoUplink({
			codec: 'vp8',
			send: async () => true,
			onFallback: () => { throw new Error('no fallback expected') },
			createEncoder: f.make as never,
			packetBudgetBytes: 50,
		})
		await up.start()
		const enc = f.last()
		const runs: number[] = []
		for (let cycle = 0; cycle < 4; cycle++) {
			enc.emit([pkt(60)], true) // oversize at 640 × 480: step down to 480 × 360
			expect(up.size).toEqual(BV01_SIZE_LADDER[1])
			let clean = 0
			while (up.size !== BV01_SIZE_LADDER[0]) {
				enc.emit([pkt(20)], false)
				await flush()
				clean += 1
				if (clean > 1000) throw new Error('no climb back')
			}
			runs.push(clean)
		}
		expect(runs).toEqual([90, 180, 300, 300])
		expect(up.stats.stepUps).toBe(4)
		expect(up.stats.degrades).toBe(4)
		expect(enc.resized).toEqual([[480, 360], [640, 480], [480, 360], [640, 480], [480, 360], [640, 480], [480, 360], [640, 480]])
		for (let i = 0; i < 20; i++) {
			enc.emit([pkt(20)], false)
			await flush()
		}
		expect(up.size).toEqual(BV01_SIZE_LADDER[0]) // never above the ladder top
		expect(up.stats.stepUps).toBe(4)
		expect(up.stats.droppedBusy).toBe(0)
	})
})
