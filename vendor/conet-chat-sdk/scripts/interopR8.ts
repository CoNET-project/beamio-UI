// r8 item 4: a callee session receives the caller frames of the iOS and Android traces through the real receive path
// (unseal -> route -> receive buffer -> page playout pulls). Two runs per trace: clean, and every 10th BOPU frame
// (0-based BOPU sequence number % 10 == 0) dropped on the wire.
// Environment (required, no default path): BEAMIO_VOICE_R8_TRACE_DIR = the wire/r2 directory holding
// ios/host-p1p2/trace-ios.jsonl and android/trace-android.jsonl. BEAMIO_VOICE_R8_FIXTURE is also required (the harness).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { loadOpusCodecModule } from '../src/opus/opusCodec.ts'
import {
	CALL_ID, CALLER_MEDIA, CAPS_ONLY, clock, deliver, flush, makeSession, requireR8Env, runTo,
} from './voiceV4SessionR8Harness.ts'
import { base64ToBytes } from '../src/voice-channel-v2.ts'

const M = await loadOpusCodecModule()
const TRACE_DIR = requireR8Env('BEAMIO_VOICE_R8_TRACE_DIR')
const TRACES = [
	{ name: 'ios', file: join(TRACE_DIR, 'ios', 'host-p1p2', 'trace-ios.jsonl') },
	{ name: 'android', file: join(TRACE_DIR, 'android', 'trace-android.jsonl') },
]

type Row = { sendVnow: number; kind: number; literalHex?: string; from?: string; sid?: string; payloadLen?: number; decodeFailed?: boolean; bopuFlags?: number }

async function run(name: string, file: string, loss: boolean) {
	const rows: Row[] = readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
	const usable = rows.filter((r) => r.literalHex && r.from === 'caller')
	const noKey = rows.filter((r) => !r.literalHex || r.decodeFailed).length
	usable.sort((a, b) => a.sendVnow - b.sendVnow)
	const s = makeSession('callee')
	s.markOptIn()
	s.onOpusModuleLoaded(M)
	s.active = true
	const failByKind: Record<string, number> = {}
	const deliveredByKind: Record<string, number> = {}
	let bopuIdx = 0
	let lost = 0
	let pulled = 0
	let voiced = 0
	const pullTo = (t: number) => {
		for (let q = lastPull + 20; q <= t; q += 20) {
			clock.t = q
			const pcm = s.pullPcm(CALL_ID, q)
			if (pcm) { pulled++; if (pcm.some((x: number) => x !== 0)) voiced++ }
		}
		if (t > lastPull) lastPull = t
	}
	let lastPull = usable[0].sendVnow - 1
	const sid = (r: Row) => r.sid ?? CALLER_MEDIA.sid
	for (const r of usable) {
		pullTo(r.sendVnow)
		clock.t = r.sendVnow
		const blob = new Uint8Array(Buffer.from(r.literalHex!.slice(72), 'hex'))
		const kindKey = `k${r.kind}`
		const isBopu = r.kind === 0 && r.literalHex && (r.bopuFlags ?? -1) >= 0
		if (isBopu) {
			const n = bopuIdx++
			if (loss && n % 10 === 0) { lost++; continue }
		}
		const which: 'voice' | 'video' = sid(r) === CAPS_ONLY.sid ? 'video' : 'voice'
		const before = s.mediaStats.rxDecryptFail
		await deliver(s, which, blob)
		const d = s.mediaStats.rxDecryptFail - before
		failByKind[kindKey] = (failByKind[kindKey] ?? 0) + d
		deliveredByKind[kindKey] = (deliveredByKind[kindKey] ?? 0) + 1
		lastPull = Math.max(lastPull, r.sendVnow)
	}
	pullTo(usable[usable.length - 1].sendVnow + 2000)
	await flush()
	const q = s.audioPath?.stats ?? {}
	return {
		trace: name,
		loss: loss ? 'every 10th BOPU dropped' : 'clean',
		callerFrames: usable.length,
		noKeyRowsNotCounted: noKey,
		bopuOnWire: bopuIdx,
		bopuDroppedByTest: lost,
		unsealFailByKind: failByKind,
		deliveredByKind,
		capsAccepted: s.mediaStats.capsAccepted,
		capsRejected: s.mediaStats.capsRejected,
		peerAudio: s.peerAudio,
		localMode: s.audioMode,
		bopuAccepted: s.mediaStats.bopuRx,
		bopuRejected: s.mediaStats.bopuRejected,
		bopuNoPath: s.mediaStats.bopuNoPath,
		dropped: q.dropped,
		fec: q.fecUsed,
		plc: q.plcUsed,
		resets: q.resets,
		overflow: q.overflow,
		pulledFrames: pulled,
		voicedFrames: voiced,
		heartbeats: s.mediaStats.heartbeats,
		plcMs: (q.plcUsed ?? 0) * 60,
	}
}

const out: unknown[] = []
for (const t of TRACES) {
	for (const loss of [false, true]) {
		const r = await run(t.name, t.file, loss)
		out.push(r)
		console.log(JSON.stringify(r))
	}
}
void runTo
void base64ToBytes
console.log(JSON.stringify(out.length))
