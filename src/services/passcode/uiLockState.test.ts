import { reportUiLocked, uiUnlockStep, UI_LOCKED_COMMAND } from './uiLockState'

describe('uiLockState report (rev2 §3.2) after passcode retirement', () => {
	test('command body unchanged', () => {
		expect(UI_LOCKED_COMMAND).toEqual({ type: 'uiLockState', locked: true })
	})

	test('always refused: wallet.passcode.v1 removed (send path retained but unreachable)', async () => {
		const sent: unknown[] = []
		const out = await reportUiLocked(['wallet.passcode.v1'], async (c) => {
			sent.push(c)
			return { type: 'ack', ok: true }
		})
		expect(out).toEqual({ kind: 'refused', reason: 'capability_missing' })
		expect(sent).toEqual([])
	})

	test('undeclared still refused', async () => {
		const send = async () => ({ type: 'ack', ok: true })
		const out = await reportUiLocked(['identity.native-keys.v1'], send)
		expect(out).toEqual({ kind: 'refused', reason: 'capability_missing' })
	})

	test('uiUnlockStep helper retained', () => {
		expect(uiUnlockStep(true)).toBe('native_identity_check')
		expect(uiUnlockStep(false)).toBe('passcode_unlock')
	})
})
