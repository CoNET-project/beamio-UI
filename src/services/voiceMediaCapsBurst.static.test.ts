import fs from 'fs'
import path from 'path'

/**
 * Pins the page's caps burst table and locked caps fields to CONTRACT-V4 r16 §3A.4.
 * The page constant is not exported, so this reads the source text.
 * Addendum 8390c5e55013: outgoing caps are built by buildVoiceMediaCapsV1 (at only, no legacy timestamp).
 */
const chatSource = fs.readFileSync(path.join(__dirname, '..', 'pages', 'chat', 'chat.tsx'), 'utf8')
const capsSource = fs.readFileSync(path.join(__dirname, 'voiceMediaCapsV1.ts'), 'utf8')

describe('voice_media_caps_v1 burst and fields (CONTRACT-V4 r16 §3A.4)', () => {
	it('uses the r16 burst table 0 / 500 / 1500 / 4000 / 8000 ms', () => {
		expect(chatSource).toMatch(/const MEDIA_CAPS_BURST_MS = \[0, 500, 1500, 4000, 8000\]/)
	})

	it('page sends caps through buildVoiceMediaCapsV1 with at and no legacy timestamp', () => {
		const start = chatSource.indexOf('buildVoiceMediaCapsV1({')
		expect(start).toBeGreaterThan(0)
		const block = chatSource.slice(start, start + 200)
		expect(block).toMatch(/at: Date\.now\(\)/)
		// Scope to the caps sender only: other control messages (video enable/disable) keep their own timestamp.
		const sendStart = chatSource.indexOf('sendMediaCapsRef.current = ')
		const sendEnd = chatSource.indexOf('announceMediaCapsRef.current = ', sendStart)
		expect(sendStart).toBeGreaterThan(0)
		const sendBody = chatSource.slice(sendStart, sendEnd)
		expect(sendBody).not.toMatch(/timestamp\s*:/)
		expect(sendBody).toMatch(/buildVoiceMediaCapsV1\(\{/)
		expect(chatSource).not.toMatch(/audioCodecs: \[\{ codec: 'opus' \}\]/)
	})

	it('builder emits bpcm and bjp2 only, never opus or timestamp', () => {
		expect(capsSource).toMatch(/audioCodecs: \[\{ codec: 'bpcm' \}\]/)
		expect(capsSource).toMatch(/videoCodecs: \[\{ codec: 'bjp2' \}\]/)
		expect(capsSource).not.toMatch(/timestamp\s*:/)
		expect(capsSource).not.toMatch(/'opus'/)
	})
})
