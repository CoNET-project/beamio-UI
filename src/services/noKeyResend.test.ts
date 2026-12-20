/**
 * H27: the one silent resend on no_key. Each condition on its own holds the resend; all of them together send it once per account.
 */
import { decideNoKeyResend, NoKeyResendOnce, pageAccountStable, syncInFlight, type ResendFacts } from './noKeyResend'

const ALL_OK: ResendFacts = {
	walletEoaNoKey: true,
	rereadAbsent: true,
	identityNoKey: true,
	kPresent: undefined,
	secretReady: true,
	accountMatches: true,
	signedOut: false,
	locked: false,
	unchangedAfterReads: true,
	inFlight: false,
}

describe('decideNoKeyResend', () => {
	it('sends when every fact holds', () => {
		expect(decideNoKeyResend(ALL_OK)).toBe('send')
		expect(decideNoKeyResend({ ...ALL_OK, kPresent: false })).toBe('send')
	})

	it('holds when walletEoaAddress is not an explicit no_key (not_ready, unanswered, a read that failed)', () => {
		expect(decideNoKeyResend({ ...ALL_OK, walletEoaNoKey: false })).toBe('hold')
	})

	it('holds when the second read (rereadNativeAccountState) is not absent', () => {
		expect(decideNoKeyResend({ ...ALL_OK, rereadAbsent: false })).toBe('hold')
	})

	it('holds when identityPublic is not an explicit no_key (locked, not_ready, no answer)', () => {
		expect(decideNoKeyResend({ ...ALL_OK, identityNoKey: false })).toBe('hold')
	})

	it('holds when kPresent is true: the native layer holds the key, recovery entry only', () => {
		expect(decideNoKeyResend({ ...ALL_OK, kPresent: true })).toBe('hold')
	})

	it('holds when the page copy is not usable (no valid phrase, a passcode not held)', () => {
		expect(decideNoKeyResend({ ...ALL_OK, secretReady: false })).toBe('hold')
	})

	it('holds when the copy is for another account', () => {
		expect(decideNoKeyResend({ ...ALL_OK, accountMatches: false })).toBe('hold')
	})

	it('holds when signed out or locked', () => {
		expect(decideNoKeyResend({ ...ALL_OK, signedOut: true })).toBe('hold')
		expect(decideNoKeyResend({ ...ALL_OK, locked: true })).toBe('hold')
	})

	it('holds when the account changed during the reads, or a send for it is in flight', () => {
		expect(decideNoKeyResend({ ...ALL_OK, unchangedAfterReads: false })).toBe('hold')
		expect(decideNoKeyResend({ ...ALL_OK, inFlight: true })).toBe('hold')
	})
})

describe('NoKeyResendOnce', () => {
	it('the first take for an account wins, a second trigger (concurrent or later) gets false', () => {
		const once = new NoKeyResendOnce()
		expect(once.take('0xAbC')).toBe(true)
		expect(once.take('0xabc')).toBe(false)
	})

	it('another account has its own single resend', () => {
		const once = new NoKeyResendOnce()
		expect(once.take('0x1')).toBe(true)
		expect(once.take('0x2')).toBe(true)
	})
})

describe('F1: the page account is stable across the reads', () => {
	const base = { current: '0xAAA', before: '0xaaa', after: '0xaaa', genBefore: 3, genAfter: 3 }
	it('the same account before and after, equal to the copy account, same generation: stable', () => {
		expect(pageAccountStable(base)).toBe(true)
	})
	it('the account changed during the reads: not stable (a resend would go to another account)', () => {
		expect(pageAccountStable({ ...base, after: '0xbbb' })).toBe(false)
	})
	it('no account before the reads, or the copy is for another account: not stable', () => {
		expect(pageAccountStable({ ...base, before: null, after: null })).toBe(false)
		expect(pageAccountStable({ ...base, current: '0xccc' })).toBe(false)
	})
	it('the entry generation changed during the reads: not stable', () => {
		expect(pageAccountStable({ ...base, genAfter: 4 })).toBe(false)
	})
})

describe('F2: an in-flight sync holds the resend', () => {
	it('a syncing state is in flight; any other state is not', () => {
		expect(syncInFlight({ kind: 'syncing' })).toBe(true)
		expect(syncInFlight({ kind: 'idle' })).toBe(false)
		expect(syncInFlight({ kind: 'synced' })).toBe(false)
	})
	it('the decision holds while a send is in flight', () => {
		expect(decideNoKeyResend({ ...ALL_OK, inFlight: true })).toBe('hold')
	})
})

describe('F3: the lock state holds the resend', () => {
	it('a locked page holds the resend', () => {
		expect(decideNoKeyResend({ ...ALL_OK, locked: true })).toBe('hold')
	})
})
