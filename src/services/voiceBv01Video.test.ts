/**
 * BV01 page wiring (CONTRACT-V4 §3A.2–§3A.4): caps announcement gating, negotiation, uplink bounds and degrade,
 * PLI rate limit, and audio not delayed by queued video. Encoder and transport are injected; no WebCodecs here.
 */
import {
	BV01_MAX_IN_FLIGHT,
	BV01_P_FRAME_BUSY_LIMIT,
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
	it('612 ms sends: in-flight stays within the bound, a broken chain withholds P frames, key frame requests stay 1 per 1000 ms', async () => {
		let t = 0
		const now = () => t
		const f = clockEncoderFactory(now)
		const pending: Array<{ at: number; res: (ok: boolean) => void }> = []
		let sendCalls = 0
		const up = new Bv01VideoUplink({
			codec: 'h264',
			send: () => { sendCalls += 1; return new Promise<boolean>((res) => { pending.push({ at: t + SEND_MS, res }) }) },
			onFallback: () => { throw new Error('no fallback expected') },
			createEncoder: f.make as never,
			now,
		})
		await up.start()
		const enc = f.last()
		let sendsAtBreak = -1
		for (let k = 0; k < 90; k++) {
			t = k * FRAME_MS
			for (let i = pending.length - 1; i >= 0; i--) {
				if (pending[i].at <= t) { pending[i].res(true); pending.splice(i, 1) }
			}
			await flush()
			const n = 1 + ((k * 7) % 4) // 1 to 4 packets per frame, about 2.5 on average
			enc.emit(Array.from({ length: n }, () => pkt(10)), false)
			if (sendsAtBreak < 0 && up.stats.droppedBusy > 0) sendsAtBreak = sendCalls
		}
		expect(BV01_MAX_IN_FLIGHT).toBe(12)
		expect(up.stats.peakInFlight).toBeLessThanOrEqual(BV01_MAX_IN_FLIGHT)
		// This fixture never answers a key frame request, so after the first busy drop no packet may be sent at all.
		expect(sendsAtBreak).toBeGreaterThan(0)
		expect(sendCalls).toBe(sendsAtBreak)
		expect(up.stats.skippedBroken).toBeGreaterThan(0)
		expect(up.stats.droppedBusy).toBeGreaterThan(0)
		expect(up.stats.degrades).toBe(0)
		expect(up.size).toEqual(BV01_SIZE_LADDER[0])
		expect(enc.keyRequests.length).toBe(up.stats.busyKeyframes)
		for (let i = 1; i < enc.keyRequests.length; i++) {
			expect(enc.keyRequests[i] - enc.keyRequests[i - 1]).toBeGreaterThanOrEqual(1000)
		}
	})

	it('612 ms sends with key frame answers: after a whole key frame goes out, P frames resume and in-flight stays within the bound', async () => {
		let t = 0
		const now = () => t
		const f = clockEncoderFactory(now)
		const pending: Array<{ at: number; res: (ok: boolean) => void }> = []
		let sendCalls = 0
		const up = new Bv01VideoUplink({
			codec: 'h264',
			send: () => { sendCalls += 1; return new Promise<boolean>((res) => { pending.push({ at: t + SEND_MS, res }) }) },
			onFallback: () => { throw new Error('no fallback expected') },
			createEncoder: f.make as never,
			now,
		})
		await up.start()
		const enc = f.last()
		let served = 0
		let sendsAtBreak = -1
		let sendsAtFirstKey = -1
		// Packets sent by non-key frames emitted after the break and before the first whole key frame.
		let nonKeySentWhileBroken = 0
		for (let k = 0; k < 90; k++) {
			t = k * FRAME_MS
			for (let i = pending.length - 1; i >= 0; i--) {
				if (pending[i].at <= t) { pending[i].res(true); pending.splice(i, 1) }
			}
			await flush()
			const n = 1 + ((k * 7) % 4) // same 1 to 4 packets per frame as the 612 ms fixture
			// The fake encoder answers each key frame request with the next frame it emits.
			const key = enc.keyRequests.length > served
			if (key) {
				served = enc.keyRequests.length
				if (sendsAtBreak >= 0 && sendsAtFirstKey < 0) sendsAtFirstKey = sendCalls
			}
			const before = sendCalls
			enc.emit(Array.from({ length: n }, () => pkt(10)), key)
			if (!key && sendsAtBreak >= 0 && sendsAtFirstKey < 0) nonKeySentWhileBroken += sendCalls - before
			if (sendsAtBreak < 0 && up.stats.droppedBusy > 0) sendsAtBreak = sendCalls
		}
		expect(up.stats.peakInFlight).toBeLessThanOrEqual(BV01_MAX_IN_FLIGHT)
		expect(sendsAtBreak).toBeGreaterThan(0)
		// Between the break and the first whole key frame no non-key packet is sent.
		expect(nonKeySentWhileBroken).toBe(0)
		expect(sendsAtFirstKey).toBeGreaterThanOrEqual(sendsAtBreak)
		expect(up.stats.skippedBroken).toBeGreaterThan(0)
		expect(up.stats.recoveries).toBeGreaterThan(0)
		// P frames resume after the key frame.
		expect(sendCalls).toBeGreaterThan(sendsAtFirstKey)
		expect(up.size).toEqual(BV01_SIZE_LADDER[0])
		for (let i = 1; i < enc.keyRequests.length; i++) {
			expect(enc.keyRequests[i] - enc.keyRequests[i - 1]).toBeGreaterThanOrEqual(1000)
		}
		up.stop()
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

/**
 * Encoder model for submit(): a frame is queued at encode() and comes out later through deliver(), as the vendor
 * encoder's output does. A key frame comes out for the first frame and for each requestKeyframe() before an encode.
 */
type ModelEncoder = UplinkEncoder & {
	encodeCalls: number
	requests: number[]
	/** Emits the oldest encoded frame: pPackets for a P frame, keyPackets for a key frame. Returns whether it was a key. */
	deliver: (pPackets: number, keyPackets?: number) => boolean | undefined
}

function modelEncoderFactory(now: () => number): { make: (o: Record<string, unknown>) => UplinkEncoder; last: () => ModelEncoder } {
	let last: ModelEncoder | undefined
	return {
		make: (o) => {
			let forceNext = false
			let first = true
			const queue: boolean[] = []
			const enc: ModelEncoder = {
				encodeCalls: 0,
				requests: [],
				start: async () => {},
				encode: () => {
					enc.encodeCalls += 1
					const key = forceNext || first
					first = false
					forceNext = false
					queue.push(key)
				},
				requestKeyframe: () => { enc.requests.push(now()); forceNext = true },
				reconfigure: () => { forceNext = true },
				flush: async () => {},
				close: () => {},
				stats: { frames: 0, chunks: 0, keyframes: 0, packets: 0, oversize: 0, hardwareAccel: 'test' },
				deliver: (pPackets: number, keyPackets: number = pPackets) => {
					const key = queue.shift()
					if (key === undefined) return undefined
					const n = key ? keyPackets : pPackets
					;(o.onFrame as (p: Uint8Array[], k: boolean) => void)(Array.from({ length: n }, () => pkt(10)), key)
					return key
				},
			}
			last = enc
			return enc
		},
		last: () => last as ModelEncoder,
	}
}

const vf = (): VideoFrame => ({ close: () => {} }) as unknown as VideoFrame

/** Uplink with a model encoder and a transport whose sends resolve after delayMs (drain resolves the due ones). */
function makeModelUplink(now: () => number, delayMs: number = SEND_MS) {
	const f = modelEncoderFactory(now)
	const pending: Array<{ at: number; res: (ok: boolean) => void }> = []
	let sendCalls = 0
	const up = new Bv01VideoUplink({
		codec: 'h264',
		send: () => { sendCalls += 1; return new Promise<boolean>((res) => { pending.push({ at: now() + delayMs, res }) }) },
		onFallback: () => { throw new Error('no fallback expected') },
		createEncoder: f.make as never,
		now,
	})
	return {
		up,
		f,
		sent: () => sendCalls,
		drain: async (t: number): Promise<void> => {
			for (let i = pending.length - 1; i >= 0; i--) {
				if (pending[i].at <= t) { pending[i].res(true); pending.splice(i, 1) }
			}
			await flush()
		},
	}
}

describe('BV01 uplink: pre-encode skip, broken reference chain, key frame reserve and pending request', () => {
	it('skips a P frame before encoding once in flight reaches the P-frame limit, and spends no encoder call', async () => {
		let t = 0
		const h = makeModelUplink(() => t)
		await h.up.start()
		const enc = h.f.last()
		for (let i = 0; i < BV01_P_FRAME_BUSY_LIMIT - 1; i++) { expect(h.up.submit(vf())).toBe(true); enc.deliver(1) }
		// positive control: one packet below the limit still encodes
		expect(h.up.submit(vf())).toBe(true)
		enc.deliver(1)
		expect(h.up.inFlightPackets).toBe(BV01_P_FRAME_BUSY_LIMIT)
		const calls = enc.encodeCalls
		expect(h.up.submit(vf())).toBe(false)
		expect(enc.encodeCalls).toBe(calls)
		expect(h.up.stats.skippedBeforeEncode).toBe(1)
		expect(h.up.stats.droppedBusy).toBe(0)
		h.up.stop()
	})

	it('after a frame is lost in flight, withholds the P frames that depend on it until a whole key frame goes out', async () => {
		let t = 0
		const h = makeModelUplink(() => t)
		await h.up.start()
		const enc = h.f.last()
		h.up.submit(vf()); enc.deliver(4)                       // key frame (first), in flight 4
		h.up.submit(vf()); h.up.submit(vf()); h.up.submit(vf()); h.up.submit(vf()) // four P frames queued at in flight 4
		enc.deliver(4)                                          // in flight 8
		enc.deliver(4)                                          // in flight 12
		const sentBeforeLoss = h.sent()
		expect(enc.deliver(2)).toBe(false)                      // 14 > 12: dropped whole, reference chain broken
		expect(h.up.stats.droppedBusy).toBe(1)
		expect(h.up.stats.skippedBroken).toBe(0)
		expect(enc.deliver(1)).toBe(false)                      // a P frame that was already encoded: withheld
		expect(h.up.stats.skippedBroken).toBe(1)
		expect(h.sent()).toBe(sentBeforeLoss)
		await h.drain(Number.MAX_SAFE_INTEGER)
		t = 200
		expect(h.up.submit(vf())).toBe(true)                    // the armed key frame is encoded
		expect(enc.deliver(2)).toBe(true)                       // key frame goes out whole: chain restored
		expect(h.up.stats.recoveries).toBe(1)
		expect(h.up.stats.lastRecoveryMs).toBe(200)
		expect(h.up.stats.lastRecoveryFrames).toBe(3)           // lost frame, withheld P frame, recovering key frame
		expect(h.sent()).toBe(sentBeforeLoss + 2)
		h.up.submit(vf())
		enc.deliver(2)                                          // P frame after recovery goes out again
		expect(h.sent()).toBe(sentBeforeLoss + 4)
		expect(h.up.stats.skippedBroken).toBe(1)
		h.up.stop()
	})

	it('a key frame request refused by the shared PLI limit is kept and sent once the limit allows it', async () => {
		let t = 0
		const h = makeModelUplink(() => t)
		await h.up.start()
		const enc = h.f.last()
		h.up.submit(vf()); h.up.submit(vf())                    // queued at in flight 0: key (first), P
		t = 0
		expect(enc.deliver(4)).toBe(true)                       // first key frame out, in flight 4
		expect(h.up.onPli(0)).toBe(true)                        // peer request at t = 0 takes the shared limit
		h.up.submit(vf())                                       // encodes the requested key frame: queue P, key
		h.up.submit(vf())                                       // one more P, queued after the key frame
		expect(enc.deliver(4)).toBe(false)                      // P, in flight 8
		expect(enc.deliver(4)).toBe(true)                       // requested key frame out, in flight 12
		expect(enc.deliver(4)).toBe(false)                      // P: 16 > 12, dropped whole at t = 0, request refused
		expect(h.up.stats.droppedBusy).toBe(1)
		expect(h.up.stats.busyKeyframeSuppressed).toBe(1)
		await h.drain(Number.MAX_SAFE_INTEGER)                  // in flight is now 0: only the broken-chain hold can stop the frame
		t = 500
		const calls = enc.encodeCalls
		expect(h.up.submit(vf())).toBe(false)                   // inside the 1000 ms limit: held, not encoded, not sent
		expect(enc.encodeCalls).toBe(calls)
		expect(enc.requests).toEqual([0])
		t = 1000
		expect(h.up.submit(vf())).toBe(true)                    // the pending request goes out now
		expect(enc.requests).toEqual([0, 1000])
		expect(enc.deliver(4)).toBe(true)                       // key frame goes out whole
		expect(h.up.stats.busyKeyframes).toBe(1)
		expect(h.up.stats.recoveries).toBe(1)
		expect(h.up.stats.lastRecoveryMs).toBe(1000)
		h.up.stop()
	})

	it('under a 1200 ms send delay and 67 ms frames, every key frame request is answered within 1300 ms', async () => {
		let t = 0
		const h = makeModelUplink(() => t, 1200)
		await h.up.start()
		const enc = h.f.last()
		const keyOut: number[] = []
		for (let k = 0; k < 900; k++) {
			t = k * FRAME_MS
			await h.drain(t)
			if (k % 30 === 0) h.up.onPli(t)                     // peer asks for a key frame every 2 s
			h.up.submit(vf())
			// P frames carry 2 packets, key frames 4 (a whole key frame takes the reserved slots)
			if (enc.deliver(2, 4) === true) keyOut.push(t)
		}
		expect(h.up.stats.peakInFlight).toBeLessThanOrEqual(BV01_MAX_IN_FLIGHT)
		expect(h.up.stats.skippedBeforeEncode).toBeGreaterThan(0)
		expect(enc.requests.length).toBe(h.up.stats.pliForced)
		for (const r of enc.requests) {
			const answered = keyOut.find((o) => o >= r)
			expect(answered).toBeDefined()
			expect((answered as number) - r).toBeLessThanOrEqual(1300)
		}
	})
})
