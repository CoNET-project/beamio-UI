import { shellNotReadyWaitReason } from './shellNotReadyWait'

const WAIT = /wait and retry, no creation, recovery or import entry/

describe('shell guard: any walletStatus that is not an explicit no_key waits (2026-11-21)', () => {
	// Key-only and read-failure rules: not_ready is no longer held (the onboarding rules decide, data kept); a passcode account still waits
	test('not_ready is not held; not_ready of a passcode account waits', () => {
		expect(shellNotReadyWaitReason({ isShell: true, walletStatus: 'not_ready', presence: 'no_account' })).toBeNull()
		expect(shellNotReadyWaitReason({ isShell: true, walletStatus: 'not_ready', presence: 'no_account', notReadyReason: 'passcode_not_provided' })).toMatch(WAIT)
	})

	test('every non-no_key status waits when the page holds no valid mnemonic', () => {
		for (const walletStatus of ['unknown', 'unavailable', 'timeout', 'read_failed', 'not_reported', 'locked', 'unlocked']) {
			for (const presence of ['no_account', 'undetermined']) {
				expect(shellNotReadyWaitReason({ isShell: true, walletStatus, presence })).toMatch(WAIT)
			}
		}
	})

	test('an explicit no_key is not held here (the existing onboarding path)', () => {
		expect(shellNotReadyWaitReason({ isShell: true, walletStatus: 'no_key', presence: 'no_account' })).toBeNull()
	})

	test('a valid mnemonic on the page (has_account) is not held, whatever the native status', () => {
		for (const walletStatus of ['not_ready', 'locked', 'unlocked', 'unknown']) {
			expect(shellNotReadyWaitReason({ isShell: true, walletStatus, presence: 'has_account' })).toBeNull()
		}
	})

	test('a browser is never held by this guard', () => {
		expect(shellNotReadyWaitReason({ isShell: false, walletStatus: 'not_ready', presence: 'no_account' })).toBeNull()
	})

	test('not_ready + key_only is not held (the onboarding rules are the caller)', () => {
		expect(
			shellNotReadyWaitReason({
				isShell: true,
				walletStatus: 'not_ready',
				presence: 'no_account',
				notReadyReason: 'key_only',
			}),
		).toBeNull()
		expect(
			shellNotReadyWaitReason({
				isShell: true,
				walletStatus: 'not_ready',
				presence: 'undetermined',
				notReadyReason: 'key_only',
			}),
		).toBeNull()
	})

	test('every other not_ready reason is not held either', () => {
		for (const notReadyReason of ['unreadable', 'g1_uninitialized', undefined, null, '']) {
			expect(
				shellNotReadyWaitReason({
					isShell: true,
					walletStatus: 'not_ready',
					presence: 'no_account',
					notReadyReason: notReadyReason as string | null | undefined,
				}),
			).toBeNull()
		}
	})
})
