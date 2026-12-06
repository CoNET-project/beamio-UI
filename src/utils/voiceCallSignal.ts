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

const UNKNOWN_VOICE_MAX_DEPTH = 8
const BASE64_COMPACT = /^[A-Za-z0-9+/]+={0,2}$/

/** Match Android `parseJson`: only objects/arrays, never bare scalars. */
function parseJsonObjectOrArray(text: string): unknown | null {
	const trimmed = text.trim()
	if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return null
	try {
		return JSON.parse(trimmed)
	} catch {
		return null
	}
}

/**
 * Match Android `decodeBase64Utf8` (BeamioVoiceInboundGuard.kt L92–97).
 * Avoid `TextDecoder({ fatal: true })` — jsdom/Jest can throw on valid UTF-8 JSON bytes.
 */
function decodeBase64Utf8(text: string): string | null {
	const compact = text.replace(/\s+/g, '')
	if (!compact || compact.length % 4 !== 0 || !BASE64_COMPACT.test(compact)) return null
	try {
		if (typeof Buffer !== 'undefined') {
			return Buffer.from(compact, 'base64').toString('utf8')
		}
		const binary = atob(compact)
		const bytes = new Uint8Array(binary.length)
		for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
		return new TextDecoder('utf-8').decode(bytes)
	} catch {
		return null
	}
}

/**
 * Plaintext chat whose nested `type` looks like a voice* protocol frame but is
 * not one of the six signals and not a chat voice bar (`voice_message_v1`).
 * Aligned with Android `BeamioVoiceInboundGuard` / iOS `BeamioVoiceMailboxGuard`:
 * lowercase `voice` prefix, depth 8, allow-list names case-sensitive, JSON + base64 nesting.
 * Does not read `voiceMessage`.
 */
export function isUnknownVoiceProtocolChatType(raw: unknown): boolean {
	const visit = (value: unknown, depth: number): boolean => {
		// Depth budget 8 (0..7). At depth >= 8 refuse the whole frame (strict, matches iOS).
		if (depth >= UNKNOWN_VOICE_MAX_DEPTH) return true
		if (value == null) return false
		if (typeof value === 'string') {
			const trimmed = value.trim()
			const asJson = parseJsonObjectOrArray(trimmed)
			if (asJson != null) return visit(asJson, depth + 1)
			const decoded = decodeBase64Utf8(trimmed)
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
			if (key === 'type' && name === 'voice_message_v1') continue
			if (KNOWN_VOICE_CALL_SIGNAL_TYPES.has(name as VoiceCallSignal['type'])) continue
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
