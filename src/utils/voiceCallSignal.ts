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
 * Plaintext chat whose nested `type` looks like a voice* protocol frame but is
 * not one of the six signals and not a chat voice bar (`voice_message_v1`).
 * Same four-layer `text` walk as {@link voiceSignalFields}; does not read `voiceMessage`.
 */
export function isUnknownVoiceProtocolChatType(raw: unknown): boolean {
	let value: unknown = raw
	for (let depth = 0; depth < 4; depth += 1) {
		if (typeof value === 'string') {
			try {
				value = JSON.parse(value)
			} catch {
				return false
			}
		}
		if (!value || typeof value !== 'object') return false
		const candidate = value as { type?: unknown; text?: unknown }
		if (typeof candidate.type === 'string') {
			if (KNOWN_VOICE_CALL_SIGNAL_TYPES.has(candidate.type as VoiceCallSignal['type'])) return false
			if (candidate.type === 'voice_message_v1') return false
			if (candidate.type.startsWith('voice')) return true
		}
		if (typeof candidate.text !== 'string') return false
		value = candidate.text
	}
	return false
}

export function parseVoiceCallSignal(raw: unknown): VoiceCallSignal | null {
	const signal = voiceSignalFields(raw)
	return typeof signal?.callId === 'string' && typeof signal.sessionId === 'string' ? signal as VoiceCallSignal : null
}

export function isV4VoiceSignalText(text: unknown): boolean {
	return Number(voiceSignalFields(text)?.proto) === 4
}
