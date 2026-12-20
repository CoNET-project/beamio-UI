/**
 * @jest-environment node
 */
// Source pins on chat.tsx for the voice send: the signing key is chosen at the click through the pure picker, with a
// visible error and no sending state when none is found; the send button shows a faded style while disabled.
import * as fs from 'fs'
import * as path from 'path'

const chat = fs.readFileSync(path.join(__dirname, 'chat.tsx'), 'utf8')

function between(start: string, end: string): string {
	const from = chat.indexOf(start)
	expect(from).toBeGreaterThan(0)
	const to = chat.indexOf(end, from + start.length)
	expect(to).toBeGreaterThan(from)
	return chat.slice(from, to)
}

describe('voice send wiring in chat.tsx', () => {
	it('sendVoiceDraft: a browser picks the key through pickVoiceSigningArmor and keeps the draft with the voice text when none is found; a shell reads no key and uploads kind voice', () => {
		const body = between('const sendVoiceDraft = useCallback(async () => {', 'const reflashdata = async () => {')
		expect(body).toContain('pickVoiceSigningArmor(')
		expect(body).toContain('setVoiceError(VOICE_SEND_FAILED_TEXT)')
		expect(body).not.toContain("tu('no_signing_key_available')")
		expect(body).not.toContain('getSigningPrivateKeyArmor(profiles?.[0])')
		expect(body.indexOf('setVoiceError(VOICE_SEND_FAILED_TEXT)')).toBeLessThan(body.indexOf('sendHeldVoice<'))
		expect(body).toContain("uploadShellFile(draftWallet, draftPeer, 'voice'")
		expect(body).toContain("hello.capabilities.includes('chat.voiceUpload.v1')")
	})

	it('the send/record button carries a faded style while disabled', () => {
		const button = between('"absolute right-2 bottom-2"', 'aria-label={voiceMode')
		expect(button).toContain('"disabled:opacity-50"')
	})
})
