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
