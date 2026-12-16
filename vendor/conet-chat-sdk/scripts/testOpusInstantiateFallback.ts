// r5: when the inline wasm cannot be instantiated, the loader never fetches a file, and the session degrades to bpcm
// and re-announces bpcm-only caps. A fetch stub counts every call; the count must stay 0 on every failing input.
import assert from 'node:assert/strict'
import { decodeInlineOpusWasm, loadOpusCodecModuleFrom } from '../src/opus/opusCodec.ts'
import { VoiceV4Session } from '../src/worker/voice-v4-session.ts'

const calls: string[] = []
const realFetch = globalThis.fetch
globalThis.fetch = (async (input: unknown) => {
	calls.push(String(input))
	throw new Error('fetch_forbidden')
}) as unknown as typeof fetch

const results: string[] = []
const full = decodeInlineOpusWasm()
try {
	// Control: the inline bytes instantiate with no fetch.
	const ok = await loadOpusCodecModuleFrom(full)
	assert.equal(typeof ok, 'object')
	assert.equal(calls.length, 0, 'control: no fetch on the inline bytes')
	results.push('inline bytes instantiate with 0 fetch calls')

	// Failing inputs: truncated, empty, and random junk. Each must reject and must not fetch.
	const junk = new Uint8Array(256)
	for (let i = 0; i < junk.length; i++) junk[i] = (i * 73 + 11) & 0xff
	const cases: Array<[string, Uint8Array]> = [
		['truncated to 64 bytes', full.slice(0, 64)],
		['truncated to half', full.slice(0, Math.floor(full.length / 2))],
		['empty', new Uint8Array(0)],
		['random junk', junk],
	]
	for (const [name, bytes] of cases) {
		await assert.rejects(() => loadOpusCodecModuleFrom(bytes), undefined, `${name} must reject`)
	}
	assert.equal(calls.length, 0, `failing instantiation fetched: ${calls.join(', ')}`)
	results.push(`${cases.length} failing inputs reject with 0 fetch calls`)

	// Degrade: the session falls back to bpcm, marks opus failed, and re-announces bpcm-only caps once.
	const s: any = Object.create(VoiceV4Session.prototype)
	s.cfg = { callId: 'a'.repeat(32), sessionId: 'b'.repeat(32), self: '0x' + '1'.repeat(40) }
	s.stopped = false
	s.active = true
	s.opusOptIn = true
	s.opusFailed = false
	s.opusModule = null
	s.audioPath = null
	s.audioMode = 'bopu'
	s.peerAudio = null
	s.videoCaps = 2
	s.videoCodecs = ['bjp2']
	s.emit = () => {}
	let announces = 0
	s.announceCaps = async () => { announces += 1 }
	await loadOpusCodecModuleFrom(full.slice(0, 64)).catch(() => {})
	s.failOpus('opus_load')
	assert.equal(s.audioMode, 'bpcm')
	assert.equal(s.opusFailed, true)
	assert.deepEqual(s.localAudio(), ['bpcm'], 'own caps advertise bpcm only after the failure')
	assert.equal(announces, 1, 'bpcm-only caps re-announced once')
	s.failOpus('opus_load')
	assert.equal(announces, 1, 'a second failure does not re-announce')
	assert.equal(calls.length, 0)
	results.push('session degrades to bpcm, re-announces bpcm-only caps once, 0 fetch')
} finally {
	globalThis.fetch = realFetch
}
console.log(`opus instantiate fallback tests passed (${results.length}): ${results.join(' | ')}`)
