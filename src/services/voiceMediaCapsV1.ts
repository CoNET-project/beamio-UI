/**
 * voice_media_caps_v1 (CONTRACT-V4 r16 §3A.4) build and parse.
 * Addendum 8390c5e55013 (2026-12-15, shared with iOS):
 *  1. time field is `at`; legacy `timestamp` only when `at` is absent; neither -> reject.
 *  2. no `audioCodecs` -> old declaration, treated as bpcm only.
 *  3. legacy `audio` key is forbidden by the contract -> reject.
 *  4. outgoing declarations use only the locked r16 fields (no `timestamp`).
 */

export type VoiceMediaCapsParse =
	| { ok: true; at: number; audioCodecs: string[]; video: number; videoCodecs: string[] }
	| { ok: false; reason: string }

export function parseVoiceMediaCapsV1(control: Record<string, unknown>): VoiceMediaCapsParse {
	if (Object.prototype.hasOwnProperty.call(control, 'audio')) return { ok: false, reason: 'caps_audio_key_forbidden' }
	let at: number
	if (control.at !== undefined) {
		if (typeof control.at !== 'number' || !Number.isFinite(control.at)) return { ok: false, reason: 'caps_bad_at' }
		at = control.at
	} else if (control.timestamp !== undefined) {
		if (typeof control.timestamp !== 'number' || !Number.isFinite(control.timestamp)) return { ok: false, reason: 'caps_bad_timestamp' }
		at = control.timestamp
	} else {
		return { ok: false, reason: 'caps_no_time' }
	}
	let audioCodecs: string[] = ['bpcm']
	if (control.audioCodecs !== undefined) {
		if (!Array.isArray(control.audioCodecs)) return { ok: false, reason: 'caps_bad_audio_codecs' }
		audioCodecs = control.audioCodecs
			.map((c) => (c && typeof c === 'object' ? String((c as { codec?: unknown }).codec || '') : ''))
			.filter((c) => c !== '')
	}
	const video = Number(control.video || 0)
	// No videoCodecs key: an older peer, treated as bjp2 only (same as negotiateVideoCaps).
	let videoCodecs: string[] = ['bjp2']
	if (control.videoCodecs !== undefined) {
		if (!Array.isArray(control.videoCodecs)) return { ok: false, reason: 'caps_bad_video_codecs' }
		videoCodecs = control.videoCodecs
			.map((c) => (c && typeof c === 'object' ? String((c as { codec?: unknown }).codec || '') : ''))
			.filter((c) => c !== '')
	}
	return { ok: true, at, audioCodecs, video, videoCodecs }
}

export function buildVoiceMediaCapsV1(input: {
	callId: string
	sessionId: string
	at: number
	video: number
	/** Video codecs in preference order; default bjp2 only (the BJP2 path). */
	videoCodecs?: readonly string[]
}): Record<string, unknown> {
	return {
		type: 'voice_media_caps_v1',
		callId: input.callId,
		sessionId: input.sessionId,
		audioCodecs: [{ codec: 'bpcm' }],
		videoCodecs: (input.videoCodecs ?? ['bjp2']).map((codec) => ({ codec })),
		video: input.video,
		at: input.at,
	}
}
