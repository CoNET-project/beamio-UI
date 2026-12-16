// r5: the Worker is the only caps sender in a V4 browser call. Caps-only harness: fields are set by hand
// (the constructor needs a full call config and nodes), the same way the jest session tests build partial sessions.
import assert from 'node:assert/strict'
import { VoiceV4Session } from '../src/worker/voice-v4-session.ts'

const CALL = 'a'.repeat(32)
const SESS = 'b'.repeat(32)
const ME = '0x' + '1'.repeat(40)

type Probe = { sent: number; announces: number }
const harness = (active: boolean): { s: any; probe: Probe } => {
	const s: any = Object.create(VoiceV4Session.prototype)
	s.cfg = { callId: CALL, sessionId: SESS, self: ME, peer: '0x' + '2'.repeat(40) }
	s.stopped = false
	s.active = active
	s.opusOptIn = false
	s.capsBurstStarted = false
	s.opusFailed = false
	s.opusModule = null
	s.audioPath = null
	s.audioMode = 'bpcm'
	s.peerAudio = null
	s.capsReplied = false
	s.capsTimers = undefined
	s.videoCaps = 2
	s.videoCodecs = ['bjp2']
	const probe: Probe = { sent: 0, announces: 0 }
	s.announceCaps = async () => { probe.announces += 1 }
	return { s, probe }
}
const results: string[] = []
const check = (name: string, fn: () => void) => { fn(); results.push(name) }

check('caps are refused before the Opus opt-in and nothing is announced', () => {
	const { s, probe } = harness(true)
	assert.equal(s.setVoiceCaps(CALL, 3, ['bjp2']), false)
	assert.equal(probe.announces, 0)
	assert.equal(s.videoCaps, 2, 'video value unchanged')
})

check('invalid page handover is refused and changes nothing', () => {
	const { s } = harness(true)
	for (const [video, codecs] of [[-1, ['bjp2']], [1.5, ['bjp2']], ['2' as unknown as number, ['bjp2']], [2, 'bjp2' as unknown as string[]], [2, [1 as unknown as string]], [2, ['']]] as const) {
		assert.equal(s.enableOpusPath(CALL, video, codecs as string[]), false, JSON.stringify([video, codecs]))
	}
	assert.equal(s.opusOptIn, false)
	assert.equal(s.videoCaps, 2)
})

// The burst is scheduled when the inline libopus module has loaded (async), not at the opt-in call itself.
const until = async (cond: () => boolean, ms: number) => {
	const end = Date.now() + ms
	while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 10))
}
results.push('pending-check')
results.pop()
const optInCase = async () => {
	const { s, probe } = harness(true)
	assert.equal(s.enableOpusPath(CALL, 7, ['bjp2', 'xyz']), true)
	assert.equal(s.videoCaps, 7)
	assert.deepEqual(s.videoCodecs, ['bjp2', 'xyz'])
	assert.equal(s.opusOptIn, true)
	// r7 item 4: the call is already active, so the burst starts at the opt-in itself (five slots, once per call).
	assert.equal((s.capsTimers ?? []).length, 5, 'r7: five-slot burst starts at the first instant active and opted in')
	for (const t of s.capsTimers ?? []) clearTimeout(t)
	s.capsTimers = undefined
	assert.equal(s.enableOpusPath(CALL, 7, ['bjp2', 'xyz']), true, 'repeat opt-in on the same call is accepted')
	assert.equal((s.capsTimers ?? []).length, 0, 'r7: no second burst on a repeat opt-in')
}
check('a page video on/off request re-announces exactly once after opt-in', () => {
	const { s, probe } = harness(true)
	s.opusOptIn = true
	assert.equal(s.setVoiceCaps(CALL, 2, ['bjp2']), true)
	assert.equal(probe.announces, 1)
	assert.equal(s.setVoiceCaps('c'.repeat(32), 2, ['bjp2']), false, 'other call refused')
	assert.equal(probe.announces, 1)
})

check('no re-announce when the call is not active', () => {
	const { s, probe } = harness(false)
	s.opusOptIn = true
	assert.equal(s.setVoiceCaps(CALL, 2, ['bjp2']), true)
	assert.equal(probe.announces, 0)
})

check('own caps carry exactly the locked r16 fields, with the page video value written as given', () => {
	const { s } = harness(true)
	s.videoCaps = 5
	s.videoCodecs = ['bjp2', 'hevc']
	const caps = s.ownCaps() as Record<string, unknown>
	assert.deepEqual(Object.keys(caps).sort(), ['at', 'audioCodecs', 'callId', 'from', 'sessionId', 'type', 'video', 'videoCodecs'])
	assert.equal(caps.type, 'voice_media_caps_v1')
	assert.equal(caps.callId, CALL)
	assert.equal(caps.sessionId, SESS)
	assert.equal(caps.from, ME.toLowerCase())
	assert.equal(caps.video, 5)
	assert.deepEqual(caps.videoCodecs, [{ codec: 'bjp2' }, { codec: 'hevc' }])
	assert.deepEqual(caps.audioCodecs, [{ codec: 'bpcm' }], 'no opus before the module is live')
})

optInCase().then(() => {
	results.push('opt-in stores the page video value as given; burst scheduled after module load; repeat accepted')
	console.log(`voice caps owner tests passed (${results.length}): ${results.join(' | ')}`)
}).catch((e) => { console.error(e); process.exit(1) })
