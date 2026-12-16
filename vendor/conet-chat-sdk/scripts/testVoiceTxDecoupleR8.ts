// r8 item 1: receive is not tied to the local send mode (addendum-rx-tx-decouple). Callee-role session receives the
// caller's frames through the real receive path; the caps gate is exercised first (C0).
import assert from 'node:assert/strict'
import { loadOpusCodecModule } from '../src/opus/opusCodec.ts'
import { VoiceAudioPath } from '../src/opus/voiceAudioPath.ts'
import { sealVoiceV4Chunk } from '../src/voice-v4-media.ts'
import {
	CALL_ID, clock, deliver, emittedPlain, flush, makeSession, openSent, pageSendBpcm, pcm60, runTo,
	sealPeer, silentBpcm, bpcmBytes, capsJson, UI_KEY,
} from './voiceV4SessionR8Harness.ts'
import { isBopuMagic } from '../src/opus/voiceAudioPath.ts'
import { base64ToBytes } from '../src/voice-channel-v2.ts'

const M = await loadOpusCodecModule()
const results: string[] = []
const check = async (name: string, fn: () => Promise<void>) => {
	try {
		await fn()
		results.push(`PASS ${name}`)
	} catch (ex) {
		results.push(`FAIL ${name}: ${(ex as Error).message.split('\n')[0]}`)
	}
}

/** Peer side (caller) BOPU encoder and sequence counter. */
const peer = () => {
	const enc = new VoiceAudioPath(M, 20000)
	let seq = 0
	return {
		async bopu(k: number, nowMs: number, q?: number) {
			const { tick, bytes } = enc.encode(pcm60(k), 48000, nowMs)
			const { blob } = await sealPeer('caller', 0, bytes, tick, q ?? seq++)
			return { blob, tick }
		},
		async bpcm(n: number, nowMs: number, q?: number) {
			const { blob } = await sealPeer('caller', 0, bpcmBytes(960, n), nowMs, q ?? seq++)
			return { blob }
		},
		async silence(samples: number, nowMs: number, q?: number) {
			const { blob } = await sealPeer('caller', 0, silentBpcm(samples), nowMs, q ?? seq++)
			return { blob }
		},
		async heartbeat(nowMs: number) {
			const { blob } = await sealPeer('caller', 0, silentBpcm(1), nowMs, seq++)
			return { blob }
		},
		async caps(audio: string[], nowMs: number) {
			const { blob } = await sealPeer('caller', 2, capsJson('caller', audio, nowMs), nowMs, seq++)
			return { blob }
		},
	}
}

/** Local callee with local Opus ready (opt-in and module loaded), optionally active. */
async function localOpus(active: boolean) {
	const s = makeSession('callee')
	s.markOptIn()
	s.onOpusModuleLoaded(M)
	s.active = active
	return s
}

/** Pulls every 20 ms from `from` to `to`; returns the frames pulled (source-checked per pull). */
function pullRange(s: any, from: number, to: number) {
	const out: Int16Array[] = []
	const sources: string[] = []
	for (let t = from; t <= to; t += 20) {
		const pcm = s.pullPcm(CALL_ID, t)
		sources.push(String(s.playSource))
		if (pcm) out.push(pcm)
	}
	return { out, sources }
}

// C0: the caps gate accepts the peer's caps carrying the call sessionId.
await check('C0 peer caps (sessionId = call session) pass the caps gate and select opus', async () => {
	const s = makeSession('callee')
	const p = peer()
	const { blob } = await p.caps(['opus', 'bpcm'], clock.t)
	await deliver(s, 'voice', (await sealPeer('caller', 2, capsJson('caller', ['opus', 'bpcm'], clock.t), clock.t, 9999)).blob)
	void blob
	assert.equal(s.mediaStats.capsRejected, 0, `caps rejected (${s.mediaStats.capsRejected})`)
	assert.equal(s.mediaStats.capsAccepted, 1, 'caps accepted once')
})

// T1: peer switched first. Local has announced opus (opt-in, module) but has not yet received the peer's caps.
await check('T1 peer switched first: local announced opus, still sends BPCM; 20 BOPU frames all accepted and played', async () => {
	const s = await localOpus(true)
	assert.equal(s.audioMode, 'bpcm', 'local still sends BPCM (no peer caps yet)')
	assert.ok(s.audioPath, 'receive side exists while local Opus is ready')
	const p = peer()
	const t0 = clock.t
	const out: Int16Array[] = []
	for (let k = 0; k < 20; k++) {
		clock.t = t0 + 60 * k
		const { blob } = await p.bopu(k, t0 + 60 * k)
		await deliver(s, 'voice', blob)
		out.push(...pullRange(s, t0 + 60 * k, t0 + 60 * (k + 1)).out)
	}
	out.push(...pullRange(s, t0 + 60 * 20, t0 + 60 * 20 + 3000).out)
	assert.equal(s.mediaStats.bopuRx, 20, 'BOPU accepted')
	assert.equal(s.mediaStats.bopuNoPath, 0, 'no BOPU dropped for lack of path')
	assert.equal(s.audioPath.stats.dropped, 0, 'no audio dropped')
	assert.equal(out.length, 20, 'all 20 frames played')
})

// T2: local switched first. Local sends BOPU (negotiated); peer sends BPCM audio; all BPCM reaches the page.
await check('T2 local switched first: local sends BOPU; 20 peer BPCM audio frames all reach the page', async () => {
	const s = await localOpus(true)
	const p = peer()
	await runTo(clock.t)
	await deliver(s, 'voice', (await p.caps(['opus', 'bpcm'], clock.t)).blob)
	assert.equal(s.audioMode, 'bopu', 'local negotiated BOPU sending')
	const beforeEvents = s.events.length
	const t0 = clock.t
	for (let n = 0; n < 20; n++) {
		clock.t = t0 + 60 * n
		await deliver(s, 'voice', (await p.bpcm(n, t0 + 60 * n)).blob)
		pullRange(s, t0 + 60 * n, t0 + 60 * (n + 1))
	}
	const emitted = s.events.slice(beforeEvents).filter((f: any) => f.type === 'voice_frame_v1')
	assert.equal(emitted.length, 20, 'every BPCM audio frame reached the page')
	let bpcmOk = 0
	for (const f of emitted) if (Buffer.from((await emittedPlain(f)).slice(0, 4)).toString('latin1') === 'BPCM') bpcmOk++
	assert.equal(bpcmOk, 20, 'page received BPCM payloads')
	assert.equal(s.mediaStats.heartbeats, 0, 'no heartbeat counted')
	assert.equal(s.playSource, 'bpcm', 'source moved to BPCM')
})


/** Steps a segment at 60 ms of sender time with 20 ms page pulls; returns frames pulled and the playSource samples. */
function step(s: any, from: number, frames: number, send: (k: number, t: number) => Promise<void>) {
	const out: Int16Array[] = []
	const sources = new Set<string>()
	return (async () => {
		for (let k = 0; k < frames; k++) {
			const t = from + 60 * k
			clock.t = t
			await send(k, t)
			const r = pullRange(s, t, t + 60)
			out.push(...r.out)
			for (const x of r.sources) sources.add(x)
		}
		return { out, sources, end: from + 60 * frames }
	})()
}

// T3: BPCM 20 -> BOPU 50 -> BPCM 20 -> BOPU 50 (one caller timeline); each segment plays, nothing crosses paths.
await check('T3 back-and-forth switching: every segment plays; no BOPU to the PCM path, no BPCM into Opus; switch loss reported', async () => {
	const s = await localOpus(true)
	const p = peer()
	await deliver(s, 'voice', (await p.caps(['opus', 'bpcm'], clock.t)).blob)
	assert.equal(s.audioMode, 'bopu')
	const t0 = clock.t
	const emittedAt = (from: number) => s.events.slice(from).filter((f: any) => f.type === 'voice_frame_v1').length
	let cursor = t0
	const eventsA = s.events.length
	await step(s, cursor, 20, async (k, t) => { await deliver(s, 'voice', (await p.bpcm(k, t)).blob) })
	cursor += 60 * 20
	const bpcmA = emittedAt(eventsA)
	assert.equal(bpcmA, 20, 'segment A: 20 BPCM frames reached the page')
	const eventsB = s.events.length
	const rxBefore = s.mediaStats.bopuRx
	const seg = await step(s, cursor, 50, async (k, t) => { const { blob } = await p.bopu(k, t); await deliver(s, 'voice', blob) })
	cursor = seg.end
	assert.equal(emittedAt(eventsB), 0, 'segment B: no BPCM reached the page while Opus is the source')
	assert.equal(s.mediaStats.bopuRx - rxBefore, 50, 'segment B: 50 BOPU frames accepted')
	const pulledB = seg.out.length
	// Frames still buffered in the Opus queue at the switch: accepted minus handed out (no drops in this segment).
	const pendingAtSwitchB = s.audioPath.stats.received - s.audioPath.stats.decoded - s.audioPath.stats.plcUsed - s.audioPath.stats.fecUsed
	const eventsC = s.events.length
	await step(s, cursor, 20, async (k, t) => { await deliver(s, 'voice', (await p.bpcm(100 + k, t)).blob) })
	cursor += 60 * 20
	const bpcmC = emittedAt(eventsC)
	assert.equal(bpcmC, 20, 'segment C: 20 BPCM frames reached the page after the switch')
	const eventsD = s.events.length
	const seg2 = await step(s, cursor, 50, async (k, t) => { const { blob } = await p.bopu(100 + k, t); await deliver(s, 'voice', blob) })
	cursor = seg2.end
	assert.equal(emittedAt(eventsD), 0, 'segment D: no BPCM reached the page while Opus is the source')
	// Caps JSON is also emitted as a control voice_frame_v1 (existing behaviour, starts with '{'); audio must be BPCM only.
	for (const f of s.events) {
		if (f.type !== 'voice_frame_v1') continue
		const head = Buffer.from((await emittedPlain(f)).slice(0, 4)).toString('latin1')
		if (head[0] !== '{') assert.equal(head, 'BPCM', 'page only ever gets BPCM audio payloads')
	}
	const lossB_ms = pendingAtSwitchB * 60
	// Addendum-2 (replaces the 120 ms line): the old path loses what it had buffered (Opus cap 480 ms); the new path loses nothing.
	const restD = pullRange(s, cursor, cursor + 1500).out.length
	console.log(`T3 measure: segment B pulled ${pulledB}, buffered at switch ${pendingAtSwitchB} (${lossB_ms} ms, cap 480 ms), segment D total ${seg2.out.length + restD}`)
	assert.ok(lossB_ms <= 480, `audio lost at the Opus-to-BPCM switch: ${lossB_ms} ms (limit 480 ms)`)
	assert.equal(seg2.out.length + restD, 50, 'segment D: all 50 Opus frames after the switch to Opus played')
})

// T4: Opus source with silence heartbeats: heartbeats only count liveness; the source stays Opus throughout.
const spyClear = (s: any) => {
	const box = { clears: 0 }
	const orig = s.audioPath.clear.bind(s.audioPath)
	s.audioPath.clear = () => { box.clears += 1; orig() }
	return box
}
const voiceFrames = (s: any) => s.events.filter((f: any) => f.type === 'voice_frame_v1').length

// T4 (addendum-heartbeat-shape-r2): the silence heartbeat is recognised by one rule on all three ends: the page's
// 10-byte frame (1 sample), Android's 328-byte frame (160 samples) and iOS's 648-byte frame (320 samples).
// During an Opus source each heartbeat only counts liveness: not played, no concealment, no source change, no clear.
const t4Run = (name: string, shapes: number[], secs: number) => check(name, async () => {
	const s = await localOpus(true)
	const p = peer()
	await deliver(s, 'voice', (await p.caps(['opus', 'bpcm'], clock.t)).blob)
	let cursor = clock.t
	const first = await step(s, cursor, 50, async (k, t) => { const { blob } = await p.bopu(k, t); await deliver(s, 'voice', blob) })
	cursor = first.end
	const box = spyClear(s)
	const eventsSilence = s.events.length
	const liveBefore = s.lastRxAt
	const sources = new Set<string>()
	for (let sec = 0; sec < secs; sec++) {
		for (let ms = 0; ms < 1000; ms += 20) {
			if (ms === 0) {
				const t = cursor + sec * 1000
				clock.t = t
				await deliver(s, 'voice', (await p.silence(shapes[sec % shapes.length], t)).blob)
			}
			const pcm = s.pullPcm(CALL_ID, cursor + sec * 1000 + ms)
			if (pcm) sources.add('pulled-in-silence')
			sources.add(String(s.playSource))
		}
	}
	cursor += secs * 1000
	assert.equal(s.mediaStats.heartbeats, secs, `${secs} heartbeats counted`)
	assert.equal(s.mediaStats.heartbeatsWhileOpus, secs, 'each skipped as playout while Opus is the source')
	assert.equal(s.events.length, eventsSilence, 'no heartbeat reached the page')
	assert.deepEqual([...sources].filter((x) => x !== 'pulled-in-silence'), ['opus'], 'source stayed Opus throughout the silence')
	assert.equal(box.clears, 0, 'Opus buffer not cleared by the heartbeats')
	assert.ok(s.lastRxAt > liveBefore, 'heartbeats counted as liveness')
	const second = await step(s, cursor, 50, async (k, t) => { const { blob } = await p.bopu(50 + k, t); await deliver(s, 'voice', blob) })
	const drained = pullRange(s, second.end, second.end + 1500).out
	assert.equal(second.out.length + drained.length, 50, 'the 50 frames after the silence all played (after the playout drains)')
	assert.ok((s.audioPath.stats.plcUsed * 60) <= 120, `PLC ${s.audioPath.stats.plcUsed * 60} ms`)
	assert.equal(s.audioPath.stats.dropped, 0, 'no audio dropped')
})
await t4Run('T4 heartbeat shape 10 bytes (page): source stays Opus, not played, PLC <= 120 ms, last 50 played', [1], 2)
await t4Run('T4 heartbeat shape 328 bytes (Android): source stays Opus, not played, PLC <= 120 ms, last 50 played', [160], 2)
await t4Run('T4 heartbeat shape 648 bytes (iOS): source stays Opus, not played, PLC <= 120 ms, last 50 played', [320], 2)
await t4Run('T4 mixed shapes 10/328/648 during an Opus source: source unchanged, Opus buffer not cleared, counts match', [1, 160, 320], 6)

// T4b (boundary): a 650-byte all-zero BPCM frame (321 samples) is not a heartbeat; it is audio and switches the source.
await check('T4b boundary: 650-byte all-zero BPCM frame is audio (source switches to bpcm), not a heartbeat', async () => {
	const s = await localOpus(true)
	const p = peer()
	await deliver(s, 'voice', (await p.caps(['opus', 'bpcm'], clock.t)).blob)
	let cursor = clock.t
	const first = await step(s, cursor, 50, async (k, t) => { const { blob } = await p.bopu(k, t); await deliver(s, 'voice', blob) })
	cursor = first.end
	const hbBefore = s.mediaStats.heartbeats
	const voiceBefore = voiceFrames(s)
	clock.t = cursor
	await deliver(s, 'voice', (await p.silence(321, cursor)).blob)
	assert.equal(s.mediaStats.heartbeats - hbBefore, 0, '650-byte frame not counted as a heartbeat')
	assert.equal(s.playSource, 'bpcm', 'the 650-byte BPCM audio frame set the source to bpcm')
	assert.equal(voiceFrames(s) - voiceBefore, 1, 'the 650-byte frame reached the page as audio')
})

// T5: local Opus not available (not opted in): BOPU is dropped and counted, nothing throws, BPCM still plays.
await check('T5 local Opus unavailable: BOPU dropped and counted, no crash; BPCM plays', async () => {
	const s = makeSession('callee')
	s.active = true
	const p = peer()
	for (let k = 0; k < 20; k++) {
		const { blob } = await p.bopu(k, clock.t + 60 * k)
		await deliver(s, 'voice', blob)
	}
	assert.equal(s.mediaStats.bopuNoPath, 20, 'BOPU counted as no path')
	assert.equal(s.mediaStats.rxDecryptFail, 0, 'nothing failed to unseal')
	const ev = s.events.length
	for (let n = 0; n < 20; n++) await deliver(s, 'voice', (await p.bpcm(n, clock.t)).blob)
	assert.equal(s.events.filter((f: any) => f.type === 'voice_frame_v1').length, 20, 'BPCM reached the page')
	void ev
})


// T6 (addendum-2): switch-point reordering. A late frame of the other kind with a lower seq is dropped and counted;
// the source does not change; the Opus buffer is not cleared; the frames of the new path all play.
await check('T6a switch-point reordering BPCM->BOPU (BPCM 1-19, BOPU 21-30, late BPCM 20, BOPU 31-60): late frame dropped and counted, source stays opus, Opus buffer not cleared, BOPU 21-60 all play', async () => {
	const s = await localOpus(true)
	const p = peer()
	await deliver(s, 'voice', (await p.caps(['opus', 'bpcm'], clock.t)).blob)
	let t = clock.t
	const base = voiceFrames(s)
	// seq 20 is the late frame, so it is withheld here (a seq delivered earlier would be a replay, not a late frame).
	for (let q = 1; q <= 19; q++) { clock.t = t; await deliver(s, 'voice', (await p.bpcm(q, t, q)).blob); t += 60 }
	assert.equal(voiceFrames(s) - base, 19, 'BPCM 1-19 reached the page on arrival')
	assert.equal(s.playSource, 'bpcm', 'source bpcm after BPCM 1-20')
	const box = spyClear(s)
	let opusOut = 0
	for (let q = 21; q <= 30; q++) {
		clock.t = t
		const { blob } = await p.bopu(q, t, q)
		await deliver(s, 'voice', blob)
		opusOut += pullRange(s, t, t + 60).out.length
		t += 60
	}
	assert.equal(s.playSource, 'opus', 'source opus after BOPU 21 (highest seq)')
	const dropBefore = s.mediaStats.sourceLateDrop
	const framesBefore = voiceFrames(s)
	clock.t = t
	await deliver(s, 'voice', (await p.bpcm(20, t, 20)).blob)
	assert.equal(s.mediaStats.sourceLateDrop - dropBefore, 1, 'late BPCM seq 20 dropped and counted')
	assert.equal(s.playSource, 'opus', 'late BPCM did not change the source')
	assert.equal(voiceFrames(s), framesBefore, 'late BPCM not handed to the page')
	assert.equal(box.clears, 0, 'Opus buffer not cleared by the late frame')
	t += 60
	for (let q = 31; q <= 60; q++) {
		clock.t = t
		const { blob } = await p.bopu(q, t, q)
		await deliver(s, 'voice', blob)
		opusOut += pullRange(s, t, t + 60).out.length
		t += 60
	}
	const drained = pullRange(s, t, t + 2000).out.length
	assert.equal(opusOut + drained, 40, 'BOPU 21-60 all played (40 frames)')
	assert.equal(box.clears, 0, 'Opus buffer never cleared in this run')
})

await check('T6b switch-point reordering BOPU->BPCM (BOPU 1-19, BPCM 21-30, late BOPU 20, BPCM 31-60): late frame dropped and counted, source stays bpcm, page gets BPCM 21-60 in full', async () => {
	const s = await localOpus(true)
	const p = peer()
	await deliver(s, 'voice', (await p.caps(['opus', 'bpcm'], clock.t)).blob)
	let t = clock.t
	// seq 20 is the late frame, withheld here.
	for (let q = 1; q <= 19; q++) {
		clock.t = t
		const { blob } = await p.bopu(q, t, q)
		await deliver(s, 'voice', blob)
		pullRange(s, t, t + 60)
		t += 60
	}
	assert.equal(s.playSource, 'opus', 'source opus after BOPU 1-19')
	const box = spyClear(s)
	const base = voiceFrames(s)
	for (let q = 21; q <= 30; q++) {
		clock.t = t
		await deliver(s, 'voice', (await p.bpcm(q, t, q)).blob)
		t += 60
	}
	assert.equal(s.playSource, 'bpcm', 'source bpcm after BPCM 21')
	assert.equal(box.clears, 1, 'Opus buffer cleared once at the switch to BPCM')
	const dropBefore = s.mediaStats.sourceLateDrop
	const bopuBefore = s.mediaStats.bopuRx
	clock.t = t
	const { blob: late } = await p.bopu(20, t, 20)
	await deliver(s, 'voice', late)
	assert.equal(s.mediaStats.sourceLateDrop - dropBefore, 1, 'late BOPU seq 20 dropped and counted')
	assert.equal(s.mediaStats.bopuRx, bopuBefore, 'late BOPU not ingested into the Opus buffer')
	assert.equal(s.playSource, 'bpcm', 'late BOPU did not change the source')
	t += 60
	for (let q = 31; q <= 60; q++) {
		clock.t = t
		await deliver(s, 'voice', (await p.bpcm(q, t, q)).blob)
		t += 60
	}
	assert.equal(voiceFrames(s) - base, 40, 'BPCM 21-60 all reached the page (40 frames)')
	assert.equal(box.clears, 1, 'no further clear from the late frame')
})

results.length && console.log(results.join('\n'))
const failed = results.filter((x) => x.startsWith('FAIL')).length
console.log(`voice tx decouple r8: ${results.length - failed} passed, ${failed} failed`)
if (failed) process.exitCode = 1
