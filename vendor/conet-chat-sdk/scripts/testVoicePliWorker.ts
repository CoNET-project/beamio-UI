// r3 Worker PLI control (CONTRACT-V4 media controls, D5): voice_video_pli_v1 through a real VoiceV4Session prototype.
// Outbound: the page sends callId only; the Worker builds from (local EOA) and at, and seals it as a kind=2 control.
// Inbound: kind=2 PLI passes only after active, with callId/sessionId 32-bit lowercase hex, this call, from = peer, at in the §8 window.
// Each check runs on its own; a failing check is printed as RED <name> and the run exits 1 (negative control uses this).
// Environment: BEAMIO_VOICE_R8_FIXTURE (see the header of voiceV4SessionR8Harness.ts). Vectors: BEAMIO_VOICE_V4_VECTOR_DIR or the repo fixture.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import {
	CALL_ID, CALLEE, CALLER, SESSION_ID, UI_KEY, clock, deliver, emittedPlain, makeSession, openSent, sealPeer,
} from './voiceV4SessionR8Harness.ts'
import { aesEncryptV1 } from '../src/voice-channel-v2.ts'
import { gateVideoPliV1 } from '../src/voice-media-caps.ts'

const dir = process.env.BEAMIO_VOICE_V4_VECTOR_DIR
	?? resolve(new URL('.', import.meta.url).pathname, '../../../src/services/__fixtures__/voice-v4/vectors/media')

const red: string[] = []
let pass = 0
const check = async (name: string, fn: () => Promise<void>) => {
	try { await fn(); pass += 1; console.log(`PASS ${name}`) } catch (ex) { red.push(name); console.log(`RED ${name}\n  ${(ex as Error).message.split('\n').slice(0, 3).join('\n  ')}`) }
}

const pliBytes = (over: Record<string, unknown> = {}): Uint8Array => new TextEncoder().encode(JSON.stringify({
	type: 'voice_video_pli_v1', callId: CALL_ID, sessionId: SESSION_ID, from: CALLEE, at: clock.t, ...over,
}))
const pageFrame = async (plain: Record<string, unknown>) => ({
	callId: CALL_ID, payload: await aesEncryptV1(UI_KEY, new TextEncoder().encode(JSON.stringify(plain))),
})
const frames = (s: any) => s.events.filter((f: { type?: string }) => f.type === 'voice_frame_v1')
let seq = 1

// ---- outbound (caller session, sends PLI to the callee) ----
await check('outbound PLI is sealed as a kind 2 control, not audio, with Worker from/at and the page fields not used', async () => {
	const s = makeSession('caller'); s.active = true
	const ok = await s.send(await pageFrame({ type: 'voice_video_pli_v1', callId: CALL_ID, sessionId: 'c'.repeat(32), from: CALLEE, at: 1 }))
	assert.equal(ok, true)
	assert.equal(s.sends.length, 1)
	const o = await openSent(s.sends[0].literal, 'caller')
	assert.equal(o.kind, 2, 'control kind')
	assert.equal(o.role, 0, 'caller role on the wire')
	const j = JSON.parse(new TextDecoder().decode(o.data))
	assert.deepEqual(Object.keys(j).sort(), ['at', 'callId', 'from', 'sessionId', 'type'])
	assert.equal(j.type, 'voice_video_pli_v1')
	assert.equal(j.callId, CALL_ID)
	assert.equal(j.sessionId, SESSION_ID, 'page sessionId is not used')
	assert.equal(j.from, CALLER, 'from is the Worker EOA, not the page value')
	assert.equal(j.at, clock.t, 'at is the Worker clock')
})

await check('outbound PLI with a foreign callId is refused and nothing is sent', async () => {
	const s = makeSession('caller'); s.active = true
	const ok = await s.send(await pageFrame({ type: 'voice_video_pli_v1', callId: 'f'.repeat(32), sessionId: SESSION_ID, at: clock.t }))
	assert.equal(ok, false)
	assert.equal(s.sends.length, 0)
})

await check('outbound PLI before active is refused', async () => {
	const s = makeSession('caller'); s.active = false
	const ok = await s.send(await pageFrame({ type: 'voice_video_pli_v1', callId: CALL_ID, sessionId: SESSION_ID, at: clock.t }))
	assert.equal(ok, false)
	assert.equal(s.sends.length, 0)
})

// ---- inbound (caller session receives PLI from the callee) ----
const inbound = async (over: Record<string, unknown>, active = true) => {
	const s = makeSession('caller'); s.active = active
	const { blob } = await sealPeer('callee', 2, pliBytes(over), clock.t, seq++)
	await deliver(s, 'voice', blob)
	return { s, got: frames(s) }
}

await check('valid inbound PLI reaches the page as a voice frame with the same JSON', async () => {
	const { s, got } = await inbound({})
	assert.equal(got.length, 1)
	const j = JSON.parse(new TextDecoder().decode(await emittedPlain(got[0])))
	assert.equal(j.type, 'voice_video_pli_v1')
	assert.equal(j.from, CALLEE)
	assert.equal(s.own.voice.lastControl, 0, 'PLI does not advance the signed control seq')
})

await check('inbound PLI before active is dropped', async () => {
	const { got } = await inbound({}, false)
	assert.equal(got.length, 0)
})

await check('inbound PLI with another callId is dropped', async () => {
	const { got } = await inbound({ callId: 'f'.repeat(32) })
	assert.equal(got.length, 0)
})

await check('inbound PLI with an uppercase or non-hex callId is dropped', async () => {
	const a = await inbound({ callId: CALL_ID.toUpperCase() })
	const b = await inbound({ callId: 'z'.repeat(32) })
	assert.equal(a.got.length + b.got.length, 0)
})

await check('inbound PLI with a non-hex sessionId is dropped', async () => {
	const { got } = await inbound({ sessionId: 'Z'.repeat(32) })
	assert.equal(got.length, 0)
})

await check('inbound PLI whose from is not the peer is dropped', async () => {
	const { got } = await inbound({ from: CALLER })
	assert.equal(got.length, 0)
})

await check('inbound PLI older than 60 s or more than 5 s ahead is dropped', async () => {
	const old = await inbound({ at: clock.t - 60_001 })
	const ahead = await inbound({ at: clock.t + 5_001 })
	assert.equal(old.got.length + ahead.got.length, 0)
})

await check('inbound PLI exactly on the window edges (-60000 ms, +5000 ms) is accepted', async () => {
	const lo = await inbound({ at: clock.t - 60_000 })
	const hi = await inbound({ at: clock.t + 5_000 })
	assert.equal(lo.got.length, 1)
	assert.equal(hi.got.length, 1)
})

// ---- vectors: media-control.json PLI rows and the Worker gate on the same inputs ----
const mc = JSON.parse(readFileSync(join(dir, 'media-control.json'), 'utf8'))
await check('media-control.json PLI positive vector is accepted by the Worker gate', async () => {
	const c = mc.positive.find((x: { id: string }) => x.id === 'pli')
	assert.ok(c, 'pli vector present')
	const v = JSON.parse(c.text)
	const r = gateVideoPliV1(v, { callId: mc.callId, sessionId: mc.sessionId, peer: mc.peerFrom, now: mc.now })
	assert.equal(r.ok, true, JSON.stringify(r))
})
await check('media-control.json has exactly one PLI positive vector and two PLI rate-limit rows', async () => {
	assert.equal(mc.positive.filter((x: { text: string }) => x.text.includes('voice_video_pli_v1')).length, 1)
	assert.equal(mc.pliRateLimit.length, 2)
})

const total = pass + red.length
console.log(`voice PLI worker checks=${total} pass=${pass} red=${red.length}${red.length ? ' RED: ' + red.join(' | ') : ''}`)
if (red.length) process.exitCode = 1
