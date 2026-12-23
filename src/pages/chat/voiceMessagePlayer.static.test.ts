/**
 * VoiceMessagePlayer (chat.tsx): the audio element is loaded early, is visually hidden without display:none, and
 * the icon follows the real element state. Reads source only; the playback behaviour is covered by
 * src/utils/mediaPlaybackVoiceStart.test.ts and src/utils/mediaPlaybackControl.test.ts.
 */
import fs from 'fs'
import path from 'path'

const chat = fs.readFileSync(path.join(__dirname, 'chat.tsx'), 'utf8')
const start = chat.indexOf('function VoiceMessagePlayer(')
const end = chat.indexOf('\n}\n', start)
const player = chat.slice(start, end + 3)

describe('VoiceMessagePlayer source', () => {
	it('the player function is found in chat.tsx', () => {
		expect(start).toBeGreaterThan(0)
		expect(end).toBeGreaterThan(start)
	})

	it('the audio element preloads fully and is inline on iOS', () => {
		expect(player).toContain('preload="auto"')
		expect(player).not.toContain('preload="metadata"')
		expect(player).toContain('playsInline')
	})

	it('the audio element is visually hidden, not display:none', () => {
		expect(player).not.toContain('className="hidden"')
		expect(player).toContain('sr-only')
		expect(player).toContain('aria-hidden="true"')
	})

	it('the element reports play, pause and end to the component', () => {
		expect(player).toContain('onPlaying=')
		expect(player).toContain('onPause=')
		expect(player).toContain('onEnded=')
	})

	it('the icon follows the real state: !audio.paused && !audio.ended', () => {
		expect(player).toContain('!audio.paused && !audio.ended')
	})

	it('an end pauses first, then rewinds the position to 0 (finishVoicePlayback) and returns the icon to Play', () => {
		expect(player).toMatch(/onEnded=\{[^\n]*\}/)
		expect(player).toContain('finishVoicePlayback')
	})

	it('the end watchdog runs one tick per sample and applies its verdict (tickEndWatchdog); it has no early return on ended or paused', () => {
		expect(player).toContain('tickEndWatchdog')
		expect(player).not.toContain('el.paused || el.ended')
		expect(player).toContain('window.setInterval')
		expect(player).toContain('window.clearInterval')
	})

	it('a start is cancelled when the component unmounts or the message changes', () => {
		expect(player).toContain('cancelMediaStart')
	})
})
