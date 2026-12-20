import {
	VOICE_DRAFT_SILENCE_MS,
	VOICE_SEND_FAILED_TEXT,
	clickMatchesPress,
	createPressRecord,
	createVoiceSendGate,
	voiceComposerMode,
	voiceSendFailureText,
} from './voiceComposerAction'

const base = { recording: false, stopping: false, voiceDraft: false, canSendAll: false }

describe('voiceComposerMode: a recording is a stop even when the input holds text', () => {
	it('a recording with text in the input is a stop, not a send of the text', () => {
		expect(voiceComposerMode({ ...base, recording: true, canSendAll: true })).toBe('stop')
	})
	it('a stop in progress is a stop', () => {
		expect(voiceComposerMode({ ...base, stopping: true, voiceDraft: true })).toBe('stop')
	})
	it('a voice draft is sent before text, text before a recording start', () => {
		expect(voiceComposerMode({ ...base, voiceDraft: true, canSendAll: true })).toBe('sendVoice')
		expect(voiceComposerMode({ ...base, canSendAll: true })).toBe('sendAll')
		expect(voiceComposerMode(base)).toBe('record')
	})
})

describe('the silent window after a voice draft (500 ms, injected clock)', () => {
	it('the window is 500 ms', () => {
		expect(VOICE_DRAFT_SILENCE_MS).toBe(500)
	})
	it('four rapid taps (100, 300, 450 ms after the draft) never send, and each ignored tap restarts the window', () => {
		let t = 0
		const gate = createVoiceSendGate(() => t)
		gate.arm(0)
		t = 100
		expect(gate.admit()).toBe(false)
		t = 300
		expect(gate.admit()).toBe(false)
		t = 450
		expect(gate.admit()).toBe(false)
		// the last ignored tap restarts the window to 950, so 949 is still silent and restarts it again
		t = 949
		expect(gate.admit()).toBe(false)
		t = 1448
		expect(gate.admit()).toBe(false)
	})
	it('after the silence a new complete press sends (admitted once it is outside the window)', () => {
		let t = 0
		const gate = createVoiceSendGate(() => t)
		gate.arm(0)
		t = 1450
		expect(gate.admit()).toBe(true)
	})
	it('a gate that was never armed admits at once (a restored draft arms nothing)', () => {
		let t = 10
		const gate = createVoiceSendGate(() => t)
		expect(gate.admit()).toBe(true)
	})
})

describe('clickMatchesPress: a click counts only in the mode it was pressed in', () => {
	it('a press in stop mode followed by a click in sendVoice mode is ignored', () => {
		expect(clickMatchesPress('stop', 'sendVoice')).toBe(false)
	})
	it('no press (keyboard or reader) uses the rendered mode', () => {
		expect(clickMatchesPress(null, 'sendVoice')).toBe(true)
	})
	it('the same mode on press and click is a click', () => {
		expect(clickMatchesPress('record', 'record')).toBe(true)
	})
})

describe('voiceSendFailureText: a shell never shows an internal code; a silent end shows nothing', () => {
	it('a shell failure shows the one voice text', () => {
		expect(voiceSendFailureText(new Error('upload_failed'), true)).toBe(VOICE_SEND_FAILED_TEXT)
		expect(voiceSendFailureText(new Error('not_ready'), true)).toBe(VOICE_SEND_FAILED_TEXT)
		expect(voiceSendFailureText(new Error('unsupported'), true)).toBe(VOICE_SEND_FAILED_TEXT)
	})
	it('an account change, a lock or a cancel is silent on the new session', () => {
		expect(voiceSendFailureText(new Error('locked'), true)).toBeNull()
		expect(voiceSendFailureText(new Error('session_changed'), true)).toBeNull()
		expect(voiceSendFailureText(new Error('cancelled'), false)).toBeNull()
	})
	it('a browser keeps its own message; an empty message falls back to the voice text', () => {
		expect(voiceSendFailureText(new Error('Voice message is too large'), false)).toBe('Voice message is too large')
		expect(voiceSendFailureText(new Error(''), false)).toBe(VOICE_SEND_FAILED_TEXT)
	})
})

describe('press record: the click answers the press made on the button', () => {
	it('touch order (pointerdown, pointerup, pointerleave, click): the click matches the press', () => {
		const rec = createPressRecord()
		rec.down('record')
		// pointerleave: nothing is cleared
		expect(clickMatchesPress(rec.take(1), 'record')).toBe(true)
	})
	it('a press in one mode and a click rendered in another mode is refused', () => {
		const rec = createPressRecord()
		rec.down('stop')
		expect(clickMatchesPress(rec.take(1), 'sendVoice')).toBe(false)
	})
	it('a keyboard or reader click (detail 0) has no press and acts on the rendered mode', () => {
		const rec = createPressRecord()
		rec.down('stop')
		expect(rec.take(0)).toBeNull()
		expect(clickMatchesPress(null, 'sendVoice')).toBe(true)
	})
	it('a cancelled press is not answered by a later click', () => {
		const rec = createPressRecord()
		rec.down('record')
		rec.cancel()
		expect(rec.take(1)).toBeNull()
	})
	it('a press is used up by the click it answers', () => {
		const rec = createPressRecord()
		rec.down('record')
		expect(rec.take(1)).toBe('record')
		expect(rec.take(1)).toBeNull()
	})
})
