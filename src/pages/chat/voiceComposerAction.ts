/**
 * The action of the composer's one round button, and the guard that keeps a stop gesture from becoming a send.
 *
 * Mode order: a recording (or a stop in progress) is always a stop, even when the input holds text; then a voice
 * draft is sent; then the text or files are sent; otherwise a recording starts. Each mode has its own React key, so a
 * change of mode is a new element. The press records the mode it was made in; a click whose rendered mode differs is
 * ignored. A click with no press (keyboard, screen reader) uses the rendered mode.
 *
 * After a voice draft appears (or a stop is made), sending a voice draft is silent for VOICE_DRAFT_SILENCE_MS. A press
 * or click inside that window is ignored and restarts the window, so rapid taps never send. The window is only for
 * voice drafts; text and file sends are not affected. A restored draft (re-entering the conversation) arms nothing.
 */

export type VoiceComposerMode = 'stop' | 'sendVoice' | 'sendAll' | 'record'

export interface VoiceComposerState {
	/** the recorder is running */
	recording: boolean
	/** the stop is being completed (the recorder has not finished yet) */
	stopping: boolean
	/** a voice draft is counted as unsent on this conversation */
	voiceDraft: boolean
	/** text or files are ready to send */
	canSendAll: boolean
}

export function voiceComposerMode(state: VoiceComposerState): VoiceComposerMode {
	if (state.recording || state.stopping) return 'stop'
	if (state.voiceDraft) return 'sendVoice'
	if (state.canSendAll) return 'sendAll'
	return 'record'
}

export const VOICE_DRAFT_SILENCE_MS = 500

export interface VoiceSendGate {
	/** starts a silent period from the given time (default: now) */
	arm(at?: number): void
	/** true when a voice send may go on at this time; otherwise the press is ignored and the window restarts */
	admit(at?: number): boolean
}

/** the clock is injected (performance.now in the page) so that tests drive it */
export function createVoiceSendGate(now: () => number, silenceMs: number = VOICE_DRAFT_SILENCE_MS): VoiceSendGate {
	let quietUntil = Number.NEGATIVE_INFINITY
	return {
		arm(at = now()) {
			quietUntil = at + silenceMs
		},
		admit(at = now()) {
			if (at < quietUntil) {
				quietUntil = at + silenceMs
				return false
			}
			return true
		},
	}
}

/** a click matches the press when no press was recorded (keyboard or reader) or the press was made in the same mode */
export function clickMatchesPress(pressed: VoiceComposerMode | null, rendered: VoiceComposerMode): boolean {
	return pressed === null || pressed === rendered
}

/**
 * The press a click answers. A press is recorded at pointer down. Leaving the button does not clear it (on touch, pointerleave
 * comes before click); a cancel does. A click with detail 0 (keyboard or reader) has no press.
 */
export interface PressRecord {
	down(mode: VoiceComposerMode): void
	cancel(): void
	/** the mode of the press the click answers, or null; the press is used up */
	take(detail: number): VoiceComposerMode | null
}

export function createPressRecord(): PressRecord {
	let pressed: VoiceComposerMode | null = null
	return {
		down(mode) { pressed = mode },
		cancel() { pressed = null },
		take(detail) {
			const answered = detail === 0 ? null : pressed
			pressed = null
			return answered
		},
	}
}

/** the codes of a voice send that ended because the account, the lock or the page changed: no message on the new session */
const SILENT_VOICE_CODES: ReadonlySet<string> = new Set(['locked', 'session_changed', 'cancelled'])

/**
 * The text of a failed voice send, or null for a silent end. A shell send never shows an internal code or a page message:
 * it shows the one voice failure text. A browser send keeps its own message.
 */
export function voiceSendFailureText(error: unknown, shell: boolean): string | null {
	const message = error instanceof Error ? error.message : ''
	if (SILENT_VOICE_CODES.has(message)) return null
	if (shell) return VOICE_SEND_FAILED_TEXT
	return message || VOICE_SEND_FAILED_TEXT
}

export const VOICE_SEND_FAILED_TEXT = 'Voice message could not be sent.'
