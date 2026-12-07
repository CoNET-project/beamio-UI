/**
 * D142 B2 (outline T2-1, T2-2): the cold-start hold and the confirmed ledger key a cipher by its envelope tuple (v|salt|iv|ct), never by an account.
 * - T2-1: a V4 envelope (no eoa field) held with its passcode is found for that envelope, and the first /home decision for it is the cipher send
 *   with its passcode, carrying no account field.
 * - T2-2: two envelopes with the same ct string but a different salt do not share a hold, nor a confirmation (the negative control of the tuple key).
 * SYNTHETIC envelopes and passcode.
 */
import {
	decideFirstHomeSync,
	heldPasscodeFor,
	holdPasscodeForSync,
	isCipherConfirmed,
	markCipherConfirmed,
	resetColdStartSyncForTests,
} from './coldStartSync'

const CIPHER_A = { v: 4, mode: 'passcode', kdf: 'argon2id/m=32768/t=3/p=1/dkLen=32', alg: 'AES-256-GCM', salt: 'c2FsdEFhYWFhYWFhYWFh', iv: 'aXZBQWFhYWFhYWE=', ct: 'Y3RzeW50aGV0aWM=' }
const CIPHER_B = { ...CIPHER_A, salt: 'c2FsdEJiYmJiYmJiYmJi' } // the same ct string, another salt: another envelope
const PASS = '482913'

beforeEach(() => resetColdStartSyncForTests())

describe('T2-1: a V4 envelope with no eoa is held and sent by its own tuple', () => {
	it('a passcode held with the envelope is found for that envelope', () => {
		holdPasscodeForSync(CIPHER_A, PASS)
		expect(heldPasscodeFor(CIPHER_A)).toBe(PASS)
	})

	it('the first /home decision for the held envelope is the cipher send with the passcode, and carries no account', () => {
		holdPasscodeForSync(CIPHER_A, PASS)
		const action = decideFirstHomeSync({
			shell: true,
			pathA: 'idle',
			page: { kind: 'valid_cipher', cipher: CIPHER_A },
			alreadyConfirmed: false,
			heldPasscode: heldPasscodeFor(CIPHER_A),
			passcodeAccount: true,
		})
		expect(action).toEqual({ kind: 'send_cipher', cipher: CIPHER_A, passcode: PASS })
		expect(action).not.toHaveProperty('eoa')
	})
})

describe('T2-2: the tuple key separates envelopes that share a ct string', () => {
	it('a hold for one envelope is not found for another envelope with the same ct', () => {
		holdPasscodeForSync(CIPHER_A, PASS)
		expect(heldPasscodeFor(CIPHER_B)).toBeUndefined()
	})

	it('a confirmation follows the tuple too', () => {
		markCipherConfirmed(CIPHER_A)
		expect(isCipherConfirmed(CIPHER_A)).toBe(true)
		expect(isCipherConfirmed(CIPHER_B)).toBe(false)
	})
})
