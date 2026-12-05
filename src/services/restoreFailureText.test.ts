import { RESTORE_FAILURE_MAX_CHARS, restoreFailureLine, restoreShellFailureLine, systemErrorText } from './restoreFailureText'

/** Test copy: the real keys map to fixed strings, so the tests read the rule and not the locale. */
const COPY: Record<string, string> = {
	something_went_wrong_while_restoring_your_wallet: 'FIXED',
	restore_storage_full_hint: 'HINT',
}
const tu = (key: string) => COPY[key] ?? `KEY:${key}`

function sysError(name: string, message: string): Error {
	const e = new Error(message)
	e.name = name
	return e
}

describe('systemErrorText', () => {
	it('shows name and message', () => {
		expect(systemErrorText(sysError('QuotaExceededError', 'The quota has been exceeded.'))).toBe('QuotaExceededError: The quota has been exceeded.')
	})

	it('drops every URL from the message', () => {
		const out = systemErrorText(sysError('Error', 'write failed at https://beamio.ca/app/x?y=1 and wss://h/z'))
		expect(out).not.toMatch(/https?:|wss?:/)
		expect(out).toBe('Error: write failed at and')
	})

	it('takes the first line only: a stack carried in the message never shows', () => {
		const out = systemErrorText(sysError('Error', 'disk full\n    at persistAndVerify (beamio.ts:3052)\n    at init (beamio.ts:1)'))
		expect(out).toBe('Error: disk full')
		expect(out).not.toMatch(/at /)
	})

	it('limits the length', () => {
		const out = systemErrorText(sysError('Error', 'x'.repeat(500)))
		expect(out.length).toBe(RESTORE_FAILURE_MAX_CHARS)
		expect(out.endsWith('…')).toBe(true)
	})

	it('drops a name that is not a plain identifier', () => {
		const e = new Error('plain')
		e.name = 'Bad name <script>'
		expect(systemErrorText(e)).toBe('plain')
	})

	it('a plain string is its own message', () => {
		expect(systemErrorText('disk full')).toBe('disk full')
	})

	it('nothing usable gives an empty text', () => {
		expect(systemErrorText({})).toBe('')
		expect(systemErrorText(null)).toBe('')
	})
})

describe('restoreFailureLine', () => {
	it('an internal code keeps the fixed line, with no hint even for a local write', () => {
		for (const code of ['restore_missing_mnemonic', 'restore_incomplete', 'restore_init_failed', 'secret_would_be_lost', 'explicit_restore_owner', 'wallet_owner_route_x', '[persistAndVerifyLocalWallet] stale']) {
			expect(restoreFailureLine(new Error(code), { localWrite: true }, tu)).toBe('FIXED')
			expect(restoreFailureLine(new Error(code), { localWrite: false }, tu)).toBe('FIXED')
		}
	})

	it('a system error that is not a local write shows its text only (no storage hint)', () => {
		expect(restoreFailureLine(sysError('TypeError', 'Failed to fetch'), { localWrite: false }, tu)).toBe('TypeError: Failed to fetch')
	})

	it('a failed local write shows the text, then the storage hint', () => {
		expect(restoreFailureLine(sysError('QuotaExceededError', 'quota'), { localWrite: true }, tu)).toBe('QuotaExceededError: quota HINT')
	})

	it('a failed local write with no usable text shows the fixed line and the hint', () => {
		expect(restoreFailureLine({}, { localWrite: true }, tu)).toBe('FIXED HINT')
	})

	it('nothing usable and no local write shows the fixed line', () => {
		expect(restoreFailureLine({}, { localWrite: false }, tu)).toBe('FIXED')
	})
})

describe('restoreShellFailureLine (J54: system text, then the fixed line; no hint)', () => {
	it('an internal code shows the fixed line only', () => {
		for (const code of ['restore_missing_mnemonic', 'secret_would_be_lost', '[persistAndVerifyLocalWallet] stale']) {
			expect(restoreShellFailureLine(new Error(code), tu)).toBe('FIXED')
		}
	})

	it('a system error shows its text, then the fixed line, and never the storage hint', () => {
		expect(restoreShellFailureLine(sysError('QuotaExceededError', 'quota'), tu)).toBe('QuotaExceededError: quota FIXED')
		expect(restoreShellFailureLine(sysError('QuotaExceededError', 'quota'), tu)).not.toContain('HINT')
	})

	it('the URL is removed from the shell text as well', () => {
		const out = restoreShellFailureLine(sysError('Error', 'write failed at https://beamio.ca/app/x?y=1'), tu)
		expect(out).toBe('Error: write failed at FIXED')
		expect(out).not.toMatch(/https?:/)
	})

	it('the length limit applies to the system text, and the fixed line still follows it', () => {
		const out = restoreShellFailureLine(sysError('Error', 'x'.repeat(500)), tu)
		expect(out.endsWith(' FIXED')).toBe(true)
		expect(out.length).toBe(RESTORE_FAILURE_MAX_CHARS + ' FIXED'.length)
	})

	it('nothing usable shows the fixed line', () => {
		expect(restoreShellFailureLine({}, tu)).toBe('FIXED')
	})
})
