// r8 item 3: session-layer wire trace of a web caller (real send path: page BPCM -> pre-negotiation BPCM -> caps
// from the peer -> frame-boundary switch -> 100 BOPU -> 2 s silence with page heartbeats -> 100 BOPU).
// Every sealed literal is recorded at the transport boundary (sendTo) and decrypted again with the sender's fixture
// key to read the plaintext header, so the trace fields are checked, not assumed.
// Environment (required, no default path): BEAMIO_VOICE_R8_OUT_DIR = existing directory the trace files are written to.
// BEAMIO_VOICE_R8_FIXTURE is also required (the harness).
import { writeFileSync } from 'node:fs'
import { loadOpusCodecModule } from '../src/opus/opusCodec.ts'
import {
	BASE_MS, CALLER, CALLEE, CALLER_MEDIA, CALLEE_CAPS, CALL_ID, SESSION_ID, bpcmBytes, capsJson, clock, deliver,
	flush, makeSession, openSent, pageSendBpcm, pcm60, requireR8Env, runTo, sealPeer, silentBpcm,
} from './voiceV4SessionR8Harness.ts'

const OUT = requireR8Env('BEAMIO_VOICE_R8_OUT_DIR')
const M = await loadOpusCodecModule()
const s = makeSession('caller')
const t0 = BASE_MS

// Opt-in and module load happen before activation (order B: the burst starts at activation).
s.markOptIn()
s.onOpusModuleLoaded(M)
await runTo(t0)
s.markActive()
await runTo(t0)

// Pre-negotiation: ten page BPCM frames (960 samples = 1928 bytes), 60 ms apart.
for (let k = 0; k < 10; k++) {
	await runTo(t0 + 60 * k)
	await pageSendBpcm(s, bpcmBytes(960, k))
}

// The callee's caps arrive at t0 + 600 ms (its own sealed frame on the callee channel, peer side).
await runTo(t0 + 600)
const capsAt = t0 + 600
await deliver(s, 'voice', (await sealPeer('callee', 2, capsJson('callee', ['opus', 'bpcm'], capsAt), capsAt, 0)).blob)
const capsAccepted = s.mediaStats.capsAccepted

// Negotiated: frame-boundary switch to BOPU, then 100 frames (page pulls 60 ms of PCM per frame).
const t1 = t0 + 660
for (let k = 0; k < 100; k++) {
	await runTo(t1 + 60 * k)
	await s.pcmFrame({ callId: CALL_ID, pcm: pcm60(k) })
}
// Silence: no page PCM for 2 s; the page's mute heartbeat is one 10-byte silent BPCM per second.
const tS = t1 + 60 * 100
await runTo(tS + 1000)
await pageSendBpcm(s, silentBpcm(1))
await runTo(tS + 2000)
await pageSendBpcm(s, silentBpcm(1))
// 100 more BOPU frames after the silence (the next frame is due at tS + 2000 on the page clock).
const t2 = tS + 2000
for (let k = 0; k < 100; k++) {
	await runTo(t2 + 60 * k)
	await s.pcmFrame({ callId: CALL_ID, pcm: pcm60(100 + k) })
}
await runTo(t2 + 60 * 100 + 1000)

// Decrypt every recorded literal with the caller's fixture key: plaintext header, seq, captureMs and payload.
const rows: Record<string, unknown>[] = []
const plainHeaders: { seq: number; kind: number; role: number; flag3: number; captureMs: number; data: Uint8Array }[] = []
for (let i = 0; i < s.sends.length; i++) {
	const rec = s.sends[i]
	const o = await openSent(rec.literal, 'caller')
	const data = o.data as Uint8Array
	const head4 = Buffer.from(data.slice(0, 4)).toString('latin1').replace(/[^ -~]/g, '.')
	const isBopu = data.length >= 6 && head4 === 'BOPU'
	plainHeaders.push({ seq: o.seq, kind: o.kind, role: o.role, flag3: o.header[3], captureMs: o.captureMs, data })
	rows.push({
		idx: i,
		from: 'caller',
		role: o.role,
		kind: o.kind,
		seq: o.seq,
		captureMs: o.captureMs,
		sendVnow: rec.vnow,
		payloadLen: data.length,
		payloadHead4: head4,
		bopuFlags: isBopu ? data[5] : -1,
		bopuFrameMs: isBopu ? data[6] : -1,
		plainByte3: o.header[3],
		plainByte4: o.header[4],
		sid: CALLER_MEDIA.sid,
		literalHex: Buffer.from(rec.literal).toString('hex'),
		literalLen: rec.literal.length,
		reachedHost: true,
		droppedOnWire: false,
		sameBytesAsIdx: -1,
	})
}
writeFileSync(`${OUT}/trace-web.jsonl`, rows.map((r) => JSON.stringify(r)).join('\n') + '\n')

// Checks on the recorded frames.
const seqOk = plainHeaders.every((h, i) => h.seq === i)
const byte3Zero = plainHeaders.every((h) => h.flag3 === 0)
const bopu = rows.filter((r) => r.payloadHead4 === 'BOPU')
const bpcm = rows.filter((r) => r.payloadHead4 === 'BPCM')
const caps = rows.filter((r) => r.kind === 2)
const bopuFlagsOk = bopu.every((r) => r.bopuFlags === 1)
const bopuFrameMsOk = bopu.every((r) => r.bopuFrameMs === 60)
const grid = bopu.every((r) => (r.captureMs as number) % 60 === 0)
const steps = bopu.slice(1).map((r, i) => (r.captureMs as number) - (bopu[i].captureMs as number))
const stepCounts: Record<string, number> = {}
for (const d of steps) stepCounts[String(d)] = (stepCounts[String(d)] ?? 0) + 1
const capsTimes = caps.map((r) => (r.sendVnow as number) - t0)
const preneg = bpcm.filter((r) => (r.payloadLen as number) === 1928).length
const hb = bpcm.filter((r) => (r.payloadLen as number) !== 1928).map((r) => r.payloadLen)
const summary = {
	rows: rows.length,
	bopu: bopu.length,
	bpcm: bpcm.length,
	bpcmLengths: [...new Set(bpcm.map((r) => r.payloadLen))],
	prenegBpcm1928: preneg,
	heartbeatLengths: hb,
	caps: caps.length,
	capsSendOffsetsFromActivationMs: capsTimes,
	seqEqualsIndex: seqOk,
	plainByte3AllZero: byte3Zero,
	bopuContainerFlagsAll01: bopuFlagsOk,
	bopuFrameMsAll60: bopuFrameMsOk,
	bopuCaptureMsMultipleOf60: grid,
	bopuCaptureStepsMs: stepCounts,
	peerCapsAccepted: capsAccepted,
	negotiatedAudioMode: s.audioMode,
	peerAudio: s.peerAudio,
	mediaStats: s.mediaStats,
}
writeFileSync(`${OUT}/trace-web-summary.json`, JSON.stringify(summary, null, 1))
console.log(JSON.stringify(summary, null, 1))
await flush()
