/* Source-level checks of the voice composer, the recording lifecycle and the shell upload in chat.tsx (the whole page is not rendered in unit tests). */
import { readFileSync } from 'fs'
import { join } from 'path'

const read = (rel: string): string => readFileSync(join(__dirname, '..', '..', rel), 'utf8')
const chat = read('pages/chat/chat.tsx')

function between(start: string, end: string): string {
	const from = chat.indexOf(start)
	const to = chat.indexOf(end, from + start.length)
	expect(from).toBeGreaterThan(-1)
	expect(to).toBeGreaterThan(from)
	return chat.slice(from, to)
}

describe('composer: one button, a key per mode, a press-mode check, one stop function', () => {
	it('the button element is keyed by its mode and its click goes through the mode handler', () => {
		expect(chat).toContain('key={voiceMode}')
		expect(chat).toContain('onClick={e => handleVoiceComposerClick(voiceMode, e.detail)}')
	})
	it('a press records its mode; a click in another mode is ignored by the handler', () => {
		expect(chat).toContain('voicePressRef.current.down(voiceMode)')
		const handler = between('const handleVoiceComposerClick = ', 'const runningRef = useRef(false)')
		expect(handler).toContain('take(detail)')
		expect(handler).toContain('clickMatchesPress(pressed, rendered)')
		expect(handler).toContain("if (rendered === 'stop')")
		expect(handler).toContain("if (rendered === 'sendVoice')")
		expect(handler).toContain('voiceGate.admit()')
	})
	it('the stop button is disabled while the stop is in progress, and the panel Stop uses the same stop function', () => {
		expect(chat).toContain('disabled={voiceSending || !chatCryptoActionsOn || voiceStopping}')
		expect(chat.match(/void finishVoiceRecording\(\)/g) ?? []).toHaveLength(2)
		const stop = between('const finishVoiceRecording = useCallback(', '// Any end of a recording is one path')
		expect(stop).toContain('if (!session || voiceStoppingRef.current || !session.active()) return')
		expect(stop).toContain("session.stop('stopped')")
	})
	it('a stopped recording makes the silent window; a restored draft does not (the window is armed only in keepVoiceRecording)', () => {
		const keep = between('const keepVoiceRecording = ', 'const startVoiceRecording = useCallback(')
		expect(keep).toContain('if (kept) voiceGate.arm()')
		expect(chat.match(/voiceGate\.arm\(\)/g) ?? []).toHaveLength(3)
	})
})

describe('recording lifecycle: one session, one teardown path, native call-live from the event', () => {
	it('the stream is taken through a session that owns the tracks, the meter and the recorder', () => {
		const start = between('const startVoiceRecording = useCallback(', 'const finishVoiceRecording = useCallback(')
		expect(start).toContain('beginRecordingSession({')
		expect(start).toContain('voiceStartLockRef.current = true')
		expect(start).toContain('blockedReason: voiceBlockedReason')
		expect(start).toContain('keep: keepVoiceRecording')
	})
	it('the native call-live event (live true) ends the recording directly in the listener', () => {
		const listener = between("const onNative = (event: Event): void => {", 'const onIncoming = ')
		expect(listener).toContain('if (live === true) {')
		expect(listener).toContain("endNow('native_call')")
		expect(chat).toContain("window.addEventListener('cashtreesios', onNative)")
		expect(chat).toContain("window.addEventListener('cashtreesandroid', onNative)")
	})
	it('background (visibility or the app lifecycle phase background), the incoming offer, the lock and the account change all end a recording', () => {
		expect(chat).toContain("if (document.visibilityState === 'hidden') endNow('background')")
		expect(chat).toContain("endNow('incoming')")
		expect(chat).toContain("if (getChatAccessState().locked) endNow('locked')")
		expect(chat).toContain("void voiceSessionRef.current?.stop('session_changed')")
		expect(chat).toContain("void voiceSessionRef.current?.stop('unmount')")
	})
	it('a call or ringing refuses the start with the existing microphone text, without asking for a stream', () => {
		const blocked = between('const voiceBlockedReason = useCallback(', 'const startVoiceMeter = ')
		expect(blocked).toContain("return 'call'")
		expect(blocked).toContain("return 'locked'")
		expect(chat).toContain("if (result.reason === 'call' || result.reason === 'start_failed') {")
	})
})

describe('shell voice upload: the shell signs, the page never reads a key there', () => {
	it('the browser picks a key only outside the shell; the shell path makes no key pick', () => {
		const send = between('const sendVoiceDraft = useCallback(async () => {', 'const reflashdata = async () => {')
		expect(send).toMatch(/if \(!shell\) \{\s*key = pickVoiceSigningArmor\(/)
		expect(send).not.toContain("tu('no_signing_key_available')")
		expect(send).toContain('setVoiceError(VOICE_SEND_FAILED_TEXT)')
	})
	it('the shell upload needs the hello to announce chat.fileUpload.v1 and chat.voiceUpload.v1, and sends kind voice', () => {
		const send = between('const sendVoiceDraft = useCallback(async () => {', 'const reflashdata = async () => {')
		expect(send).toContain("hello.capabilities.includes('chat.voiceUpload.v1')")
		expect(send).toContain("uploadShellFile(draftWallet, draftPeer, 'voice'")
		expect(send).toContain("throw new Error('unsupported')")
		expect(send).toContain("throw new Error('not_ready')")
	})
	it('the shell guard reads no page key (beginImageUpload skips the live-armor check in a shell)', () => {
		expect(chat).toContain('const usesPageKey = !isShellContext()')
		expect(chat).toContain('(!usesPageKey || !hadLiveArmor || !!liveArmor())')
	})
	it('a shell file that is not a picture, PDF, video or audio fails before any page key is read', () => {
		expect(chat).toMatch(/\} else \{\s*\/\/ A shell never signs with the page key[\s\S]*?if \(shellAtStart\) throw new Error\('upload_failed'\)\s*const fileKey = getSigningPrivateKeyArmor\(profiles\[0\]\)/)
		expect(chat).not.toContain("throw new Error('signing key unavailable')")
	})
})

describe('getUserMedia inventory (pinned): a new call site in chat.tsx turns this test red', () => {
	// The sites, each with the trigger that reaches it (checked by reading the code at the time of this test):
	// startVoiceMedia (primary, secondary, retry) run from the call start and the call accept only;
	// startVoiceCall prewarm (micPrewarm.ts, never inside a native shell) runs from an outgoing call start only;
	// toggleSoftLocalVideo runs from a live voice call only (voiceCallState outgoing and voiceCallLiveRef true);
	// acceptVoiceCall early mic (Android) runs after an accept only;
	// the incoming prewarm effect runs while an incoming offer is present (ringing or call);
	// openChatCamera runs from the camera button click, after the native camera request declines;
	// startVoiceRecording runs from the composer record button click only, behind voiceBlockedReason.
	const CALLS = [
		'return await navigator.mediaDevices.getUserMedia(primary)',
		'return await navigator.mediaDevices.getUserMedia(secondary)',
		'const fresh = await navigator.mediaDevices.getUserMedia(voiceCaptureConstraints(true))',
		'requestMic: () => navigator.mediaDevices.getUserMedia({ audio: true }),',
		'const stream = await navigator.mediaDevices.getUserMedia({',
		'earlyMicStream = await navigator.mediaDevices.getUserMedia(voiceCaptureConstraints(true))',
		'const stream = await navigator.mediaDevices.getUserMedia(voiceCaptureConstraints(true))',
		'void getUserMedia.call(navigator.mediaDevices, { video: true, audio: true })',
		'getStream: () => navigator.mediaDevices.getUserMedia({ audio: true }) as unknown as Promise<StreamLike>,',
	]
	it('the number of call sites in chat.tsx is the pinned nine', () => {
		const found = chat.match(/getUserMedia\s*(\(|\.call\()/g) ?? []
		expect(found).toHaveLength(CALLS.length)
	})
	it.each(CALLS)('each pinned site is present: %s', (snippet) => {
		expect(chat).toContain(snippet)
	})
})

describe('round button, pointer order, native live, session change and double tap (H12 items 2-6)', () => {
	it('the button look and icon follow its action, not the text state', () => {
		expect(chat).toContain('const voiceButtonSends = voiceMode === \'sendVoice\' || voiceMode === \'sendAll\'')
		expect(chat).toMatch(/voiceButtonSends\n\t*\? \[/)
		expect(chat).toContain('{voiceButtonSends ? (')
		expect(chat).toMatch(/voiceMode === 'stop'\n\t*\? \["bg-rose-500"/)
		expect(chat).toContain(") : voiceMode === 'stop' ? (")
		expect(chat).not.toMatch(/\n\t*canSend\n\t*\? \[/)
	})
	it('a pointer leave keeps the press; only a cancel clears it', () => {
		const button = between('key={voiceMode}', 'aria-label={voiceMode')
		expect(button).not.toContain('onPointerLeave')
		expect(button).toContain('onPointerCancel={() => { voicePressRef.current.cancel() }}')
	})
	it('the native call-live flag is read from a ref set in the event turn, and a live call blocks the recording start', () => {
		const block = between('const voiceBlockedReason = useCallback(', 'const startVoiceMeter = ')
		expect(block).toContain('if (nativeLiveRef.current) return \'call\'')
		const listener = between('const onNative = (event: Event): void => {', 'const onIncoming = ')
		expect(listener).toContain('const live = nativeCallLiveFromEvent(detail)')
		expect(listener).toContain('if (live !== null) nativeLiveRef.current = live')
		expect(listener).toContain('if (live === true) {')
		expect(chat).toContain('if (active) {\n\t\t\t\t\tnativeLiveRef.current = live')
	})
	it('a second tap while the draft is sending returns before any controller is made', () => {
		const send = between('const sendVoiceDraft = useCallback(async () => {', 'const reflashdata = async () => {')
		expect(send).toContain('if (heldVoice(draftWallet, draftPeer)?.sending) return')
		expect(send.indexOf('if (heldVoice(draftWallet, draftPeer)?.sending) return')).toBeLessThan(send.indexOf('new AbortController()'))
	})
	it('a send failure is shown only on the account and conversation it was made on; a change clears the voice error', () => {
		const send = between('const sendVoiceDraft = useCallback(async () => {', 'const reflashdata = async () => {')
		expect(send).toContain('const stillHere = voiceSessionKeyRef.current === sessionKey')
		expect(send).toContain('if (stillHere) setVoiceError(text)')
		expect(chat).toMatch(/voiceSessionKeyRef\.current = `\$\{draftWallet\}\|\$\{draftPeer\}`/)
	})
})

describe('voice queue and send wiring (H11 round 2, static)', () => {
	it('the queued voice upload is cancelled when the session changes: its current check includes the session key', () => {
		const send = between('const sendVoiceDraft = useCallback(async () => {', 'const reflashdata = async () => {')
		expect(send).toMatch(/const stillThisSession = \(\) => guard\.valid\(\) && voiceSessionKeyRef\.current === sessionKey/)
		expect(send).toContain("uploadShellFile(draftWallet, draftPeer, 'voice', sealed.dataUrl, stillThisSession, controller.signal, () => undefined)")
	})
	it('a missing voice capability is refused before the upload, and no page key is read on that path', () => {
		const send = between('const sendVoiceDraft = useCallback(async () => {', 'const reflashdata = async () => {')
		const gate = send.indexOf("hello.capabilities.includes('chat.voiceUpload.v1')")
		const call = send.indexOf("uploadShellFile(draftWallet, draftPeer, 'voice'")
		expect(gate).toBeGreaterThan(0)
		expect(gate).toBeLessThan(call)
		expect(send).not.toContain('getSigningPrivateKeyArmor')
	})
	it('live:false never restarts a recording: the native listener only ends one on live true', () => {
		const listener = between('const onNative = (event: Event): void => {', 'const onIncoming = ')
		expect(listener).toContain('if (live === true) {')
		expect(listener).not.toContain('startVoiceRecording')
		expect(listener).not.toMatch(/live === false/)
	})
	it('a session change aborts the voice upload, queued or in flight, so a queued one ends at once and sends no begin', () => {
		const effect = between('// A change of account or conversation clears a voice send error', 'const cancelVoiceDraft')
		expect(effect).toContain('voiceUploadAbortRef.current?.abort()')
	})
})
