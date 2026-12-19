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
	it('sendVoiceDraft chooses the key through pickVoiceSigningArmor and shows an error when none is found', () => {
		const body = between('const sendVoiceDraft = useCallback(async () => {', 'const reflashdata = async () => {')
		expect(body).toContain('pickVoiceSigningArmor(')
		expect(body).toContain("setVoiceError(tu('no_signing_key_available'))")
		expect(body).not.toContain('getSigningPrivateKeyArmor(profiles?.[0])')
		expect(body.indexOf("tu('no_signing_key_available')")).toBeLessThan(body.indexOf('sendHeldVoice<'))
	})

	it('the send/record button carries a faded style while disabled', () => {
		const button = between('"absolute right-2 bottom-2"', 'aria-label={voiceDraftBlob || canSend')
		expect(button).toContain('"disabled:opacity-50"')
	})
})
