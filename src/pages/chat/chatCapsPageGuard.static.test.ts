// r5 static guard: in a V4 browser call the page never seals voice_media_caps_v1 while the Worker is the sender.
// The page has one caps seal (buildVoiceMediaCapsV1), and it must sit after the Worker guard in sendMediaCapsRef.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const src = readFileSync(join(__dirname, 'chat.tsx'), 'utf8')
const at = (needle: string, from = 0): number => {
	const i = src.indexOf(needle, from)
	if (i < 0) throw new Error(`missing: ${needle}`)
	return i
}

describe('r5 page caps guard (chat.tsx)', () => {
	test('the page has exactly one caps seal', () => {
		const n = src.split('buildVoiceMediaCapsV1({').length - 1
		expect(n).toBe(1)
	})

	test('the caps seal sits after the Worker guard inside sendMediaCapsRef', () => {
		const head = at('sendMediaCapsRef.current = (reason: string) => {')
		const guard = at("if (capsSenderNow() === 'worker') {", head)
		const seal = at('buildVoiceMediaCapsV1({', head)
		const guardEnd = at('return\n\t\t}', guard)
		expect(guard).toBeLessThan(guardEnd)
		expect(guardEnd).toBeLessThan(seal)
	})

	test('announceMediaCapsRef returns before any page burst when the Worker owns caps', () => {
		const head = at('announceMediaCapsRef.current = (reason: string) => {')
		const guard = at("if (capsSenderNow() === 'worker') return", head)
		const burst = at('scheduleCapsBurstOnActive({', head)
		expect(guard).toBeLessThan(burst)
	})

	test('the first-peer-caps reply is page-only', () => {
		at("if (first && capsSenderNow() === 'page') sendMediaCapsRef.current('reply')")
	})

	test('the Opus opt-in hands the page video caps to the Worker and sets the owner', () => {
		at('enableWorkerVoiceAudioPath(optInCallId, VOICE_LOCAL_VIDEO_CAPS, [...VOICE_LOCAL_VIDEO_CODECS])')
		at("capsOwnerRef.current = { callId: optInCallId, owner: ok ? 'worker' : 'page' }")
	})
})
