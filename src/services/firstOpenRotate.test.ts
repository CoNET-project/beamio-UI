/**
 * @jest-environment node
 */
/**
 * The worker's rotation (the page flag rotateOwnPgp; iOS 0.1.15 recoverOrRotate, rotate) and the counterexamples that must write nothing.
 * The worker command runs directly with a fake environment. SYNTHETIC values only.
 */
if (!(globalThis as { crypto?: unknown }).crypto) Object.defineProperty(globalThis, 'crypto', { value: require('crypto').webcrypto, configurable: true })
jest.mock('openpgp', () => ({ generateKey: async () => ({ privateKey: 'x', publicKey: 'x' }), readKey: async () => ({ getKeyIDs: () => [{ toHex: () => 'x' }, { toHex: () => 'abc' }] }) }))
// eslint-disable-next-line import/first
import { runFirstOpenCommand } from '../../vendor/conet-chat-sdk/dist/worker/first-open.js'
import type { ChainRecordRead, FirstOpenEnv } from '../../vendor/conet-chat-sdk/dist/worker/first-open.js'
import { legacySealCryptoKey } from './pgpBlobSealKey'

const ACCOUNT_KEY = '0x' + '11'.repeat(32)
const EOA = '0x' + 'a'.repeat(40)
const PRIV = '-----BEGIN PGP PRIVATE KEY BLOCK-----\nSYNTH\n-----END PGP PRIVATE KEY BLOCK-----'
const ARMOR = (tag: string) => `-----BEGIN PGP PUBLIC KEY BLOCK-----\n${tag}\n-----END PGP PUBLIC KEY BLOCK-----`
const RECORD = (tag: string, blob: 'present' | 'missing' | 'unknown' = 'missing'): ChainRecordRead => ({
	lookup: { status: 'ok', publicArmored: ARMOR(tag), routersArmoreds: ARMOR('ROUTE'), routePgpKeyID: 'r', userPgpKeyID: 'u' },
	blob,
})
const NO_RECORD: ChainRecordRead = { lookup: { status: 'no_record' }, blob: 'missing' }
const seq = (...vals: (ChainRecordRead | Error)[]) => {
	let i = 0
	return async (): Promise<ChainRecordRead> => {
		const v = vals[Math.min(i++, vals.length - 1)]
		if (v instanceof Error) throw v
		return v
	}
}

/** One fake environment: a store (the worker's IndexedDB stand-in), the host signer, the POST, and a clock the test moves. */
async function harness(opts: { read: () => Promise<ChainRecordRead>; post?: jest.Mock; accountCurrent?: () => boolean }) {
	const store = new Map<string, unknown>()
	const generate = jest.fn(async () => ({ keyID: 'K-NEW', privateKey: PRIV, publicKey: ARMOR('NEWPUB') }))
	const post = opts.post ?? jest.fn(async () => ({ status: 200, ok: true }))
	const clock = { now: 1_000_000 }
	const env: FirstOpenEnv = {
		readRecord: opts.read,
		isRecorded: async () => true,
		store: { get: async (k) => store.get(k), set: async (k, v) => void store.set(k, v), delete: async (k) => void store.delete(k) },
		signMessage: async () => '0x' + 'cd'.repeat(65),
		sealKey: await legacySealCryptoKey(ACCOUNT_KEY),
		post: post as FirstOpenEnv['post'],
		generateKeys: generate as unknown as FirstOpenEnv['generateKeys'],
		now: () => clock.now,
		random: () => '0x' + '22'.repeat(16),
		accountCurrent: opts.accountCurrent,
	}
	const request = (rotateOwnPgp?: boolean) => ({
		eoa: EOA,
		sealKey: undefined as unknown as CryptoKey,
		pgpManagerAddress: '0x' + 'e'.repeat(40),
		conetRpcUrl: 'https://rpc.synth.invalid',
		chainId: 224422,
		apiBaseUrl: 'https://api.synth.invalid',
		ruleVersion: '0.53.25',
		localOldIdentity: false,
		currentMailbox: null,
		nodes: [{ domain: 'node-1.synth', armoredPublicKey: 'ARM-1' }],
		...(rotateOwnPgp === undefined ? {} : { rotateOwnPgp }),
	})
	const run = (rotateOwnPgp?: boolean) => runFirstOpenCommand(request(rotateOwnPgp) as Parameters<typeof runFirstOpenCommand>[0], env)
	return { store, generate, post, clock, run }
}

describe('the rotation of an unrecoverable own backup (page flag rotateOwnPgp; iOS recoverOrRotate, rotate)', () => {
	it('a page-judged unrecoverable backup is replaced silently: one key is made and registered, the key ID comes back, the status is never restore_failed', async () => {
		const h = await harness({ read: async () => RECORD('OLD', 'missing') })
		const result = await h.run(true)
		expect(result).toEqual({ status: 'registering', keyID: 'K-NEW' })
		expect(Object.keys(result)).toEqual(['status', 'keyID'])
		expect(h.generate).toHaveBeenCalledTimes(1)
		expect(h.post).toHaveBeenCalledTimes(1)
		const pending = h.store.get([...h.store.keys()].find((k) => k.startsWith('firstOpen.pending.v1:')) as string) as { rotateSeen?: string }
		expect(typeof pending.rotateSeen).toBe('string')
	})

	it('without the page flag the same record keeps: nothing is made and nothing is sent', async () => {
		const h = await harness({ read: async () => RECORD('OLD', 'missing') })
		const result = await h.run(undefined)
		expect(result.status).toBe('ready')
		expect(h.generate).not.toHaveBeenCalled()
		expect(h.post).not.toHaveBeenCalled()
	})

	it('a failed record read never rotates: nothing is made, nothing is sent, the status waits', async () => {
		const h = await harness({ read: async () => { throw new Error('rpc down') } })
		const result = await h.run(true)
		expect(result.status).toBe('unknown')
		expect(h.generate).not.toHaveBeenCalled()
		expect(h.post).not.toHaveBeenCalled()
	})

	it('an unknown backup read (IPFS or chain read failure) never rotates', async () => {
		const h = await harness({ read: seq(RECORD('OLD', 'unknown')) })
		const result = await h.run(true)
		expect(result.status).toBe('unknown')
		expect(h.generate).not.toHaveBeenCalled()
		expect(h.post).not.toHaveBeenCalled()
	})

	it('a chain that changes between the kept key and the send stops the rotation: the key is kept, nothing is written to the chain', async () => {
		const h = await harness({ read: seq(RECORD('OLD', 'missing'), RECORD('OTHER', 'present')) })
		const result = await h.run(true)
		expect(result.status).toBe('unknown')
		expect(h.generate).toHaveBeenCalledTimes(1)
		expect(h.post).not.toHaveBeenCalled()
	})

	it('an account that is no longer current writes nothing', async () => {
		const h = await harness({ read: async () => RECORD('OLD', 'missing'), accountCurrent: () => false })
		const result = await h.run(true)
		expect(result.status).toBe('unknown')
		expect(h.post).not.toHaveBeenCalled()
	})

	it('an interrupted rotation continues the same kept key: the second run sends that key again and makes no second key', async () => {
		const post = jest.fn().mockResolvedValueOnce({ status: null, ok: false }).mockResolvedValueOnce({ status: 200, ok: true })
		const h = await harness({ read: async () => RECORD('OLD', 'missing'), post })
		const first = await h.run(true)
		expect(first).toEqual({ status: 'pending_confirm', keyID: 'K-NEW' })
		h.clock.now += 60_000
		const second = await h.run(true)
		expect(second).toEqual({ status: 'registering', keyID: 'K-NEW' })
		expect(h.generate).toHaveBeenCalledTimes(1)
		expect(post).toHaveBeenCalledTimes(2)
		expect((post.mock.calls[1][0] as { keyID: string }).keyID).toBe((post.mock.calls[0][0] as { keyID: string }).keyID)
	})

	it('a 409 on a rotation waits and is not a refusal: no refusal is kept, the next run may send again', async () => {
		const post = jest.fn().mockResolvedValueOnce({ status: 409, ok: false }).mockResolvedValueOnce({ status: 200, ok: true })
		const h = await harness({ read: async () => RECORD('OLD', 'missing'), post })
		expect((await h.run(true)).status).toBe('pending_confirm')
		expect([...h.store.keys()].some((k) => k.startsWith('firstOpen.refused.v1:'))).toBe(false)
		h.clock.now += 60_000
		expect((await h.run(true)).status).toBe('registering')
	})

	it('regression: without a rotation a 409 is still a refusal (status error), as before', async () => {
		const h = await harness({ read: async () => NO_RECORD, post: jest.fn(async () => ({ status: 409, ok: false })) })
		expect((await h.run(undefined)).status).toBe('error')
		expect([...h.store.keys()].some((k) => k.startsWith('firstOpen.refused.v1:'))).toBe(true)
	})

	it('regression: a record whose backup is present but the chain shows no record keeps and waits (unknown, not restore_failed); no key, no send', async () => {
		const h = await harness({ read: async () => ({ lookup: { status: 'no_record' }, blob: 'present' }) })
		const result = await h.run(undefined)
		expect(result.status).toBe('unknown')
		expect(h.generate).not.toHaveBeenCalled()
		expect(h.post).not.toHaveBeenCalled()
	})
})
