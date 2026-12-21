/**
 * A public seed that keeps the conversations the module record already holds for the same account. The entry gate runs again while the
 * app is open (every native ready event), and the record it replaces is the one other writers build the page state from. For the same
 * account, the conversation rows, the call list and the smart-account address are carried as they are. The rows hold what a conversation
 * holds: message bodies, each attachment's own content key, and the contact's public key and route fields. The account's private key and
 * recovery phrase are not carried. Another account carries nothing.
 */
export function keepConversations(seed: encrypt_keys_object, current: unknown): encrypt_keys_object {
	const held = (current as { profiles?: Array<Partial<profile>> } | null | undefined)?.profiles?.[0]
	const next = seed?.profiles?.[0]
	if (!held || !next) return seed
	if (String(held.keyID ?? '').trim().toLowerCase() !== String(next.keyID ?? '').trim().toLowerCase()) return seed
	if (Array.isArray(held.chats)) next.chats = held.chats
	if (Array.isArray(held.phoneCalls)) next.phoneCalls = held.phoneCalls
	if (held.aaAccount) next.aaAccount = held.aaAccount
	return seed
}

/** A row's content as a comparable string (the same rule as chatsFloor's sameJson: a row that cannot be serialized never matches another). */
const contentKeyOf = (row: unknown): string => {
	try {
		return JSON.stringify(row) ?? ''
	} catch {
		return `unserializable:${Math.random()}`
	}
}

const sameAccountKey = (a: unknown, b: unknown): boolean => {
	const x = String(a ?? '').trim().toLowerCase()
	return x !== '' && x === String(b ?? '').trim().toLowerCase()
}

/**
 * The chats a profile write keeps. `base` is the profile the write is built on (it may be an empty or older copy); `latest` is the
 * newest copy of the same account (the React profile). For the same account the rows are the union by address, and the latest copy's
 * row wins on an address, so an empty or older base never empties the chats of the latest copy. Another account keeps the base's rows only.
 */
export function chatsKeptForAccount<T extends { address?: unknown }>(
	base: { keyID?: unknown; chats?: T[] } | null | undefined,
	latest: { keyID?: unknown; chats?: T[] } | null | undefined,
): T[] | undefined {
	const baseChats = Array.isArray(base?.chats) ? base.chats : undefined
	if (!latest || !Array.isArray(latest.chats) || !sameAccountKey(base?.keyID, latest.keyID)) return baseChats
	if (!baseChats) return latest.chats
	const seen = new Set<string>()
	// 0.53.102: a row with no address is kept once, by content (as chatsFloor does), so the union never grows on every write
	const seenNoAddress = new Set<string>()
	const out: T[] = []
	for (const row of [...latest.chats, ...baseChats]) {
		const key = String(row?.address ?? '').trim().toLowerCase()
		if (key) {
			if (seen.has(key)) continue
			seen.add(key)
		} else {
			const content = contentKeyOf(row)
			if (seenNoAddress.has(content)) continue
			seenNoAddress.add(content)
		}
		out.push(row)
	}
	return out
}

/**
 * The record to store after an await in the start (the start read and the chat start run while the account record can change).
 * The module record holds the newest rows: the chats and call rows a write made during the await. For the same account that record is kept,
 * and only the update's beamio fields are applied to it. Another account stores the update as it is (no rows are carried across accounts).
 */
export function recordAfterAwait(update: encrypt_keys_object, current: unknown): encrypt_keys_object {
	const held = (current as { profiles?: Array<Partial<profile>> } | null | undefined)?.profiles?.[0]
	const next = update?.profiles?.[0]
	if (!held || !next || !sameAccountKey(held.keyID, next.keyID)) return update
	const kept = current as encrypt_keys_object
	kept.beamio = update.beamio
	return kept
}
