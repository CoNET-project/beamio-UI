import { afterUiUnlock, type UiUnlockNativeDeps } from './uiUnlockNative'

// An account mismatch found by the vault unlock is the existing 'mismatch' outcome in the browser and in the shell alike;
// nothing is synced. A match (or no identity answer from an older caller) keeps the previous outcome.
const EOA = '0x1111111111111111111111111111111111111111'
const P = '123456'

function deps(): UiUnlockNativeDeps & { synced: string[] } {
	const synced: string[] = []
	return {
		synced,
		probe: async () => ({ answered: true, capabilities: ['wallet.passcode.v1'] }),
		send: async () => ({ type: 'ack', ok: true, result: { nativeLocked: true } }),
		readCipher: async () => ({ eoa: EOA, v: 3, ct: 'x' }),
		syncCipher: async (_cipher, eoa) => {
			synced.push(eoa)
		},
		voice: undefined,
	} as unknown as UiUnlockNativeDeps & { synced: string[] }
}

describe('afterUiUnlock: the vault identity mismatch', () => {
	test('browser: mismatch is returned, nothing is sent', async () => {
		const d = deps()
		expect(await afterUiUnlock({ shell: false, eoa: EOA, passcode: P, identity: 'mismatch' }, d)).toBe('mismatch')
		expect(d.synced).toEqual([])
	})

	test('shell with a v3 cipher: mismatch is returned and the cipher is not synced', async () => {
		const d = deps()
		expect(await afterUiUnlock({ shell: true, eoa: EOA, passcode: P, identity: 'mismatch' }, d)).toBe('mismatch')
		expect(d.synced).toEqual([])
	})

	test('control: a match in the shell with a v3 cipher continues and syncs once', async () => {
		const d = deps()
		expect(await afterUiUnlock({ shell: true, eoa: EOA, passcode: P, identity: 'match' }, d)).toBe('continue')
		expect(d.synced).toEqual([EOA])
	})

	test('an older caller without an identity answer keeps the previous outcome', async () => {
		const d = deps()
		expect(await afterUiUnlock({ shell: false, eoa: EOA, passcode: P }, d)).toBe('continue')
	})
})
