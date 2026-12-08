/**
 * D334 (b2), page side: the first-open signature guard (firstOpenSignGuard.ts). Pure cases with injected fakes: an account switch refuses,
 * a changed chain refuses, a changed backup refuses, an unreadable chain refuses, the same chain signs once, and a refusal logs only.
 * SYNTHETIC values only.
 */
import { guardFirstOpenSigner, sameOwnKeySnapshot, type OwnKeySnapshot } from './firstOpenSignGuard'

const T0: OwnKeySnapshot = {
	status: 'ok',
	userKeyID: 'UID-SYNTH',
	routeKeyID: 'RID-SYNTH',
	routeArmor: 'ROUTE-ARMOR-SYNTH',
	privateBlob: 'missing',
	publicArmored: 'PUB-ARMOR-SYNTH',
	blobDigest: '0xaaaa',
}

function harness(over: { snapshot?: OwnKeySnapshot; now?: OwnKeySnapshot | (() => Promise<OwnKeySnapshot>); current?: boolean } = {}) {
	const log: string[] = []
	const sign = jest.fn(async (_request: { message: string }) => '0xSIG')
	const readNow = jest.fn(async () => {
		const n = over.now ?? T0
		return typeof n === 'function' ? n() : n
	})
	const isCurrentAccount = jest.fn(() => over.current ?? true)
	const guarded = guardFirstOpenSigner<{ message: string }>({
		snapshot: over.snapshot ?? T0,
		isCurrentAccount,
		readNow,
		sign,
		log: (line) => log.push(line),
	})
	return { guarded, sign, readNow, isCurrentAccount, log }
}

describe('D334 (b2): the page checks the account and the chain before it signs a first-open registration', () => {
	it('account switch: the signature is refused before any chain read, nothing is signed, and one line is logged', async () => {
		const h = harness({ current: false })
		await expect(h.guarded({ message: 'm' })).rejects.toThrow('first_open_account_changed')
		expect(h.readNow).not.toHaveBeenCalled()
		expect(h.sign).not.toHaveBeenCalled()
		expect(h.log).toHaveLength(1)
	})

	it('baseline changed: a different public armor refuses, nothing is signed', async () => {
		const h = harness({ now: { ...T0, publicArmored: 'PUB-OTHER' } })
		await expect(h.guarded({ message: 'm' })).rejects.toThrow('first_open_chain_changed')
		expect(h.sign).not.toHaveBeenCalled()
	})

	it('baseline changed: a different route, key ID or record status refuses, nothing is signed', async () => {
		const variants: OwnKeySnapshot[] = [
			{ ...T0, routeArmor: 'ROUTE-OTHER' },
			{ ...T0, routeKeyID: 'RID-OTHER' },
			{ ...T0, userKeyID: 'UID-OTHER' },
			{ ...T0, privateBlob: 'undecryptable' },
			{ status: 'empty', blobDigest: T0.blobDigest },
		]
		for (const now of variants) {
			const h = harness({ now })
			await expect(h.guarded({ message: 'm' })).rejects.toThrow('first_open_chain_changed')
			expect(h.sign).not.toHaveBeenCalled()
		}
	})

	it('backup content changed while the key stays: a new backup with the same key and public armor refuses', async () => {
		const h = harness({ now: { ...T0, blobDigest: '0xbbbb' } })
		await expect(h.guarded({ message: 'm' })).rejects.toThrow('first_open_chain_changed')
		expect(h.sign).not.toHaveBeenCalled()
	})

	it('the chain cannot be re-read (a thrown read): refused, nothing is signed', async () => {
		const h = harness({ now: async () => { throw new Error('rpc down') } })
		await expect(h.guarded({ message: 'm' })).rejects.toThrow('first_open_read_failed')
		expect(h.sign).not.toHaveBeenCalled()
	})

	it('an unreadable backup at T0 never matches, even when the re-read is the same: refused', async () => {
		const unreadable = { ...T0, blobDigest: 'unreadable' }
		const h = harness({ snapshot: unreadable, now: unreadable })
		await expect(h.guarded({ message: 'm' })).rejects.toThrow('first_open_chain_changed')
		expect(h.sign).not.toHaveBeenCalled()
	})

	it('consistent snapshot: the same account and the same chain: the signature is given once, with the request', async () => {
		const h = harness()
		await expect(h.guarded({ message: 'the registration' })).resolves.toBe('0xSIG')
		expect(h.sign).toHaveBeenCalledTimes(1)
		expect(h.sign).toHaveBeenCalledWith({ message: 'the registration' })
		expect(h.log).toHaveLength(0)
	})

	it('an empty record at T0 and still empty: consistent, signed (the first identity path)', async () => {
		const empty: OwnKeySnapshot = { status: 'empty', blobDigest: '0xe' }
		const h = harness({ snapshot: empty, now: { ...empty } })
		await expect(h.guarded({ message: 'm' })).resolves.toBe('0xSIG')
		expect(h.sign).toHaveBeenCalledTimes(1)
	})

	it('the same chain compares equal; any field that differs does not', () => {
		expect(sameOwnKeySnapshot(T0, { ...T0 })).toBe(true)
		expect(sameOwnKeySnapshot(T0, { ...T0, blobDigest: '0xcccc' })).toBe(false)
		expect(sameOwnKeySnapshot(T0, { ...T0, publicArmored: '' })).toBe(false)
		expect(sameOwnKeySnapshot({ status: 'error', blobDigest: '0x1' }, { status: 'error', blobDigest: '0x1' })).toBe(false)
	})
})
