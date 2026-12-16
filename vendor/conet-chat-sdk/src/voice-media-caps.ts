/**
 * voice_media_caps_v1 build and §3A.3 gate (CONTRACT-V4 r16). Pure functions; the Worker session owns the calls.
 * Addendum 8390c5e55013: time field `at` (legacy `timestamp` only when `at` is absent), no `audio` key,
 * no audioCodecs means old declaration (bpcm only).
 */
export const VOICE_CAPS_TYPE = 'voice_media_caps_v1'
export const VOICE_CAPS_AT_BACK_MS = 60_000
export const VOICE_CAPS_AT_FORWARD_MS = 5_000
const HEX32 = /^[0-9a-f]{32}$/
const KNOWN_AUDIO = new Set(['opus', 'bpcm'])

export function buildMediaCapsV1(input: {
	callId: string
	sessionId: string
	from: string
	at: number
	audio: readonly string[]
	video: number
	/** Video codec list as handed over by the page (r5: the Worker writes it as given). */
	videoCodecs: readonly string[]
}): Record<string, unknown> {
	return {
		type: VOICE_CAPS_TYPE,
		callId: input.callId,
		sessionId: input.sessionId,
		from: input.from.toLowerCase(),
		at: input.at,
		audioCodecs: input.audio.map((codec) => ({ codec })),
		videoCodecs: input.videoCodecs.map((codec) => ({ codec })),
		video: input.video,
	}
}

export type CapsGate =
	| { ok: true; at: number; audio: string[]; video: number }
	| { ok: false; reason: string }

export function gateMediaCapsV1(
	v: Record<string, unknown>,
	ctx: { callId: string; sessionId: string; peer: string; now: number },
): CapsGate {
	if (v.type !== VOICE_CAPS_TYPE) return { ok: false, reason: 'caps_type' }
	if (Object.prototype.hasOwnProperty.call(v, 'audio')) return { ok: false, reason: 'caps_audio_key_forbidden' }
	if (typeof v.callId !== 'string' || !HEX32.test(v.callId) || typeof v.sessionId !== 'string' || !HEX32.test(v.sessionId)) {
		return { ok: false, reason: 'caps_bad_ids' }
	}
	if (v.callId !== ctx.callId || v.sessionId !== ctx.sessionId) return { ok: false, reason: 'caps_call_mismatch' }
	if (typeof v.from !== 'string' || v.from !== ctx.peer.toLowerCase()) return { ok: false, reason: 'caps_from_not_peer' }
	let at: number
	if (v.at !== undefined) {
		if (typeof v.at !== 'number' || !Number.isFinite(v.at)) return { ok: false, reason: 'caps_bad_at' }
		at = v.at
	} else if (v.timestamp !== undefined) {
		if (typeof v.timestamp !== 'number' || !Number.isFinite(v.timestamp)) return { ok: false, reason: 'caps_bad_timestamp' }
		at = v.timestamp
	} else {
		return { ok: false, reason: 'caps_no_time' }
	}
	if (at < ctx.now - VOICE_CAPS_AT_BACK_MS || at > ctx.now + VOICE_CAPS_AT_FORWARD_MS) {
		return { ok: false, reason: 'caps_time_window' }
	}
	let audio: string[] = ['bpcm']
	if (v.audioCodecs !== undefined) {
		if (!Array.isArray(v.audioCodecs)) return { ok: false, reason: 'caps_bad_audio_codecs' }
		// Unknown codec names are ignored item by item (contract §3A.3), never a whole-packet failure.
		audio = v.audioCodecs
			.map((c) => (c && typeof c === 'object' && !Array.isArray(c) ? (c as { codec?: unknown }).codec : undefined))
			.filter((c): c is string => typeof c === 'string' && KNOWN_AUDIO.has(c))
	}
	const video = Number(v.video || 0)
	return { ok: true, at, audio, video }
}

/** Opus is used only when both sides advertise opus and the local codec is ready. Otherwise BPCM. */
export function chooseAudioMode(
	local: { opusReady: boolean; audio: readonly string[] },
	peerAudio: readonly string[] | null,
): 'bopu' | 'bpcm' {
	if (!peerAudio) return 'bpcm'
	const localOpus = local.opusReady && local.audio.includes('opus')
	return localOpus && peerAudio.includes('opus') ? 'bopu' : 'bpcm'
}

/** voice_video_pli_v1 (CONTRACT-V4 media-control table, D5). Unsigned media control; authenticated by CVC2 only. */
export const VOICE_PLI_TYPE = 'voice_video_pli_v1'
/** The four unsigned media controls. A type outside this list is never accepted or emitted as a control. */
export const MEDIA_CONTROL_NAMES: readonly string[] = [
	VOICE_CAPS_TYPE,
	'voice_video_enable_v1',
	'voice_video_disable_v1',
	VOICE_PLI_TYPE,
]

/** PLI content built by the Worker: from = local EOA, at = Worker clock. */
export function buildVideoPliV1(input: { callId: string; sessionId: string; from: string; at: number }): Record<string, unknown> {
	return {
		type: VOICE_PLI_TYPE,
		callId: input.callId,
		sessionId: input.sessionId,
		from: input.from.toLowerCase(),
		at: input.at,
	}
}

export type PliGate = { ok: true; at: number } | { ok: false; reason: string }

/** Inbound PLI check, in contract order: 32-bit lowercase hex ids, this call, from = peer EOA, at inside the §8 window. */
export function gateVideoPliV1(
	v: Record<string, unknown>,
	ctx: { callId: string; sessionId: string; peer: string; now: number },
): PliGate {
	if (v.type !== VOICE_PLI_TYPE) return { ok: false, reason: 'pli_type' }
	if (typeof v.callId !== 'string' || !HEX32.test(v.callId) || typeof v.sessionId !== 'string' || !HEX32.test(v.sessionId)) {
		return { ok: false, reason: 'pli_bad_ids' }
	}
	if (v.callId !== ctx.callId || v.sessionId !== ctx.sessionId) return { ok: false, reason: 'pli_call_mismatch' }
	if (typeof v.from !== 'string' || v.from !== ctx.peer.toLowerCase()) return { ok: false, reason: 'pli_from_not_peer' }
	if (typeof v.at !== 'number' || !Number.isSafeInteger(v.at)) return { ok: false, reason: 'pli_bad_at' }
	if (v.at < ctx.now - VOICE_CAPS_AT_BACK_MS || v.at > ctx.now + VOICE_CAPS_AT_FORWARD_MS) {
		return { ok: false, reason: 'pli_time_window' }
	}
	return { ok: true, at: v.at }
}
