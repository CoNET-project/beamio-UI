import { afterUiUnlock, nativeUnlockedFromStatusReply, normalizeNativeReply, type UiUnlockNativeDeps } from './uiUnlockNative'

const EOA = '0x1111111111111111111111111111111111111111'
const P = '123456'

function deps(over: Partial<UiUnlockNativeDeps> & { sent?: Record<string, unknown>[] } = {}): UiUnlockNativeDeps & { sent: Record<string, unknown>[] } {
	const sent = over.sent ?? []
	return {
		sent,
		probe: over.probe ?? (async () => ({ answered: true, capabilities: ['wallet.passcode.v1'] })),
		send: over.send ?? (async (cmd) => {
			sent.push(cmd)
			return { type: 'ack', ok: true, result: { nativeLocked: true } }
		}),
		readCipher: over.readCipher,
		syncCipher: over.syncCipher,
		voice: over.voice,
	}
}

describe('afterUiUnlock after passcode retirement (no passcodeStatus / passcodeUnlock)', () => {
	test('browser continues without sending', async () => {
		const d = deps()
		expect(await afterUiUnlock({ shell: false, eoa: EOA, passcode: P }, d)).toBe('continue')
		expect(d.sent).toEqual([])
	})

	test('shell without cipher continues and sends no passcode command', async () => {
		const d = deps({
			readCipher: async () => null,
			syncCipher: async () => undefined,
		})
		expect(await afterUiUnlock({ shell: true, eoa: EOA, passcode: P }, d)).toBe('continue')
		expect(d.sent).toEqual([])
	})

	test('shell with v3 cipher syncs cipher+passcode only', async () => {
		const synced: Array<{ eoa: string; passcode: string }> = []
		const cipher = { eoa: EOA, v: 3, ct: 'x' }
		const d = deps({
			readCipher: async () => cipher,
			syncCipher: async (_c, eoa, passcode) => {
				synced.push({ eoa, passcode })
			},
		})
		expect(await afterUiUnlock({ shell: true, eoa: EOA, passcode: P }, d)).toBe('continue')
		expect(synced).toEqual([{ eoa: EOA, passcode: P }])
		expect(d.sent).toEqual([])
	})

	test('hello declaring wallet.passcode.v1 still never sends passcodeStatus/Unlock', async () => {
		const d = deps({
			probe: async () => ({ answered: true, capabilities: ['wallet.passcode.v1'] }),
			readCipher: async () => null,
		})
		await afterUiUnlock({ shell: true, eoa: EOA, passcode: P }, d)
		expect(d.sent.map((c) => c.type)).toEqual([])
	})

	test('shell unanswered still continues (no hold on missing hello)', async () => {
		const d = deps({
			probe: async () => ({ answered: false, capabilities: [] }),
			readCipher: async () => null,
		})
		expect(await afterUiUnlock({ shell: true, eoa: EOA, passcode: P }, d)).toBe('continue')
	})

	test('null eoa continues without send', async () => {
		const d = deps()
		expect(await afterUiUnlock({ shell: true, eoa: null, passcode: P }, d)).toBe('continue')
		expect(d.sent).toEqual([])
	})
})

describe('nativeUnlockedFromStatusReply / normalizeNativeReply (helpers retained)', () => {
	test('nativeLocked false unlocks', () => {
		expect(nativeUnlockedFromStatusReply({ type: 'ack', ok: true, result: { nativeLocked: false } })).toBe(true)
		expect(nativeUnlockedFromStatusReply({ type: 'ack', ok: true, result: { nativeLocked: true } })).toBe(false)
	})
	test('normalizeNativeReply fail closed', () => {
		expect(normalizeNativeReply(null)).toEqual({ ok: false, error: 'no_reply' })
		expect(normalizeNativeReply({ type: 'ack', ok: true, result: { match: true } })).toEqual({ ok: true, match: true, error: undefined })
	})
})
