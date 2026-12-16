import assert from 'node:assert/strict'
import {
	BOPU_CONTAINER_MAX_PACKET_BYTES,
	BOPU_CONTAINER_MAX_WHOLE_BYTES,
	BOPU_PRODUCTION_MAX_PACKET_BYTES,
	decodeBopuV1,
	encodeBopuV1,
} from '../src/voice-opus-bopu.ts'

const pkt = (n: number, fill = 0xab) => new Uint8Array(n).fill(fill)
const hex = (u: Uint8Array) => Buffer.from(u).toString('hex')

// Exact byte layout for one 1-byte packet, 60 ms, flags 0.
const one = encodeBopuV1([pkt(1, 0xaa)])
assert.equal(hex(one), '424f505501003c01' + '80bb0000' + '0100' + 'aa')
assert.equal(one.length, 15)

// Round trip: 60 ms single frame, 20 ms x3 frames, FEC flag.
const r1 = decodeBopuV1(encodeBopuV1([pkt(150, 0x11)]))
assert.ok(r1.ok)
assert.equal(r1.frameMs, 60)
assert.equal(r1.packets[0].length, 150)
const r3 = decodeBopuV1(encodeBopuV1([pkt(100), pkt(101), pkt(102)], { frameMs: 20, flags: 1 }))
assert.ok(r3.ok)
assert.equal(r3.frameCount, 3)
assert.equal(r3.flags, 1)
assert.deepEqual(r3.packets.map((p) => p.length), [100, 101, 102])

// Container boundaries: 1 B and 1275 B accepted; 1276 B rejected.
assert.ok(decodeBopuV1(encodeBopuV1([pkt(1)])).ok)
assert.ok(decodeBopuV1(encodeBopuV1([pkt(BOPU_CONTAINER_MAX_PACKET_BYTES)])).ok)
assert.throws(() => encodeBopuV1([pkt(BOPU_CONTAINER_MAX_PACKET_BYTES + 1)]), /bopu_bad_packet_length/)
// Raw 1276-byte pktLen written by hand must be rejected by the decoder.
{
	const raw = new Uint8Array(12 + 2 + 1276)
	raw.set(encodeBopuV1([pkt(1)]).subarray(0, 12), 0)
	raw[7] = 1
	new DataView(raw.buffer).setUint16(12, 1276, true)
	const d = decodeBopuV1(raw)
	assert.deepEqual(d, { ok: false, reason: 'bad_packet_length', countIncrement: 0 })
}

// Whole packet: exactly 1500 accepted, 1501 rejected (whole-packet discard, no seq advance).
const whole1500 = encodeBopuV1([pkt(494), pkt(494), pkt(494)], { frameMs: 20 })
assert.equal(whole1500.length, 1500)
assert.ok(decodeBopuV1(whole1500).ok)
{
	const over = new Uint8Array(1501)
	over.set(whole1500, 0)
	assert.deepEqual(decodeBopuV1(over), { ok: false, reason: 'too_long', countIncrement: 0 })
}
// Three 1275-byte frames exceed 1500 as a whole and are refused at encode time.
assert.throws(() => encodeBopuV1([pkt(1275), pkt(1275), pkt(1275)], { frameMs: 20 }), /bopu_too_long/)

// Production layer: 200 accepted, 201 discarded with countIncrement 1.
assert.ok(decodeBopuV1(encodeBopuV1([pkt(BOPU_PRODUCTION_MAX_PACKET_BYTES)]), true).ok)
assert.deepEqual(
	decodeBopuV1(encodeBopuV1([pkt(BOPU_PRODUCTION_MAX_PACKET_BYTES + 1)]), true),
	{ ok: false, reason: 'production_packet_over_200', countIncrement: 1 },
)
// Production path sets flags bit0 (in-band FEC) on every packet; the container path leaves flags to the caller.
{
	const prod = encodeBopuV1([pkt(150, 0x11)], { production: true })
	assert.equal(prod[5] & 0x01, 0x01)
	const pd = decodeBopuV1(prod, true)
	assert.ok(pd.ok)
	if (pd.ok) assert.equal(pd.flags & 0x01, 0x01)
	assert.equal(encodeBopuV1([pkt(150)])[5], 0x00)
}
// The container layer alone still accepts 201 B.
assert.ok(decodeBopuV1(encodeBopuV1([pkt(201)]), false).ok)
assert.throws(() => encodeBopuV1([pkt(201)], { production: true }), /bopu_production_packet_over_200/)

// Malformed headers and payloads: each case rejects the whole packet.
const good = encodeBopuV1([pkt(10)])
const mutate = (fn: (b: Uint8Array) => void, len = good.length) => {
	const b = new Uint8Array(len)
	b.set(good.subarray(0, Math.min(len, good.length)))
	fn(b)
	return b
}
const cases: Array<[string, Uint8Array, string]> = [
	['too_short', good.subarray(0, 11), 'too_short'],
	['bad_magic', mutate((b) => (b[0] = 0x58)), 'bad_magic'],
	['bad_version', mutate((b) => (b[4] = 2)), 'bad_version'],
	['reserved_flags', mutate((b) => (b[5] = 0x02)), 'reserved_flags'],
	['bad_frame_ms', mutate((b) => (b[6] = 30)), 'bad_frame_ms'],
	['frame_count_0', mutate((b) => (b[7] = 0)), 'bad_frame_count'],
	['frame_count_4', mutate((b) => (b[7] = 4)), 'bad_frame_count'],
	['frame_budget', mutate((b) => ((b[6] = 60), (b[7] = 2))), 'frame_budget'],
	['bad_sample_rate', mutate((b) => new DataView(b.buffer).setUint32(8, 44100, true)), 'bad_sample_rate'],
	['zero_packet_length', mutate((b) => new DataView(b.buffer).setUint16(12, 0, true)), 'bad_packet_length'],
	['truncated_payload', good.subarray(0, good.length - 1), 'truncated'],
	['trailing_bytes', (() => { const b = new Uint8Array(good.length + 1); b.set(good); return b })(), 'trailing_bytes'],
]
for (const [name, buf, reason] of cases) {
	const d = decodeBopuV1(buf)
	assert.equal(d.ok, false, name)
	if (!d.ok) assert.equal(d.reason, reason, name)
}

// Negative control target: the 1275 cap must be enforced at container level, not at 200.
assert.equal(BOPU_CONTAINER_MAX_WHOLE_BYTES, 1500)
console.log('voice opus bopu container tests passed')
