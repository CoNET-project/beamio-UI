/**
 * @jest-environment node
 */
/**
 * C20 (decision 12): after a cold start, the first entry to /home always syncs the page mnemonic to the shell;
 * a passcode account that is not unlocked does not enter /home; a pending cipher sync is resent with its passcode.
 */
import {
	afterCipherSync,
	decideFirstHomeSync,
	decideValidCipherRoute,
	firstHomeNeedsRetry,
	heldPasscodeFor,
	holdPasscodeForSync,
	isCipherConfirmed,
	markCipherConfirmed,
	releasePasscodeForSync,
	resetColdStartSyncForTests,
	runFirstHomeSyncOnce,
	setFirstHomeSyncHandler,
	shouldHandOverCipher,
} from './coldStartSync'

const EOA = '0x9858effd232b4033e47d90003d41ec34ecaeda94'
const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
const CIPHER = { v: 3, mode: 'passcode', alg: 'AES-256-GCM', kdf: 'argon2id/m=32768/t=3/p=1/dkLen=32', salt: 'AA==', iv: 'AA==', ct: 'CT-1', eoa: EOA }
beforeEach(() => resetColdStartSyncForTests())

describe('C20 valid_cipher route (decision 12: not unlocked, no /home)', () => {
	it('a passcode account that is not unlocked is held on the lock, never routed to /home', () => {
		expect(decideValidCipherRoute(false)).toBe('lock')
	})
	it('after the unlock in this session the account goes to /home', () => {
		expect(decideValidCipherRoute(true)).toBe('home')
	})
})

describe('C20 first /home entry decision', () => {
	const base = { shell: true, pathA: 'idle' as const, alreadyConfirmed: false, heldPasscode: undefined as string | undefined }

	it('not a shell: nothing is sent', () => {
		expect(decideFirstHomeSync({ ...base, shell: false, page: { kind: 'valid', eoa: EOA, phrase: PHRASE } })).toMatchObject({ kind: 'skip', reason: 'not_shell' })
	})
	it('Path A owns the handoff (pending, syncing, failed, awaiting_init, ready): Path A sends, the gate does not', () => {
		for (const pathA of ['pending', 'syncing', 'failed', 'awaiting_init', 'ready'] as const) {
			expect(decideFirstHomeSync({ ...base, pathA, page: { kind: 'valid', eoa: EOA, phrase: PHRASE } })).toMatchObject({ kind: 'skip', reason: 'path_a_owns' })
		}
	})
	it('a plaintext page mnemonic is sent as plaintext on the first entry', () => {
		expect(decideFirstHomeSync({ ...base, page: { kind: 'valid', eoa: EOA, phrase: PHRASE } })).toEqual({ kind: 'send_plain', eoa: EOA, phrase: PHRASE })
	})
	it('a plaintext mnemonic already confirmed in this process is not sent again (it is already on the shell)', () => {
		expect(decideFirstHomeSync({ ...base, alreadyConfirmed: true, page: { kind: 'valid', eoa: EOA, phrase: PHRASE } })).toMatchObject({ kind: 'skip', reason: 'confirmed' })
	})
	it('a passcode account whose cipher is unlocked in this session is sent as cipher plus passcode', () => {
		expect(decideFirstHomeSync({ ...base, heldPasscode: '482913', page: { kind: 'valid_cipher', eoa: EOA, cipher: CIPHER } })).toEqual({
			kind: 'send_cipher',
			eoa: EOA,
			cipher: CIPHER,
			passcode: '482913',
		})
	})
	it('a passcode account with no passcode in memory cannot be sent: it is held, never a cipher without passcode', () => {
		expect(decideFirstHomeSync({ ...base, page: { kind: 'valid_cipher', eoa: EOA, cipher: CIPHER } })).toMatchObject({ kind: 'hold', reason: 'passcode_not_in_memory' })
	})
	it('a passcode cipher already confirmed is not sent again', () => {
		expect(decideFirstHomeSync({ ...base, alreadyConfirmed: true, heldPasscode: '482913', page: { kind: 'valid_cipher', eoa: EOA, cipher: CIPHER } })).toMatchObject({ kind: 'skip', reason: 'confirmed' })
	})
	it('an unknown page read is retried, never silently dropped', () => {
		expect(decideFirstHomeSync({ ...base, page: { kind: 'unknown' } })).toMatchObject({ kind: 'retry', reason: 'page_unknown' })
	})
	it('no page mnemonic at all: nothing to send here (the native pre-read path decides)', () => {
		expect(decideFirstHomeSync({ ...base, page: { kind: 'none' } })).toMatchObject({ kind: 'none', reason: 'no_page_mnemonic' })
	})
})

// C21 (decision 18): the hold is {ciphertext, passcode}; it is used only for the same ciphertext and is released by every end of its use.
describe('C21 passcode hold for a pending cipher sync (in memory only, bound to its ciphertext)', () => {
	it('holds the passcode for an account until released; the account key is normalised', () => {
		holdPasscodeForSync(EOA.toUpperCase().replace('0X', '0x'), '482913', 'CT-1')
		expect(heldPasscodeFor(EOA, 'CT-1')).toBe('482913')
		releasePasscodeForSync(EOA)
		expect(heldPasscodeFor(EOA, 'CT-1')).toBeUndefined()
	})
	it('the passcode is returned only for the ciphertext it was held with; a different ciphertext discards it', () => {
		holdPasscodeForSync(EOA, '482913', 'CT-1')
		expect(heldPasscodeFor(EOA, 'CT-2')).toBeUndefined()
		// the mismatch dropped the hold: the same ciphertext no longer finds it
		expect(heldPasscodeFor(EOA, 'CT-1')).toBeUndefined()
	})
	it('a synced cipher releases the hold and is recorded as confirmed', () => {
		holdPasscodeForSync(EOA, '482913', 'CT-1')
		afterCipherSync(EOA, 'CT-1', '482913', { kind: 'synced' })
		expect(heldPasscodeFor(EOA, 'CT-1')).toBeUndefined()
		expect(isCipherConfirmed(EOA, 'CT-1')).toBe(true)
	})
	it('a cipher sync that may still succeed keeps the passcode held for the resend', () => {
		afterCipherSync(EOA, 'CT-1', '482913', { kind: 'failed', retryable: true })
		expect(heldPasscodeFor(EOA, 'CT-1')).toBe('482913')
		expect(isCipherConfirmed(EOA, 'CT-1')).toBe(false)
	})
	it('an unavailable bridge keeps the passcode held as well', () => {
		afterCipherSync(EOA, 'CT-1', '482913', { kind: 'unavailable' })
		expect(heldPasscodeFor(EOA, 'CT-1')).toBe('482913')
	})
	it('a terminal refusal (closed code) releases the passcode: it is not kept for a refused sync (C21)', () => {
		holdPasscodeForSync(EOA, '482913', 'CT-1')
		afterCipherSync(EOA, 'CT-1', '482913', { kind: 'failed', retryable: false })
		expect(heldPasscodeFor(EOA, 'CT-1')).toBeUndefined()
		// a refusal is not a confirmation either (C21: the outcome object decides, not its truthiness)
		expect(isCipherConfirmed(EOA, 'CT-1')).toBe(false)
	})
	it('a store-only (no passcode) cipher never holds a passcode', () => {
		afterCipherSync(EOA, 'CT-1', undefined, { kind: 'failed', retryable: true })
		expect(heldPasscodeFor(EOA, 'CT-1')).toBeUndefined()
	})
	it('the confirmed ledger is keyed by account and ciphertext', () => {
		markCipherConfirmed(EOA, 'CT-1')
		expect(isCipherConfirmed(EOA, 'CT-1')).toBe(true)
		expect(isCipherConfirmed(EOA, 'CT-2')).toBe(false)
		expect(isCipherConfirmed('0x' + '1'.repeat(40), 'CT-1')).toBe(false)
	})
})

describe('C20 a first-entry answer that is not final is asked again (the Home effect runs before the gate registers its handler)', () => {
	it('retry and none (no handler yet) are asked again; done and skip are final', () => {
		expect(firstHomeNeedsRetry('retry')).toBe(true)
		expect(firstHomeNeedsRetry('none')).toBe(true)
		expect(firstHomeNeedsRetry('done')).toBe(false)
		expect(firstHomeNeedsRetry('skip')).toBe(false)
	})
	it('a handler registered later is used: none is not marked done', async () => {
		resetColdStartSyncForTests()
		await expect(runFirstHomeSyncOnce()).resolves.toBe('none')
		const handler = jest.fn(async () => 'done' as const)
		setFirstHomeSyncHandler(handler)
		await expect(runFirstHomeSyncOnce()).resolves.toBe('done')
	})
})

describe('C20 unlock cipher sync hand-over (a failed passcode sync is resent with its passcode)', () => {
	it('a failed-but-retryable or unavailable unlock sync is handed over with its passcode', () => {
		expect(shouldHandOverCipher({ kind: 'failed', retryable: true })).toBe(true)
		expect(shouldHandOverCipher({ kind: 'unavailable' })).toBe(true)
	})
	it('a confirmed sync, a closed refusal and a superseded answer are not handed over', () => {
		expect(shouldHandOverCipher({ kind: 'synced' })).toBe(false)
		expect(shouldHandOverCipher({ kind: 'failed', retryable: false })).toBe(false)
		expect(shouldHandOverCipher({ kind: 'superseded' })).toBe(false)
	})
})

describe('C20 first entry runs once per process; an unknown read is retried', () => {
	it('the handler runs once after a done answer; later entries do nothing', async () => {
		const handler = jest.fn(async () => 'done' as const)
		setFirstHomeSyncHandler(handler)
		await expect(runFirstHomeSyncOnce()).resolves.toBe('done')
		await expect(runFirstHomeSyncOnce()).resolves.toBe('skip')
		expect(handler).toHaveBeenCalledTimes(1)
	})
	it('a retry answer keeps the first entry open: the next call asks again', async () => {
		const handler = jest.fn<Promise<'done' | 'retry'>, []>().mockResolvedValueOnce('retry').mockResolvedValueOnce('done')
		setFirstHomeSyncHandler(handler)
		await expect(runFirstHomeSyncOnce()).resolves.toBe('retry')
		await expect(runFirstHomeSyncOnce()).resolves.toBe('done')
		expect(handler).toHaveBeenCalledTimes(2)
	})
	it('no handler registered: nothing is marked done, a later registration still sends', async () => {
		await expect(runFirstHomeSyncOnce()).resolves.toBe('none')
		const handler = jest.fn(async () => 'done' as const)
		setFirstHomeSyncHandler(handler)
		await expect(runFirstHomeSyncOnce()).resolves.toBe('done')
		expect(handler).toHaveBeenCalledTimes(1)
	})
})
