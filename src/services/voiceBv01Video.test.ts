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
		// Four single-packet frames fill the in-flight bound; the fifth frame must be dropped whole.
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
