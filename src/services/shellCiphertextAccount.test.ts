/**
 * @jest-environment node
 */
/**
 * A shell that keeps an account under a passcode ciphertext hands the page no wallet fields and says so with `result.ciphertextAccount: true`. Such a record is a normal one: not a missing key, not a recovery
 * case and never an empty store. The marker says only that the shell hands out no wallet fields; the page takes the key from its own source. IOS holds answers of the iOS SDK for a synthetic account, as it
 * produced them (the three bare ones are the `result` of the bridge envelope); BEFORE_THE_MARKER is its answer of the same shape without the marker.
 */
import { ethers } from 'ethers'
import { NO_KEY_ERROR } from './nativeKeyState'
import { parseShellRecordRead, shellRecordAsWalletRecord } from './shellRecordStore'

const IOS = {"ios-envelope-record-ok": {"ok": true, "reqId": "r1", "result": {"ciphertextAccount": true, "code": "ok", "record": {"profiles": [{"keyID": "0x58a57ed9d8d624cbd12e2c467d34787555bb1b25"}], "rev": 1, "schemaVersion": 2}, "schemaVersion": 1}, "type": "ack"}, "ios-no-copy": {"ciphertextAccount": true, "code": "migrating", "reqId": "r2"}, "ios-record-ok": {"ciphertextAccount": true, "code": "ok", "record": {"profiles": [{"keyID": "0x58a57ed9d8d624cbd12e2c467d34787555bb1b25"}], "rev": 1, "schemaVersion": 2}, "reqId": "r1", "schemaVersion": 1}, "ios-record-ok-gate-g0": {"ciphertextAccount": true, "code": "ok", "record": {"profiles": [{"keyID": "0x58a57ed9d8d624cbd12e2c467d34787555bb1b25"}], "rev": 1, "schemaVersion": 2}, "reqId": "r1", "schemaVersion": 1}}
const REAL_ANSWER = IOS['ios-envelope-record-ok']
const EOA = REAL_ANSWER.result.record.profiles[0]!.keyID
const envelope = (result: Record<string, unknown>) => ({ type: 'ack', ok: true, reqId: result.reqId, result })
const unmarked = (answer: typeof REAL_ANSWER) => { const { ciphertextAccount: _marker, ...result } = answer.result; return { ...answer, result } }
const BEFORE_THE_MARKER = unmarked(REAL_ANSWER)
const NO_RECORD_BEFORE_THE_MARKER = { type: 'ack', ok: true, reqId: 78, result: { code: 'error', sub: 'account_record_missing' } }
const marked = (over: Record<string, unknown> = {}) => ({ ...REAL_ANSWER, result: { ...REAL_ANSWER.result, ...over } })
const noCopyYet = envelope(IOS['ios-no-copy'])

const mockState: { answer: unknown; native: unknown; pageRecord: unknown } = { answer: null, native: { kind: 'refused', code: 'no_key' }, pageRecord: null }

jest.mock('./shellContext', () => ({ isShellContext: () => true }))
jest.mock('./shellRecordStore', () => {
	const actual = jest.requireActual('./shellRecordStore')
	return { ...actual, shellRecordRead: async () => actual.parseShellRecordRead(mockState.answer) }
})
jest.mock('./walletEoaAddress', () => ({ readWalletEoaAddress: async () => mockState.native }))
jest.mock('pouchdb', () => ({ __esModule: true, default: () => ({ get: async () => (mockState.pageRecord ? { title: Buffer.from(JSON.stringify(mockState.pageRecord)).toString('base64') } : {}) }) }))
jest.mock('@/services/argon2WorkerBridge', () => ({ argon2idAsync: () => { throw new Error('argon2idAsync must not run in this test') } }))
jest.mock('@/services/beamioTagWorkerBridge', () => ({ searchBeamioTagRemote: jest.fn() }))

// eslint-disable-next-line @typescript-eslint/no-var-requires
const beamio = require('./beamio') as typeof import('./beamio')

beforeEach(() => {
	mockState.answer = marked()
	mockState.native = { kind: 'refused', code: NO_KEY_ERROR }
	mockState.pageRecord = null
})

describe('parsing the native answers', () => {
	it('without the marker nothing changes: the stripped record is judged as before', () => {
		expect(parseShellRecordRead(BEFORE_THE_MARKER as never)).toMatchObject({ status: 'error', reason: 'needs_native_recovery' })
		expect(parseShellRecordRead(NO_RECORD_BEFORE_THE_MARKER as never)).toMatchObject({ status: 'error', reason: 'account_record_missing' })
	})
	it('with the marker the same record is ok and is the wallet record; no wallet field is invented', () => {
		const read = parseShellRecordRead(marked() as never)
		expect(read).toMatchObject({ status: 'ok', ciphertextAccount: true })
		const record = shellRecordAsWalletRecord(read) as { profiles: Array<Record<string, unknown>>; mnemonicPhrase?: unknown }
		expect(String(record.profiles[0]!.keyID).toLowerCase()).toBe(EOA)
		expect(record.profiles[0]!.privateKeyArmor).toBeUndefined()
		expect(record.mnemonicPhrase).toBeUndefined()
	})
	it('every record answer of the SDK goes through the page parser as ok and as the wallet record', () => {
		for (const answer of [IOS['ios-envelope-record-ok'], envelope(IOS['ios-record-ok']), envelope(IOS['ios-record-ok-gate-g0'])]) {
			const read = parseShellRecordRead(answer as never)
			expect(read).toMatchObject({ status: 'ok', ciphertextAccount: true, rev: 1 })
			expect(() => shellRecordAsWalletRecord(read)).not.toThrow()
		}
	})
	it('only the boolean true counts, and only beside the code', () => {
		for (const bad of ['true', 1, false]) expect(parseShellRecordRead(marked({ ciphertextAccount: bad }) as never)).toMatchObject({ status: 'error', reason: 'needs_native_recovery' })
		const inside = { ...BEFORE_THE_MARKER, result: { ...BEFORE_THE_MARKER.result, record: { ...BEFORE_THE_MARKER.result.record, ciphertextAccount: true } } }
		expect(parseShellRecordRead(inside as never)).toMatchObject({ status: 'error', reason: 'needs_native_recovery' })
	})
	it('the marker does not make a record without an account, or with the account twice, acceptable', () => {
		const record = (profiles: unknown[]) => marked({ record: { rev: 1, schemaVersion: 2, profiles } })
		expect(parseShellRecordRead(record([{}]) as never).status).toBe('error')
		expect(parseShellRecordRead(record([{ keyID: 'not an address' }]) as never).status).toBe('error')
		expect(parseShellRecordRead(record([{ keyID: EOA }, { keyID: EOA }]) as never).status).toBe('error')
	})
	it('migrating with the marker (no copy is built because of the ciphertext) is its own answer; without it, migrating stays', () => {
		expect(parseShellRecordRead(noCopyYet as never)).toMatchObject({ status: 'error', reason: 'ciphertext_no_copy' })
		expect(parseShellRecordRead({ type: 'ack', ok: true, result: { code: 'migrating' } } as never)).toMatchObject({ status: 'error', reason: 'migrating' })
	})
})

describe('the storage read of a shell for a ciphertext account', () => {
	const accountOf = (data: unknown) => String((data as { profiles: Array<{ keyID: string }> }).profiles[0]!.keyID).toLowerCase()
	it('the shell holds no key to name the account: the record is loaded with its account, never empty, never the recovery entry', async () => {
		const r = await beamio.checkStorageWithStatus({ probe: true })
		expect(r.status).toBe('loaded')
		if (r.status === 'loaded') expect(accountOf(r.data)).toBe(EOA)
	})
	it('the shell names the same account: loaded; another account: native_retry (not decided, nothing used; D142c7 (d))', async () => {
		mockState.native = { kind: 'address', eoa: EOA }
		expect((await beamio.checkStorageWithStatus({ probe: true })).status).toBe('loaded')
		mockState.native = { kind: 'address', eoa: '0x' + '9'.repeat(40) }
		expect(await beamio.checkStorageWithStatus({ probe: true })).toMatchObject({ status: 'unavailable', reason: 'native_retry' })
	})
	it('a shell that cannot answer yet: a wait, never empty; the account of the record is still there for the address check', async () => {
		mockState.native = { kind: 'refused', code: 'not_ready' }
		expect((await beamio.checkStorageWithStatus({ probe: true })).status).toBe('unavailable')
		expect(String(beamio.shellCiphertextRecordAccount()).toLowerCase()).toBe(EOA)
	})
	it('no record is marked: the address check gets nothing from it', async () => {
		await beamio.checkStorageWithStatus({ probe: true })
		mockState.answer = BEFORE_THE_MARKER
		await beamio.checkStorageWithStatus({ probe: true })
		expect(beamio.shellCiphertextRecordAccount()).toBeNull()
	})
	it('no copy because of the ciphertext, and nothing on the page: a wait, never empty, never the recovery entry', async () => {
		mockState.answer = noCopyYet
		expect(await beamio.checkStorageWithStatus({ probe: true })).toMatchObject({ status: 'unavailable', reason: 'native_retry' })
	})
	// the one-time return of the phrase after a verified native recovery leaves a page record without a passcode, while the shell goes on answering with the marker
	it('the page holds its own record with the phrase for this account: that record is read; the shell record does not hide it', async () => {
		const phrase = 'test test test test test test test test test test test junk'
		const own = ethers.Wallet.fromPhrase(phrase).address.toLowerCase()
		mockState.answer = marked({ record: { rev: 3, schemaVersion: 2, profiles: [{ keyID: own }] } })
		mockState.pageRecord = { mnemonicPhrase: phrase, profiles: [{ keyID: own, isPrimary: true, type: 'ethereum', tokens: [], chats: [] }] }
		for (const answer of [mockState.answer, noCopyYet]) {
			mockState.answer = answer
			const r = await beamio.checkStorageWithStatus({ probe: true })
			expect(r.status).toBe('loaded')
			if (r.status === 'loaded') {
				expect(accountOf(r.data)).toBe(own)
				expect((r.data as { mnemonicPhrase?: string }).mnemonicPhrase).toBe(phrase)
			}
		}
	})
})
