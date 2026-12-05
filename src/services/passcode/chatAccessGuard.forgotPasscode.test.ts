/**
 * D stage 3, F6 chat-access part (REVIEW-D-r2 §三 F6, §六 test 1): forgot passcode goes to onboarding without a reload, and the chat
 * is not refused afterwards. The forgot handler (AppEntryGate forgotPasscodeToOnboarding) clears the guard with passcodeOn = false: the
 * lock is dropped, not kept. A sign-out keeps the lock (passcodeOn = true), which must stay as it is.
 */
import {
	chatAccessRefused,
	clearChatAccessState,
	getChatAccessState,
	lockChatAccess,
	type ChatAccessKind,
} from './chatAccessGuard'

const KINDS: ChatAccessKind[] = ['send', 'history_read', 'history_load', 'local_read']

describe('F6: forgot passcode clears the chat-access lock', () => {
	beforeEach(() => {
		clearChatAccessState(false)
	})

	it('a locked chat refuses every chat operation', () => {
		lockChatAccess()
		expect(getChatAccessState().locked).toBe(true)
		for (const kind of KINDS) expect(chatAccessRefused(kind)).toBe(true)
	})

	it('the forgot path (passcodeOn = false) leaves the chat accepting every operation, with no reload', () => {
		lockChatAccess()
		clearChatAccessState(false)
		expect(getChatAccessState().locked).toBe(false)
		for (const kind of KINDS) expect(chatAccessRefused(kind)).toBe(false)
	})

	it('a sign-out with a passcode on keeps the lock (the forgot path does not change it)', () => {
		lockChatAccess()
		clearChatAccessState(true)
		expect(getChatAccessState().locked).toBe(true)
		for (const kind of KINDS) expect(chatAccessRefused(kind)).toBe(true)
	})
})
