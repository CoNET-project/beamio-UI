export type VoiceCallSignal = {
	type:
		| 'voice_call_offer_v1'
		| 'voice_call_accept_v1'
		| 'voice_call_reject_v1'
		| 'voice_call_timeout_v1'
		| 'voice_end_v1'
		| 'voice_call_ringing_v1'
	callId: string
	sessionId: string
	from: string
	to: string
	createdAt: number
	expiresAt: number
	timestamp: number
	codec?: string
	reason?: string
	/** EIP-191 signature by the caller over {@link voiceCallOfferSignText}. Not an identity field. */
	callerSignature?: string
	/** Claim inside the encrypted offer. Display only after comparing it with the signature. */
	callerTag?: string
	/** Voice signaling protocol version. */
	proto?: number
	/** v3 offer: base64 of the caller's user-PGP public key (the callee answers to it). */
	callerPgp?: string
	/** v3 offer: base64 of the caller's mailbox route public key. */
	callerRoute?: string
	/** v3 accept: the four channels (memory only; never logged). */
	ch?: unknown
}

const KNOWN_VOICE_CALL_SIGNAL_TYPES = new Set<VoiceCallSignal['type']>([
	'voice_call_offer_v1',
	'voice_call_accept_v1',
	'voice_call_reject_v1',
	'voice_call_timeout_v1',
	'voice_end_v1',
	'voice_call_ringing_v1',
])

function voiceSignalFields(raw: unknown): Partial<VoiceCallSignal> | null {
	let value: unknown = raw
	for (let depth = 0; depth < 4; depth += 1) {
		if (typeof value === 'string') {
			try {
				value = JSON.parse(value)
			} catch {
				return null
			}
		}
		if (!value || typeof value !== 'object') return null
		const candidate = value as Partial<VoiceCallSignal> & { text?: unknown }
		if (
			(candidate.type === 'voice_call_offer_v1'
				|| candidate.type === 'voice_call_accept_v1'
				|| candidate.type === 'voice_call_reject_v1'
				|| candidate.type === 'voice_call_timeout_v1'
				|| candidate.type === 'voice_end_v1'
				|| candidate.type === 'voice_call_ringing_v1')
		) {
			return candidate
		}
		if (typeof candidate.text !== 'string') return null
		value = candidate.text
	}
	return null
}

/**
 * Stack-safety bound of the whole-line walk. Depth alone never refuses a line; a walk that reaches this layer refuses the
 * whole line (the Beamio Chat call protocol, §5A).
 */
export const UNKNOWN_VOICE_HARD_CAP = 32
const BASE64_COMPACT = /^[A-Za-z0-9+/]+={0,2}$/

/**
 * A U+FEFF byte-order mark at the very start is removed before any JSON parse. The JVM trim used by the Android guard keeps
 * it, so the Android side removes it explicitly as well; the explicit removal here does not depend on String.trim().
 */
function stripBom(text: string): string {
	return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
}

/** Match Android `parseJson`: only objects/arrays, never bare scalars. */
function parseJsonObjectOrArray(text: string): unknown | null {
	const trimmed = stripBom(text).trim()
	if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return null
	try {
		return JSON.parse(trimmed)
	} catch {
		return null
	}
}

/**
 * Strict UTF-8 decode, as the Android guard's `Charsets.UTF_8.newDecoder()` (malformed input is not text). With a
 * TextDecoder present it is the fatal decoder. Where there is none (Jest jsdom), decode, re-encode and compare: a malformed
 * byte decodes to U+FFFD and the round trip then differs. Either way a malformed byte sequence gives null.
 */
function decodeStrictUtf8(bytes: Uint8Array): string | null {
	if (typeof TextDecoder !== 'undefined') {
		try {
			return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
		} catch {
			return null
		}
	}
	const text = Buffer.from(bytes).toString('utf8')
	return Buffer.from(text, 'utf8').equals(Buffer.from(bytes)) ? text : null
}

/**
 * Standard base64 decode of a string, then the strict UTF-8 decode above (protocol §5A). Whitespace is removed before the alphabet
 * check: the ASCII set (space, \t, \n, \r, \v, \f) and the other characters that JS \s matches. The alphabet is standard base64 with
 * padding only: url-safe and unpadded text is not decoded. A leading U+FEFF is not base64 text and is not decoded. Any failure gives
 * null: the caller keeps the string as an ordinary string.
 */
function decodeBase64Utf8(text: string): string | null {
	if (text.charCodeAt(0) === 0xfeff) return null
	const compact = text.replace(/\s+/g, '')
	if (!compact || compact.length % 4 !== 0 || !BASE64_COMPACT.test(compact)) return null
	try {
		if (typeof Buffer !== 'undefined') {
			return decodeStrictUtf8(Buffer.from(compact, 'base64'))
		}
		const binary = atob(compact)
		const bytes = new Uint8Array(binary.length)
		for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
		return decodeStrictUtf8(bytes)
	} catch {
		return null
	}
}

/**
 * `voice_message_v1` is allowed as a `type` only. The six call-signal names are allowed as `type` or `command`.
 * Matching is case-sensitive, as in the Android guard.
 */
function isAllowedVoiceName(key: 'type' | 'command', name: string): boolean {
	if (KNOWN_VOICE_CALL_SIGNAL_TYPES.has(name as VoiceCallSignal['type'])) return true
	return key === 'type' && name === 'voice_message_v1'
}

/**
 * Whole-line guard for unknown voice* frames (the Beamio Chat call protocol, §5A; the Android guard `BeamioVoiceInboundGuard`).
 * The argument is the decrypted line, the signed envelope string: layer 0 is that string, layer 1 the envelope object,
 * layer 2 its `text` string. The walk covers every nested layer: JSON objects, arrays, JSON strings that parse to an object
 * or an array, and strict base64 strings that decode to UTF-8 JSON. A `type` or `command` that starts with `voice` (any
 * case) and is not allowed refuses the whole line at any layer. Depth alone never refuses; reaching
 * UNKNOWN_VOICE_HARD_CAP refuses the whole line (a stack-safety bound).
 */
export function isUnknownVoiceProtocolChatType(raw: unknown): boolean {
	const visit = (value: unknown, depth: number): boolean => {
		// `undefined` is not JSON. A JSON null is a layer like any other value: reaching the hard cap refuses the line, so a null
		// array item at layer 32 refuses it (the Android guard sees JSONObject.NULL in arrays, which is not a Kotlin null). A null
		// object value is never visited, as in the Android guard.
		if (value === undefined) return false
		if (depth >= UNKNOWN_VOICE_HARD_CAP) return true
		if (value === null) return false
		if (typeof value === 'string') {
			const asJson = parseJsonObjectOrArray(value)
			if (asJson != null) return visit(asJson, depth + 1)
			// base64 gets the raw string: a leading U+FEFF is not base64 text (see decodeBase64Utf8)
			const decoded = decodeBase64Utf8(value)
			if (decoded != null) {
				const nested = parseJsonObjectOrArray(decoded)
				if (nested != null) return visit(nested, depth + 1)
			}
			return false
		}
		if (Array.isArray(value)) {
			return value.some((item) => visit(item, depth + 1))
		}
		if (typeof value !== 'object') return false
		const candidate = value as { type?: unknown; text?: unknown; command?: unknown }
		for (const key of ['type', 'command'] as const) {
			const name = candidate[key]
			if (typeof name !== 'string') continue
			if (!name.toLowerCase().startsWith('voice')) continue
			if (isAllowedVoiceName(key, name)) continue
			return true
		}
		for (const nested of Object.values(candidate)) {
			if (typeof nested === 'string' || (nested && typeof nested === 'object')) {
				if (visit(nested, depth + 1)) return true
			}
		}
		return false
	}
	return visit(raw, 0)
}

export function parseVoiceCallSignal(raw: unknown): VoiceCallSignal | null {
	const signal = voiceSignalFields(raw)
	return typeof signal?.callId === 'string' && typeof signal.sessionId === 'string' ? signal as VoiceCallSignal : null
}

export function isV4VoiceSignalText(text: unknown): boolean {
	return Number(voiceSignalFields(text)?.proto) === 4
}
