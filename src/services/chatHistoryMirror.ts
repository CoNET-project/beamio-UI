/**
 * Chat history mirror — bridges the app's local `profile.chats[].messages` model with the
 * Beamio Chat SDK's encrypted fragmented IPFS history + on-chain head pointer
 * (ChatIndexRegistry). This lets a fresh device (after account delete/restore) rebuild the
 * conversation timeline by reading the on-chain pointer → decrypting the IPFS index.
 *
 * App restore must CREATE missing peer sessions when `profile.chats` is empty after recover;
 * merging into existing rows alone leaves the Chat list blank.
 *
 * Design: we persist the FULL rendered `ChatMessage` JSON as the history `body` and, on
 * restore, dedup-merge it back directly (never re-running `makeMessage`, which would flip a
 * JSON-with-sendId outbound message to `from:'them'`). `ChatMessage.from` already encodes the
 * direction, so restore is fully symmetric for both inbound and outbound.
 */
import type { HistoryEntry } from '@conet.project/chat-sdk'
import { appendWorkerHistory, appendWorkerHistoryAck } from './chatWorkerBridge'
import { isUnknownVoiceProtocolChatType, isV4VoiceSignalText } from '@/utils/voiceCallSignal'

/**
 * `voiceVerified` is a local marker written only by the chat ingestion gate (v70 §77). It never travels in history: a history
 * copy, a merge or a backfill strips it, so a row can only be marked by the gate.
 */
export const withoutLocalVoiceMarker = <T extends object>(msg: T): T => {
	if (!msg || typeof msg !== 'object' || !('voiceVerified' in msg)) return msg
	const copy = { ...(msg as Record<string, unknown>) }
	delete copy.voiceVerified
	return copy as T
}

/** Stable dedup key for a rendered chat message (mirrors `makeMessage` semantics). */
const messageDedupKey = (m: ChatMessage): string =>
	(m?.sendId && String(m.sendId)) ||
	(m?.id && !m.id.startsWith('tmp_') ? String(m.id) : '') ||
	(m?.createdAt != null ? String(m.createdAt) : '')

/**
 * Persist a single rendered `ChatMessage` (already merged into the local timeline) to the
 * encrypted history + on-chain pointer. Best-effort: failures never surface into the UI path.
 */
export const mirrorChatMessageToHistory = (
	peerEoa: string | undefined,
	msg: ChatMessage | undefined,
	dir: 'in' | 'out',
): void => {
	const peer = (peerEoa || '').toLowerCase()
	if (!peer || !msg || isV4VoiceSignalText(msg.text)) return
	msg = withoutLocalVoiceMarker(msg)
	// Skip local optimistic placeholders — the "sent" copy is mirrored once it settles.
	if (msg.id && msg.id.startsWith('tmp_') && msg.status !== 'sent') return
	const ts = Number(msg.createdAt)
	let body = ''
	try {
		body = JSON.stringify(msg)
	} catch {
		return
	}
	if (!body) return
	void appendWorkerHistory({
		peer,
		dir,
		ts: Number.isFinite(ts) ? ts : Date.now(),
		sendId: msg.sendId,
		body,
	})
}

/**
 * the same mirror, awaited: resolves true only when the worker ACKed the append (the library holds the message), false when it did not or the message is skipped. A copy that is mirrored with a
 * status other than `sent` for a local `tmp_` id is skipped by the rule above, so callers pass the settled copy (status `sent`).
 */
export const mirrorChatMessageToHistoryAck = async (peerEoa: string | undefined, msg: ChatMessage | undefined, dir: 'in' | 'out'): Promise<boolean> => {
	const peer = (peerEoa || '').toLowerCase()
	if (!peer || !msg || isV4VoiceSignalText(msg.text)) return false
	const clean = withoutLocalVoiceMarker(msg)
	if (clean.id && clean.id.startsWith('tmp_') && clean.status !== 'sent') return false
	const ts = Number(clean.createdAt)
	let body = ''
	try {
		body = JSON.stringify(clean)
	} catch {
		return false
	}
	if (!body) return false
	return appendWorkerHistoryAck({ peer, dir, ts: Number.isFinite(ts) ? ts : Date.now(), sendId: clean.sendId, body })
}

/**
 * a message held at first contact and released by "Verify and send" (retryHeldSend) settles as sent here, not in deliverText.
 * It is mirrored exactly like deliverText's success (dir 'out'). `statusBefore` is the status before this settle: a message that was
 * already 'sent' is not mirrored again. Returns whether a mirror was issued. Nothing but the message object goes to the worker; no log line.
 */
export const mirrorVerifiedHeldSend = (
	peerEoa: string | undefined,
	settled: ChatMessage | undefined,
	statusBefore: string | undefined,
): boolean => {
	if (!settled || settled.status !== 'sent' || statusBefore === 'sent') return false
	mirrorChatMessageToHistory(peerEoa, settled, 'out')
	return true
}

/**
 * Repair the encrypted history mirror from messages that are still present in the
 * current device's chat session. Only sendId-backed messages are eligible: the
 * worker can de-duplicate those safely without guessing whether two legacy
 * messages with the same timestamp are identical.
 */
export const backfillChatMessagesToHistory = (
	peerEoa: string | undefined,
	messages: ChatMessage[] | undefined,
): void => {
	if (!peerEoa || !Array.isArray(messages)) return
	for (const message of messages) {
		if (!message?.sendId) continue
		mirrorChatMessageToHistory(peerEoa, message, message.from === 'me' ? 'out' : 'in')
	}
}

/** The chat message a history entry holds, or null when the entry holds none. */
export const historyEntryMessage = (entry: HistoryEntry | undefined): ChatMessage | null => {
	if (!entry || typeof entry.body !== 'string' || !entry.body) return null
	let parsed: ChatMessage | null = null
	try {
		parsed = JSON.parse(entry.body) as ChatMessage
	} catch {
		parsed = null
	}
	if (!parsed || typeof parsed !== 'object') return null
	// Drop V4 control/callback text and unknown voice* frames. The walk starts at the stored message body string (layer 0:
	// the body object is layer 1, its text layer 2), the same layering as the live line (App addNewMessage).
	if (isV4VoiceSignalText(parsed.text) || isUnknownVoiceProtocolChatType(entry.body)) {
		return null
	}
	// The local voice marker never comes from history (v70 §77).
	parsed = withoutLocalVoiceMarker(parsed)

	// Backfill direction/timestamp from the history envelope when the body omits them.
	if (parsed.from !== 'me' && parsed.from !== 'them') {
		parsed.from = entry.dir === 'out' ? 'me' : 'them'
	}
	if (parsed.createdAt == null && Number.isFinite(entry.ts)) parsed.createdAt = entry.ts
	if (!parsed.id) parsed.id = String(parsed.createdAt ?? entry.ts ?? Date.now())
	if (parsed.status == null) parsed.status = 'sent'
	return messageDedupKey(parsed) ? parsed : null
}

/** The entries whose message is in `messages` (added by a merge, or there already). */
export const historyEntriesHeld = (messages: ChatMessage[] | undefined, entries: HistoryEntry[]): HistoryEntry[] => {
	const keys = new Set((Array.isArray(messages) ? messages : []).map((m) => messageDedupKey(m)).filter(Boolean))
	return entries.filter((entry) => {
		const message = historyEntryMessage(entry)
		return !!message && keys.has(messageDedupKey(message))
	})
}

/**
 * Merge decrypted history entries (from a `historyBuffer` batch) into an existing message
 * list, deduping by sendId/id/createdAt and preserving each entry's own `from` direction.
 * Returns a new sorted array; entries already present are ignored (local copy wins).
 */
export const mergeHistoryEntriesIntoMessages = (
	existing: ChatMessage[] | undefined,
	entries: HistoryEntry[] | undefined,
): { messages: ChatMessage[]; added: number } => {
	const base = Array.isArray(existing) ? existing.slice() : []
	if (!entries || entries.length === 0) return { messages: base, added: 0 }

	const seen = new Set<string>()
	for (const m of base) {
		const key = messageDedupKey(m)
		if (key) seen.add(key)
	}

	let added = 0
	for (const entry of entries) {
		const parsed = historyEntryMessage(entry)
		if (!parsed) continue

		const key = messageDedupKey(parsed)
		if (!key || seen.has(key)) continue
		seen.add(key)
		base.push(parsed)
		added += 1
	}

	if (added > 0) base.sort((a, b) => (a?.createdAt || 0) - (b?.createdAt || 0))
	return { messages: base, added }
}
