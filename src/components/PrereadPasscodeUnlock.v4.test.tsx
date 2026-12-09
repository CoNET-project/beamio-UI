/**
 * D142 B1 completion (outline T1-2, E-02): the page unlock of a V4 envelope, which carries no eoa field.
 * - the correct six digits hand the phrase and the address derived from it to onUnlocked; verify_failed is not reported for the missing eoa;
 * - a wrong six digits is counted in the one device bucket and shows the passcode message, never verify_failed.
 *
 * The envelope is an object literal with no eoa. The decryption itself is replaced by a stub of openMnemonicV3 (the branch under test is the
 * component's, not the cipher's; the cipher is covered by the vault suites in the node environment, where ethers accepts the bytes). jsdom
 * cannot run that derivation: ethers rejects the Buffer that node's crypto returns. SYNTHETIC mnemonic and passcode.
 */
import { fireEvent, render, waitFor } from '@testing-library/react'
import { PrereadPasscodeUnlock } from './PrereadPasscodeUnlock'
import { memoryAtomicKeyValueDb } from '@/services/passcode/passcodeWrapStore'

const MNEMONIC = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
const EOA = '0x9858effd232b4033e47d90003d41ec34ecaeda94' // the address derived from MNEMONIC
const PASS = '395784'
const WRONG = '571936'
// decrypts (in the stub below) to text that is not a valid mnemonic: the second-step verdict verify_failed
const NOT_A_MNEMONIC = '112233'

// A plain function, not jest.fn: the project's Jest config resets mock implementations before each test (resetMocks).
jest.mock('@/services/passcode/mnemonicCipherV3', () => ({
	...jest.requireActual('@/services/passcode/mnemonicCipherV3'),
	openMnemonicV3: async (_cipher: unknown, passcode: string) =>
		passcode === '395784' ? { code: 'ok', phrase: 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about', eoa: '0x9858effd232b4033e47d90003d41ec34ecaeda94' } : passcode === '112233' ? { code: 'verify_failed' } : { code: 'unlock_failed' },
}))

/** A V4 envelope as the native side returns it: no eoa field. */
const v4Envelope = (): Record<string, unknown> => ({
	v: 4,
	mode: 'passcode',
	kdf: 'argon2id/m=32768/t=3/p=1/dkLen=32',
	alg: 'AES-256-GCM',
	salt: 'c2FsdHNhbHRzYWx0c2Fs',
	iv: 'aXZpdml2aXZpdml2',
	ct: 'Y2lwaGVydGV4dGNpcGhlcnRleHQ=',
})

describe('D142 B1 T1-2: the page unlock of a V4 envelope (no eoa) uses the derived account', () => {
	it('the correct six digits call onUnlocked with the phrase and the derived address; verify_failed is never reported', async () => {
		const cipher = v4Envelope()
		expect(Object.prototype.hasOwnProperty.call(cipher, 'eoa')).toBe(false)
		const onUnlocked = jest.fn()
		const onVerifyFailed = jest.fn()
		const db = memoryAtomicKeyValueDb()
		const { getByTestId } = render(<PrereadPasscodeUnlock cipher={cipher} onUnlocked={onUnlocked} onVerifyFailed={onVerifyFailed} db={db} />)
		fireEvent.change(getByTestId('preread-passcode-input'), { target: { value: PASS } })
		await waitFor(() => expect(onUnlocked).toHaveBeenCalledTimes(1))
		expect(onUnlocked).toHaveBeenCalledWith(MNEMONIC, EOA, PASS)
		expect(onVerifyFailed).not.toHaveBeenCalled()
	})

	it('a wrong six digits is counted in the one device bucket and shows the passcode message; verify_failed is not reported', async () => {
		const cipher = v4Envelope()
		const onUnlocked = jest.fn()
		const onVerifyFailed = jest.fn()
		const db = memoryAtomicKeyValueDb()
		const { getByTestId } = render(<PrereadPasscodeUnlock cipher={cipher} onUnlocked={onUnlocked} onVerifyFailed={onVerifyFailed} db={db} />)
		fireEvent.change(getByTestId('preread-passcode-input'), { target: { value: WRONG } })
		await waitFor(() => expect(getByTestId('preread-passcode-message').textContent).toMatch(/Incorrect passcode/))
		expect(onUnlocked).not.toHaveBeenCalled()
		expect(onVerifyFailed).not.toHaveBeenCalled()
		expect((db.raw.get('passcodeAttempt:device') as { failures?: number } | undefined)?.failures).toBe(1)
	})

	it('a decrypted text that is not a valid mnemonic is verify_failed: the message shows, nothing is counted or written, the record is unchanged, onVerifyFailed is called', async () => {
		const cipher = v4Envelope()
		const before = JSON.stringify(cipher)
		const onUnlocked = jest.fn()
		const onVerifyFailed = jest.fn()
		const db = memoryAtomicKeyValueDb()
		const { getByTestId } = render(<PrereadPasscodeUnlock cipher={cipher} onUnlocked={onUnlocked} onVerifyFailed={onVerifyFailed} db={db} />)
		fireEvent.change(getByTestId('preread-passcode-input'), { target: { value: NOT_A_MNEMONIC } })
		await waitFor(() => expect(onVerifyFailed).toHaveBeenCalledTimes(1))
		expect(getByTestId('preread-passcode-message').textContent).toBe('The record does not match this account. Nothing was used or changed.')
		expect(onUnlocked).not.toHaveBeenCalled()
		// the count written before the judgement is reverted: the device bucket is gone and no other key was left behind
		expect(db.raw.get('passcodeAttempt:device')).toBeUndefined()
		expect(Array.from(db.raw.keys())).toEqual([])
		expect(JSON.stringify(cipher)).toBe(before)
	})
})
