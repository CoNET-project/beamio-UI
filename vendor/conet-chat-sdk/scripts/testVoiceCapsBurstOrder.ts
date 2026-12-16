// r7 item 4: caps burst start. The burst (0, 500, 1500, 4000, 8000 ms) starts at the first instant where the call is
// both active and opted in to BOPU, once per call. A module that finishes loading after the burst started announces
// once more, immediately. Fake clock; sends are the local times at which announceCaps ran.
import assert from 'node:assert/strict'
import { VoiceV4Session } from '../src/worker/voice-v4-session.ts'

const CALL = 'a'.repeat(32)
const SESS = 'b'.repeat(32)
const ME = '0x' + '1'.repeat(40)
const BURST = [0, 500, 1500, 4000, 8000]
const burstAt = (t: number) => BURST.map((d) => t + d)

type Due = { at: number; fn: () => void; done: boolean }
let now = 0
const pending: Due[] = []
const realSetTimeout = globalThis.setTimeout
const realClearTimeout = globalThis.clearTimeout
;(globalThis as any).setTimeout = (fn: () => void, ms?: number) => {
	const entry: Due = { at: now + (ms ?? 0), fn, done: false }
	pending.push(entry)
	return entry as unknown as ReturnType<typeof realSetTimeout>
}
;(globalThis as any).clearTimeout = (t: any) => { if (t && typeof t === 'object') t.done = true }
const runUntil = (T: number) => {
	for (;;) {
		let best = -1
		for (let i = 0; i < pending.length; i++) if (!pending[i].done && pending[i].at <= T && (best < 0 || pending[i].at < pending[best].at)) best = i
		if (best < 0) break
		const p = pending[best]
		p.done = true
		now = p.at
		p.fn()
	}
	now = T
}

const harness = (): { s: any; sends: number[] } => {
	const s: any = Object.create(VoiceV4Session.prototype)
	s.cfg = { callId: CALL, sessionId: SESS, self: ME, peer: '0x' + '2'.repeat(40) }
	s.stopped = false
	s.active = false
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
	s.negotiate = () => {}
	const sends: number[] = []
	s.announceCaps = async () => { sends.push(now) }
	return { s, sends }
}
const sorted = (xs: number[]) => [...xs].sort((a, b) => a - b)
const results: string[] = []
const check = (name: string, fn: () => void) => {
	try {
		fn()
		results.push(name)
	} catch (ex) {
		results.push(`FAILED ${name}: ${(ex as Error).message.split('\n')[0]}`)
	}
}

// Order A: opt-in, activation at 1000, module load at 2000 (after the burst started).
check('order A (opt-in, activation, load after): burst from activation, one immediate announce at load', () => {
	pending.length = 0
	now = 0
	const { s, sends } = harness()
	s.markOptIn()
	assert.equal(pending.length, 0, 'no burst before activation')
	runUntil(1000)
	s.markActive()
	runUntil(2000)
	s.onOpusModuleLoaded({} as any)
	runUntil(20_000)
	assert.deepEqual(sorted(sends), sorted([...burstAt(1000), 2000]), 'send set')
})

// Order B: opt-in, module load at 0 (before activation), activation at 2000.
check('order B (opt-in, load before activation, activation): burst from activation only', () => {
	pending.length = 0
	now = 0
	const { s, sends } = harness()
	s.markOptIn()
	s.onOpusModuleLoaded({} as any)
	runUntil(0)
	assert.equal(sends.length, 0, 'no announce before the burst starts')
	runUntil(2000)
	s.markActive()
	runUntil(20_000)
	assert.deepEqual(sorted(sends), sorted(burstAt(2000)), 'send set')
})

// Order C: activation at 0 (not yet opted in), opt-in at 3000 (burst starts), module load at 4000.
check('order C (activation, opt-in, load after): burst from opt-in, one immediate announce at load', () => {
	pending.length = 0
	now = 0
	const { s, sends } = harness()
	s.markActive()
	assert.equal(pending.length, 0, 'no burst for a call without opt-in')
	runUntil(3000)
	s.markOptIn()
	runUntil(4000)
	s.onOpusModuleLoaded({} as any)
	runUntil(20_000)
	assert.deepEqual(sorted(sends), sorted([...burstAt(3000), 4000]), 'send set')
})

// Repeated opt-in and repeated activation start the burst once per call.
check('opt-in and activation both repeated: the burst is scheduled once', () => {
	pending.length = 0
	now = 0
	const { s, sends } = harness()
	s.markOptIn()
	s.markActive()
	s.markOptIn()
	s.markActive()
	runUntil(20_000)
	assert.deepEqual(sorted(sends), sorted(burstAt(0)), 'send set')
})

// No opt-in at activation (native shells, other sessions): no burst.
check('no opt-in at activation: no burst', () => {
	pending.length = 0
	now = 0
	const { s, sends } = harness()
	s.markActive()
	runUntil(20_000)
	assert.deepEqual(sends, [])
})

console.log(`voice caps burst order: ${results.filter((r) => !r.startsWith('FAILED')).length} passed`)
for (const r of results) if (r.startsWith('FAILED')) console.log(r)
;(globalThis as any).setTimeout = realSetTimeout
;(globalThis as any).clearTimeout = realClearTimeout
if (results.some((r) => r.startsWith('FAILED'))) process.exitCode = 1
