/**
 * voice_media_caps_v1 (CONTRACT-V4 r16 §3A.4) build and parse.
 * Addendum 8390c5e55013 (2026-12-15, shared with iOS):
 *  1. time field is `at`; legacy `timestamp` only when `at` is absent; neither -> reject.
 *  2. no `audioCodecs` -> old declaration, treated as bpcm only.
 *  3. legacy `audio` key is forbidden by the contract -> reject.
 *  4. outgoing declarations use only the locked r16 fields (no `timestamp`).
 */

export type VoiceMediaCapsParse =
	| { ok: true; at: number; audioCodecs: string[]; video: number }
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
	return { ok: true, at, audioCodecs, video }
}

/**
 * Video codecs of a caps frame, preference order. No videoCodecs key: an older peer, bjp2 only (same as
 * negotiateVideoCaps). Call only after parseVoiceMediaCapsV1 accepted the frame.
 */
export function parseVoiceVideoCodecsV1(control: Record<string, unknown>): string[] {
	if (control.videoCodecs === undefined) return ['bjp2']
	if (!Array.isArray(control.videoCodecs)) return []
	return control.videoCodecs
		.map((c) => (c && typeof c === 'object' ? String((c as { codec?: unknown }).codec || '') : ''))
		.filter((c) => c !== '')
}

export function buildVoiceMediaCapsV1(input: {
	callId: string
	sessionId: string
	at: number
	video: number
	/** Video codecs in preference order (BV01 path). Omitted: bjp2 only, the BJP2 path. */
	codecs?: readonly string[]
}): Record<string, unknown> {
	const out: Record<string, unknown> = {
		type: 'voice_media_caps_v1',
		callId: input.callId,
		sessionId: input.sessionId,
		audioCodecs: [{ codec: 'bpcm' }],
		videoCodecs: [{ codec: 'bjp2' }],
		video: input.video,
		at: input.at,
	}
	// The codec list replaces the bjp2 default only when the caller gives one.
	if (input.codecs) out.videoCodecs = input.codecs.map((codec) => ({ codec }))
	return out
}
