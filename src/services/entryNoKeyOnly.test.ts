/** @jest-environment node */
/**
 * SPEC-v5 §8.4 (J395, 0.53.83): the PWA entry for a record with a private key and no mnemonic (W13), a mnemonic account (W14),
 * the cold-start route against an old shell's retired key_only reason (W15), and the bytes of the page-record fixture (W16).
 * Decision-level checks; the App runtime cases are in App.keyOnlyPreread.test.tsx and App.onboardGapRepro.test.tsx.
 * SYNTHETIC values only: the BIP-39 public test vector is not a user's phrase.
 */
import { createHash } from 'crypto'
import { readFileSync } from 'fs'
import { join } from 'path'
import { holdsBrowserStart } from '../utils/browserStartHold'
import { nativeStartRoute } from './accountJudgement'
import { parseWalletStatusResult } from './accountPresence'

const FIXTURE = join(__dirname, '__fixtures__', 'keyonly-removal', 'page-record-private-key-only.synthetic.json')
// sha256 of the fixture bytes, taken at HEAD f80f3d3e before the 0.53.83 change (receipt, W16 baseline)
const FIXTURE_SHA256_BASELINE = '2efa6061bd6b866312b3cbc9b95ab6e08a23821fcf547f5eeb36dd217a6c3e9f'

const EOA = '0x9858effd232b4033e47d90003d41ec34ecaeda94'
const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
const isAddr = (v: string) => /^0x[0-9a-fA-F]{40}$/.test(v)

const keyOnlyRecord = () => JSON.parse(readFileSync(FIXTURE, 'utf8')) as encrypt_keys_object
const mnemonicRecord = () => ({ profiles: [{ keyID: EOA, isPrimary: true }], mnemonicPhrase: PHRASE, beamio: { accountName: 'synthtag' } }) as unknown as encrypt_keys_object
const mnemonicWithOldKeyRecord = () => ({ profiles: [{ keyID: EOA, isPrimary: true, privateKeyArmor: `0x${'11'.repeat(32)}` }], mnemonicPhrase: PHRASE, beamio: { accountName: 'synthtag' } }) as unknown as encrypt_keys_object

const base = { walletState: 'not_reported' as const, hasKey: true as const, passcodePending: false }

describe('W13: a record with a private key and no mnemonic is not an account', () => {
	it('browser: the start holds it (no entry); the entry gate decides', () => {
		expect(holdsBrowserStart(keyOnlyRecord(), false)).toBe(true)
	})

	it('shell: the start does not hold here (the shell decides elsewhere); the route on a native absent pre-read is onboarding, not the home', () => {
		expect(holdsBrowserStart(keyOnlyRecord(), true)).toBe(false)
		const out = nativeStartRoute({ ...base, pre: { kind: 'absent' }, walletStatus: 'not_ready', notReadyReason: 'unreadable' })
		expect(out).toEqual({ route: 'onboard', reason: 'confirmed_absent' })
		expect(out.route).not.toBe('restore')
	})

	it('the retired key_only reason gives the same onboarding and no reason of its own', () => {
		const out = nativeStartRoute({ ...base, pre: { kind: 'absent' }, walletStatus: 'not_ready', notReadyReason: 'key_only' })
		expect(out).toEqual({ route: 'onboard', reason: 'confirmed_absent' })
		expect(out.reason).not.toBe('key_only')
	})
})

describe('W14: an account with a valid mnemonic is not affected', () => {
	it('a mnemonic record is not held, with or without the old private key field', () => {
		expect(holdsBrowserStart(mnemonicRecord(), false)).toBe(false)
		expect(holdsBrowserStart(mnemonicWithOldKeyRecord(), false)).toBe(false)
	})

	it('a valid pre-read restores the account, with or without a retired reason from the shell', () => {
		expect(nativeStartRoute({ ...base, pre: { kind: 'valid' }, walletStatus: 'not_ready', notReadyReason: 'key_only' })).toEqual({ route: 'restore', reason: 'pre_valid' })
		expect(nativeStartRoute({ ...base, pre: { kind: 'valid' }, walletStatus: 'not_ready', notReadyReason: 'unreadable' })).toEqual({ route: 'restore', reason: 'pre_valid' })
	})
})

describe('W15: the cold-start route depends on the mnemonic only, against a retired key_only reason', () => {
	const pres = [{ kind: 'valid' }, { kind: 'absent' }, { kind: 'unknown', reason: 'read_error' }, { kind: 'locked' }, { kind: 'cipher' }] as const
	const walletStates = ['present', 'absent', 'locked', 'not_ready', 'unknown', 'timeout', 'not_reported'] as const
	const hasKeys = [true, false, 'not_reported', 'unknown'] as const

	it('the retired key_only reason routes exactly as the unreadable reason, for every pre-read and walletState and hasKey', () => {
		for (const pre of pres) {
			for (const walletState of walletStates) {
				for (const hasKey of hasKeys) {
					const withRetired = nativeStartRoute({ pre, walletState, hasKey, walletStatus: 'not_ready', notReadyReason: 'key_only' })
					const withUnreadable = nativeStartRoute({ pre, walletState, hasKey, walletStatus: 'not_ready', notReadyReason: 'unreadable' })
					expect(withRetired).toEqual(withUnreadable)
				}
			}
		}
	})

	it('only a valid mnemonic from the pre-read enters the home', () => {
		for (const pre of pres) {
			for (const walletState of walletStates) {
				for (const hasKey of hasKeys) {
					const out = nativeStartRoute({ pre, walletState, hasKey, walletStatus: 'not_ready', notReadyReason: 'key_only' })
					expect(out.route === 'restore').toBe(pre.kind === 'valid')
				}
			}
		}
	})

	it('the parse of the retired value is no reason: not unreadable, with no explicit field', () => {
		const out = parseWalletStatusResult({ status: 'not_ready', notReadyReason: 'key_only' }, isAddr)
		expect(out).toEqual({ status: 'not_ready' })
		expect(Object.keys(out)).not.toContain('unreadableExplicit')
	})
})

describe('W16: the page-record fixture is unchanged by the decision', () => {
	it('the fixture bytes are the baseline taken before the change', () => {
		const digest = createHash('sha256').update(readFileSync(FIXTURE)).digest('hex')
		expect(digest).toBe(FIXTURE_SHA256_BASELINE)
	})

	it('the decisions leave the record and its bytes as they were (no write, no deletion)', () => {
		const bytesBefore = readFileSync(FIXTURE, 'utf8')
		const record = JSON.parse(bytesBefore) as encrypt_keys_object
		const snapshot = JSON.stringify(record)
		holdsBrowserStart(record, false)
		holdsBrowserStart(record, true)
		nativeStartRoute({ ...base, pre: { kind: 'absent' }, walletStatus: 'not_ready', notReadyReason: 'key_only' })
		expect(JSON.stringify(record)).toBe(snapshot)
		expect(readFileSync(FIXTURE, 'utf8')).toBe(bytesBefore)
	})
})
