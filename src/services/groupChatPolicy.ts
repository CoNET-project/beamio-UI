/** Group chat is temporarily unavailable across the shared PWA surface. */
export const GROUP_CHAT_ENABLED = false
export const GROUP_CHAT_DISABLED_MESSAGE = 'Group chat is currently unavailable.'

export function assertGroupChatEnabled(): void {
	if (!GROUP_CHAT_ENABLED) throw new Error('group_chat_disabled')
}
