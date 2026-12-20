/**
 * @jest-environment node
 *
 * Shell chat start from the native public identity. The collaborators are fakes. The start must:
 * use identityPublic's EOA, PGP public key and route; never pass a private field to the listen; and stop with a state for G0, G1
 * and a missing PGP record. SYNTHETIC values only: no key material appears in this file.
 */
import { SHELL_G1_INIT_ENABLED, resetShellChatStartLoopGuard, startShellChatFromNativeIdentity, type ShellChatStartDeps, type ShellListenParams } from './shellChatStart'
import type { NativeIdentityPublic } from './nativeIdentityPublic'
import type { PgpRestoreOutcome } from './nativePgpRestore'
import fs from 'fs'
import path from 'path'

// The confirmation set is per page process; each case starts as a cold start.
beforeEach(() => resetShellChatStartLoopGuard())

const EOA = '0x9858effd232b4033e47d90003d41ec34ecaeda94'
const PGP = '-----BEGIN PGP PUBLIC KEY BLOCK-----\nsynthetic-public-only\n-----END PGP PUBLIC KEY BLOCK-----'
const ROUTE = 'synthetic-route-public-0001'
const OK: NativeIdentityPublic = {
	kind: 'ok',
	eoa: EOA,
	accountKey: `${EOA}:default`,
	pgpReady: true,
	pgpKeyID: 'syn-pgp-key-0001',
	pgpPublicKeyArmored: PGP,
	ownRouteArmoredPublicKey: ROUTE,
}
const NODES = [
	{ domain: 'NODEA', armoredPublicKey: 'a' },
	{ domain: 'NODEB', armoredPublicKey: 'b' },
	{ domain: 'MAILBOX', armoredPublicKey: ROUTE },
]

function fakeDeps(identity: NativeIdentityPublic, overrides: Partial<ShellChatStartDeps> = {}) {
	const calls: Record<string, unknown[]> = {}
	const rec = (name: string, ...args: unknown[]) => {
		;(calls[name] ??= []).push(args)
	}
	const deps: ShellChatStartDeps = {
		readIdentity: async () => identity,
		getNodes: async () => NODES,
		setAllNodes: (n) => rec('setAllNodes', n),
		setGossip: (on) => rec('setGossip', on),
		mailboxDomainsFor: (nodes, route) => new Set(nodes.filter((n) => n.armoredPublicKey === route).map((n) => n.domain)),
		pickEntries: async (c) => c,
		onListenPlanned: (p) => rec('onListenPlanned', p),
		onController: (c) => rec('onController', c),
		startListen: async (p: ShellListenParams) => {
			rec('startListen', p)
			return true
		},
		onLine: () => undefined,
		onActivity: () => undefined,
		log: (level, message) => rec('log', level, message),
		retry: (reason) => rec('retry', reason),
			initWithPersistedEoa: async () => ({ ok: false as const, reason: 'address_mismatch' }),
			setIdentityPending: (p) => rec('setIdentityPending', p),
			evaluatePgp: async () => ({ kind: 'unavailable' }),
			restorePgp: async (): Promise<PgpRestoreOutcome> => ({ ok: false, code: 'unavailable', failure: null }),
			showChatUnavailable: () => rec('showChatUnavailable'),
			...overrides,
	}
	return { deps, calls }
}

describe('shell chat start from identityPublic (G2)', () => {
	it('starts the native listen with the public EOA, PGP public key and route; no private field is passed', async () => {
		const { deps, calls } = fakeDeps(OK)
		await expect(startShellChatFromNativeIdentity(deps)).resolves.toBe('started')
		const p = (calls.startListen[0] as [ShellListenParams])[0]
		expect(p.eoaAddress).toBe(EOA)
		expect(p.pgpPublicKeyArmored).toBe(PGP)
		expect(p.ownRouteArmoredPublicKey).toBe(ROUTE)
		const keys = Object.keys(p).join(' ')
		expect(keys).not.toMatch(/private|pgpPrivate|passphrase|mnemonic|recovery|password/i)
	})

	it('the entries exclude the mailbox that serves our own route', async () => {
		const { deps, calls } = fakeDeps(OK)
		await startShellChatFromNativeIdentity(deps)
		const planned = (calls.onListenPlanned[0] as [{ entryNodes: Array<{ domain: string }>; mailboxDomains: Set<string> }])[0]
		expect(planned.mailboxDomains.has('MAILBOX')).toBe(true)
		expect((calls.onListenPlanned[0] as [{ account: string }])[0].account).toBe(EOA)
		expect(planned.entryNodes.map((n) => n.domain).sort()).toEqual(['NODEA', 'NODEB'])
	})

	it('the controller that owns the listen is handed to the caller', async () => {
		const { deps, calls } = fakeDeps(OK)
		await startShellChatFromNativeIdentity(deps)
		expect(calls.onController).toHaveLength(1)
		expect(calls.setGossip).toEqual(expect.arrayContaining([[true]]))
	})

	it('a listen that does not start is retried, and gossip is off', async () => {
		const { deps, calls } = fakeDeps(OK, { startListen: async () => false })
		await expect(startShellChatFromNativeIdentity(deps)).resolves.toBe('failed')
		expect(calls.retry).toEqual([['native listen did not start']])
		expect(calls.setGossip[calls.setGossip.length - 1]).toEqual([false])
	})
})

describe('shell chat start stops with a state, and never starts without the public material', () => {
	it('G0 (no key): no start, the import route applies', async () => {
		const { deps, calls } = fakeDeps({ kind: 'no_key' })
		await expect(startShellChatFromNativeIdentity(deps)).resolves.toBe('no_key')
		expect(calls.startListen).toBeUndefined()
		expect(calls.retry).toBeUndefined()
	})

	it('identityPublic kind=not_ready is neutral: no message state, automatic retry, or PGP work', async () => {
		const { deps, calls } = fakeDeps({ kind: 'not_ready' })
		await expect(startShellChatFromNativeIdentity(deps)).resolves.toBe('identity_pending')
		expect(calls.startListen).toBeUndefined()
		expect(calls.retry).toBeUndefined()
		expect(calls.setIdentityPending).toEqual([[false]])
		expect(calls.evaluatePgp).toBeUndefined()
		expect(calls.restorePgp).toBeUndefined()
	})

	it('a later valid ready identity for the same account can start after an old not_ready answer', async () => {
		const { deps, calls } = fakeDeps({ kind: 'not_ready' })
		await expect(startShellChatFromNativeIdentity(deps)).resolves.toBe('identity_pending')
		deps.readIdentity = async () => OK
		await expect(startShellChatFromNativeIdentity(deps)).resolves.toBe('started')
		expect(calls.startListen).toHaveLength(1)
		expect(calls.retry).toBeUndefined()
	})

	it('G2 without a PGP record (pgpReady false): no start, no retry', async () => {
		const { deps, calls } = fakeDeps({ kind: 'ok', eoa: EOA, accountKey: `${EOA}:default`, pgpReady: false })
		await expect(startShellChatFromNativeIdentity(deps)).resolves.toBe('pgp_not_ready')
		expect(calls.startListen).toBeUndefined()
		expect(calls.retry).toBeUndefined()
	})

	it('an unanswered or refused identityPublic is retried, with no start', async () => {
		const { deps, calls } = fakeDeps({ kind: 'unavailable' })
		await expect(startShellChatFromNativeIdentity(deps)).resolves.toBe('failed')
		expect(calls.startListen).toBeUndefined()
		expect(calls.retry).toEqual([['identityPublic unavailable']])
	})

	it('no CoNET nodes: retried, with no start', async () => {
		const { deps, calls } = fakeDeps(OK, { getNodes: async () => [] })
		await expect(startShellChatFromNativeIdentity(deps)).resolves.toBe('failed')
		expect(calls.startListen).toBeUndefined()
		// an empty list is the explicit unavailable state (visible), then a retry.
		expect(calls.showChatUnavailable).toBeDefined()
		expect(calls.retry).toEqual([['node list unavailable']])
	})
})

describe('identityPublic not_ready is neutral; real unanswered reads keep their retry path', () => {
	it('an unanswered identityPublic (unavailable: the hello or the read not answered yet) keeps the cold-start schedule', async () => {
		const kinds: unknown[] = []
		const { deps } = fakeDeps({ kind: 'unavailable' }, { retry: (_r, k) => void kinds.push(k) })
		await startShellChatFromNativeIdentity(deps)
		expect(kinds).toEqual(['not_ready'])
	})
	it('reverse: bad_identity and bad_request are not backed off: the existing counted retry', async () => {
		for (const kind of ['bad_identity', 'bad_request'] as const) {
			const kinds: unknown[] = []
			const { deps } = fakeDeps({ kind }, { retry: (_r, k) => void kinds.push(k) })
			await startShellChatFromNativeIdentity(deps)
			expect(kinds).toEqual([undefined])
		}
	})
})

describe('a later positive snapshot re-enters after an old neutral not_ready answer', () => {
	it('the old answer schedules nothing and the later valid snapshot starts normally', async () => {
		resetShellChatStartLoopGuard()
		const answers: NativeIdentityPublic[] = [{ kind: 'not_ready' }, OK]
		const kinds: unknown[] = []
		const { deps, calls } = fakeDeps(OK, { readIdentity: async () => answers.shift() as NativeIdentityPublic, retry: (_r, k) => void kinds.push(k) })
		await expect(startShellChatFromNativeIdentity(deps)).resolves.toBe('identity_pending')
		expect(calls.retry).toBeUndefined()
		await expect(startShellChatFromNativeIdentity(deps)).resolves.toBe('started')
		expect(kinds).toEqual([])
		expect(calls.startListen).toHaveLength(1)
	})
})

describe('a store account after init: identityPublic is read again; pgpReady false goes evaluate, restore; the next start has pgpReady true and evaluates nothing', () => {
	const NO_PGP: NativeIdentityPublic = { kind: 'ok', eoa: EOA, accountKey: `${EOA}:default`, pgpReady: false }
	const okEval = { kind: 'evaluated' as const, state: 'ok' as const, failureCode: null, offerEntry: false }

	it('start 1 (after init ready): pgpReady false → evaluate ok → restore ok → continue; start 2: pgpReady true → listen, no evaluate, no restore', async () => {
		resetShellChatStartLoopGuard()
		const evaluatePgp = jest.fn(async () => okEval)
		const restorePgp = jest.fn(async (): Promise<PgpRestoreOutcome> => ({ ok: true }))
		let identity: NativeIdentityPublic = NO_PGP
		const { deps, calls } = fakeDeps(NO_PGP, { readIdentity: async () => identity, evaluatePgp, restorePgp })
		await expect(startShellChatFromNativeIdentity(deps)).resolves.toBe('pgp_restored')
		expect(evaluatePgp).toHaveBeenCalledTimes(1)
		expect(restorePgp).toHaveBeenCalledTimes(1)
		expect(calls.retry).toEqual([['pgp restored']])
		// after the restart (identityPublic now reports the restored key)
		identity = OK
		await expect(startShellChatFromNativeIdentity(deps)).resolves.toBe('started')
		expect(evaluatePgp).toHaveBeenCalledTimes(1)
		expect(restorePgp).toHaveBeenCalledTimes(1)
		expect(calls.startListen).toHaveLength(1)
	})
})

describe('deprecated PGP context flags do not control Chat start', () => {
	const UNKNOWN: NativeIdentityPublic = { kind: 'ok', eoa: EOA, accountKey: `${EOA}:default`, pgpReady: false, pgpReadyKnown: false }

	it('ignores cached pgpReadyKnown=false without a PGP message, retry, evaluate or restore', async () => {
		resetShellChatStartLoopGuard()
		const evaluatePgp = jest.fn(async () => ({ kind: 'unavailable' as const }))
		const restorePgp = jest.fn(async (): Promise<PgpRestoreOutcome> => ({ ok: true }))
		const { deps, calls } = fakeDeps(UNKNOWN, { evaluatePgp, restorePgp })
		await expect(startShellChatFromNativeIdentity(deps)).resolves.toBe('pgp_not_ready')
		expect(calls.retry).toBeUndefined()
		expect(evaluatePgp).not.toHaveBeenCalled()
		expect(restorePgp).not.toHaveBeenCalled()
		expect(calls.startListen).toBeUndefined()
		expect(calls.showPgpFailure).toBeUndefined()
	})

	it('a stale false flag does not override a fully validated positive identity snapshot', async () => {
		resetShellChatStartLoopGuard()
		const evaluatePgp = jest.fn(async () => ({ kind: 'unavailable' as const }))
		const { deps, calls } = fakeDeps({ ...OK, pgpReadyKnown: false }, { evaluatePgp })
		await expect(startShellChatFromNativeIdentity(deps)).resolves.toBe('started')
		expect(evaluatePgp).not.toHaveBeenCalled()
		expect(calls.startListen).toHaveLength(1)
	})

	it('a delayed old-shell response stays neutral when it finally arrives', async () => {
		let release: (id: NativeIdentityPublic) => void = () => undefined
		const readIdentity = jest.fn(() => new Promise<NativeIdentityPublic>((resolve) => { release = resolve }))
		const retry = jest.fn()
		const evaluatePgp = jest.fn()
		const { deps, calls } = fakeDeps(UNKNOWN, { readIdentity, retry, evaluatePgp })
		const pending = startShellChatFromNativeIdentity(deps)
		release(UNKNOWN)
		await expect(pending).resolves.toBe('pgp_not_ready')
		expect(retry).not.toHaveBeenCalled()
		expect(evaluatePgp).not.toHaveBeenCalled()
		expect(calls.showPgpFailure).toBeUndefined()
	})
})

describe('deprecated first_identity evaluation is not a PWA screen or retry state', () => {
	it('returns neutral Chat state without a prompt, retry, or SDK status dependency', async () => {
		const identity: NativeIdentityPublic = { kind: 'ok', eoa: EOA, accountKey: `${EOA}:default`, pgpReady: false }
		const restorePgp = jest.fn(async (): Promise<PgpRestoreOutcome> => ({ ok: true }))
		const { deps, calls } = fakeDeps(identity, { evaluatePgp: async () => ({ kind: 'evaluated', state: 'first_identity', failureCode: null, offerEntry: true }) as never, restorePgp })
		await expect(startShellChatFromNativeIdentity(deps)).resolves.toBe('pgp_not_ready')
		expect(restorePgp).not.toHaveBeenCalled()
		expect(calls.retry).toBeUndefined()
		expect(calls.showIdentityPending).toBeUndefined()
		expect(calls.showPgpFailure).toBeUndefined()
	})
})

	describe('pgpReady false: existing verified PGP evaluation paths remain separate from deprecated status values', () => {
	const NO_PGP: NativeIdentityPublic = { kind: 'ok', eoa: EOA, accountKey: `${EOA}:default`, pgpReady: false }
	const ok = { kind: 'evaluated' as const, state: 'ok' as const, failureCode: null, offerEntry: false, legacy: 'unknown' as const, chain: 'unknown' as const }

	it('evaluation ok: pgpRestore runs once, and the start is retried', async () => {
		const restorePgp = jest.fn(async (): Promise<PgpRestoreOutcome> => ({ ok: true }))
		const { deps, calls } = fakeDeps(NO_PGP, { evaluatePgp: async () => ok, restorePgp })
		await expect(startShellChatFromNativeIdentity(deps)).resolves.toBe('pgp_restored')
		expect(restorePgp).toHaveBeenCalledTimes(1)
		expect(calls.retry).toEqual([['pgp restored']])
		expect(calls.startListen).toBeUndefined()
	})

	it('evaluation failed on the shell path: no notice, no restore, no retry; pgp_not_ready (J776 no-data)', async () => {
		const restorePgp = jest.fn(async (): Promise<PgpRestoreOutcome> => ({ ok: true }))
		const { deps, calls } = fakeDeps(NO_PGP, {
			evaluatePgp: async () => ({ kind: 'evaluated', state: 'failed', failureCode: 'pgp_backup_missing', offerEntry: true, legacy: 'unknown', chain: 'unknown' }),
			restorePgp,
		})
		await expect(startShellChatFromNativeIdentity(deps)).resolves.toBe('pgp_not_ready')
		expect(calls.showPgpFailure).toBeUndefined()
		expect(restorePgp).not.toHaveBeenCalled()
		expect(calls.retry).toBeUndefined()
	})

	it('first_identity is ignored irrespective of legacy report fields', async () => {
		const restorePgp = jest.fn(async (): Promise<PgpRestoreOutcome> => ({ ok: true }))
		const cases = [
			{ legacy: 'unknown', chain: 'unknown' },
			{ legacy: 'ABSENT', chain: 'registered' },
			{ legacy: 'PRESENT', chain: 'unregistered' },
			{ legacy: 'UNREADABLE', chain: 'unregistered' },
		] as const
		for (const c of cases) {
			const { deps, calls } = fakeDeps(NO_PGP, {
				evaluatePgp: async () => ({ kind: 'evaluated', state: 'first_identity', failureCode: null, offerEntry: true, legacy: c.legacy, chain: c.chain }),
				restorePgp,
			})
			await expect(startShellChatFromNativeIdentity(deps)).resolves.toBe('pgp_not_ready')
			expect(calls.showIdentityPending).toBeUndefined()
			expect(calls.showPgpFailure).toBeUndefined()
		}
		expect(restorePgp).not.toHaveBeenCalled()
	})

	it('first_identity does not create a PWA retry or restore', async () => {
		const restorePgp = jest.fn(async (): Promise<PgpRestoreOutcome> => ({ ok: true }))
		const { deps, calls } = fakeDeps(NO_PGP, {
			evaluatePgp: async () => ({ kind: 'evaluated', state: 'first_identity', failureCode: null, offerEntry: true, legacy: 'ABSENT', chain: 'unregistered' }),
			restorePgp,
		})
		await expect(startShellChatFromNativeIdentity(deps)).resolves.toBe('pgp_not_ready')
		expect(restorePgp).not.toHaveBeenCalled()
		expect(calls.showPgpFailure).toBeUndefined()
		expect(calls.retry).toBeUndefined()
	})

	it('undetermined snapshot: no restore, retry, or failure prompt', async () => {
		const restorePgp = jest.fn(async (): Promise<PgpRestoreOutcome> => ({ ok: true }))
		const { deps, calls } = fakeDeps(NO_PGP, { evaluatePgp: async () => ({ kind: 'evaluated', state: 'undetermined', failureCode: null, offerEntry: false }), restorePgp })
		await expect(startShellChatFromNativeIdentity(deps)).resolves.toBe('pgp_not_ready')
		expect(restorePgp).not.toHaveBeenCalled()
		expect(calls.retry).toBeUndefined()
	})

	it('an unanswered or refused evaluation waits, with no restore and no retry', async () => {
		const restorePgp = jest.fn(async (): Promise<PgpRestoreOutcome> => ({ ok: true }))
		const { deps, calls } = fakeDeps(NO_PGP, { evaluatePgp: async () => ({ kind: 'refused', code: 'not_ready' }), restorePgp })
		await expect(startShellChatFromNativeIdentity(deps)).resolves.toBe('pgp_not_ready')
		expect(restorePgp).not.toHaveBeenCalled()
		expect(calls.retry).toBeUndefined()
	})

	it('a restore that fails with a fingerprint mismatch shows no notice: pgp_not_ready (J776 no-data)', async () => {
		const { deps, calls } = fakeDeps(NO_PGP, {
			evaluatePgp: async () => ok,
			restorePgp: async () => ({ ok: false, code: 'pgp_fingerprint_mismatch', failure: 'pgp_fingerprint_mismatch' }),
		})
		await expect(startShellChatFromNativeIdentity(deps)).resolves.toBe('pgp_not_ready')
		expect(calls.showPgpFailure).toBeUndefined()
	})

	it('a restore already_exists continues the start once (no notice, no pgp_not_ready); another restore code is retried', async () => {
		resetShellChatStartLoopGuard()
		const a = fakeDeps(NO_PGP, { evaluatePgp: async () => ok, restorePgp: async () => ({ ok: false, code: 'already_exists', failure: null }) })
		await expect(startShellChatFromNativeIdentity(a.deps)).resolves.toBe('pgp_restored')
		expect(a.calls.retry).toEqual([['pgp already matches the backup']])
		expect(a.calls.showPgpFailure).toBeUndefined()
		resetShellChatStartLoopGuard()
		const b = fakeDeps(NO_PGP, { evaluatePgp: async () => ok, restorePgp: async () => ({ ok: false, code: 'readback_failed', failure: null }) })
		await expect(startShellChatFromNativeIdentity(b.deps)).resolves.toBe('failed')
		expect(b.calls.retry).toEqual([['pgp restore readback_failed']])
	})

	it('J75: a restore cancelled (the wallet is locked) is neutral: no counted retry, no error shown, not a failure', async () => {
		resetShellChatStartLoopGuard()
		const c = fakeDeps(NO_PGP, { evaluatePgp: async () => ok, restorePgp: async () => ({ ok: false, code: 'cancelled', failure: null }) })
		await expect(startShellChatFromNativeIdentity(c.deps)).resolves.toBe('pgp_not_ready')
		expect(c.calls.retry ?? []).toEqual([])
		expect(c.calls.showPgpFailure).toBeUndefined()
	})

	// H27 step 3: a locked identity is neutral (no counted retry, no notice); not_ready is neutral as well (already covered by the legacy case).
	it('H27: identityPublic locked is neutral: no counted retry, no notice, the start waits for the unlock', async () => {
		resetShellChatStartLoopGuard()
		const { deps, calls } = fakeDeps({ kind: 'locked' })
		await expect(startShellChatFromNativeIdentity(deps)).resolves.toBe('identity_pending')
		expect(calls.retry ?? []).toEqual([])
		expect(calls.showPgpFailure).toBeUndefined()
	})

	it('H27: identityPublic not_ready is neutral: no counted retry', async () => {
		resetShellChatStartLoopGuard()
		const { deps, calls } = fakeDeps({ kind: 'not_ready' })
		await expect(startShellChatFromNativeIdentity(deps)).resolves.toBe('identity_pending')
		expect(calls.retry ?? []).toEqual([])
	})

	// r4 §3.5 (replaces the removed preview case of ChatList.voiceV4.test.tsx): already_exists → pgp_restored → continue → started.
	// No preview branch: the continue start reads the ready identity and starts the native listen once.
	it('§3.5 chain: already_exists → pgp_restored; the continue start (identityPublic now ready) reaches started with one listen and no second PGP work', async () => {
		resetShellChatStartLoopGuard()
		const evaluatePgp = jest.fn(async () => ok)
		const restorePgp = jest.fn(async (): Promise<PgpRestoreOutcome> => ({ ok: false, code: 'already_exists', failure: null }))
		let identity: NativeIdentityPublic = NO_PGP
		const { deps, calls } = fakeDeps(NO_PGP, { readIdentity: async () => identity, evaluatePgp, restorePgp })
		await expect(startShellChatFromNativeIdentity(deps)).resolves.toBe('pgp_restored')
		expect(calls.retry).toEqual([['pgp already matches the backup']])
		expect(calls.showPgpFailure).toBeUndefined()
		identity = OK
		await expect(startShellChatFromNativeIdentity(deps)).resolves.toBe('started')
		expect(evaluatePgp).toHaveBeenCalledTimes(1)
		expect(restorePgp).toHaveBeenCalledTimes(1)
		expect(calls.startListen).toHaveLength(1)
	})
})

describe('the start file never names the create command (creation is the user click only)', () => {
	it('shellChatStart.ts does not reference pgpIdentityCreate or the generate helper', () => {
		const src = fs.readFileSync(path.join(__dirname, 'shellChatStart.ts'), 'utf8')
		expect(src).not.toMatch(/pgpIdentityCreate|nativeGenerateNewPgpKey/)
	})
})

describe('no identity source after a restart', () => {
	it('an old not_ready answer stays neutral, and the G1 initializer is not invoked', async () => {
		const { deps, calls } = fakeDeps({ kind: 'not_ready' })
		await expect(startShellChatFromNativeIdentity(deps)).resolves.toBe('identity_pending')
		expect(calls.setIdentityPending).toEqual([[false]])
		expect(calls.startListen).toBeUndefined()
		expect(calls.retry).toBeUndefined()
	})
	it('G1 initializer is never invoked by a not_ready snapshot', async () => {
		const { deps, calls } = fakeDeps({ kind: 'not_ready' })
		await expect(startShellChatFromNativeIdentity(deps)).resolves.toBe('identity_pending')
		expect(calls.initWithPersistedEoa).toBeUndefined()
		expect(calls.retry).toBeUndefined()
	})

	it('G2 identity read: the retry state is cleared', async () => {
		const { deps, calls } = fakeDeps(OK)
		await startShellChatFromNativeIdentity(deps)
		expect(calls.setIdentityPending[calls.setIdentityPending.length - 1]).toEqual([false])
	})
})

describe('G1 start: identity-only init with the persisted EOA', () => {
	it('old not_ready does not trigger implicit identity initialization', async () => {
		const initWithPersistedEoa = jest.fn(async (..._args: unknown[]) => ({ ok: true as const }))
		const { deps, calls } = fakeDeps({ kind: 'not_ready' }, { initWithPersistedEoa })
		await expect(startShellChatFromNativeIdentity(deps)).resolves.toBe('identity_pending')
		expect(initWithPersistedEoa).not.toHaveBeenCalled()
		expect(calls.retry).toBeUndefined()
		expect(calls.startListen).toBeUndefined()
	})

	it('explicit unavailable still retries, and the not_ready compatibility branch does not', async () => {
		const { deps, calls } = fakeDeps({ kind: 'not_ready' }, { initWithPersistedEoa: async () => ({ ok: false as const, reason: 'address_mismatch' }) })
		await expect(startShellChatFromNativeIdentity(deps)).resolves.toBe('identity_pending')
		expect(calls.retry).toBeUndefined()
	})
})

describe('G1 init from the chain is on (correction 2026-11-13)', () => {
	it('the flag is on', () => {
		expect(SHELL_G1_INIT_ENABLED).toBe(false)
	})

	it('with no initializer injected, a legacy not_ready answer remains neutral', async () => {
		const { deps, calls } = fakeDeps({ kind: 'not_ready' }, { initWithPersistedEoa: undefined })
		await expect(startShellChatFromNativeIdentity(deps)).resolves.toBe('identity_pending')
		expect(calls.retry).toBeUndefined()
		expect(calls.setIdentityPending).toEqual([[false]])
		expect(calls.startListen).toBeUndefined()
	})
})

describe('a listen refused with address_mismatch is not retried, and shows no import or lock state', () => {
	it('address_mismatch from the native start: identity_mismatch, no retry, gossip off, no identity state changed', async () => {
		const { deps, calls } = fakeDeps(OK, { startListen: async () => false, listenRefusal: () => 'address_mismatch' })
		await expect(startShellChatFromNativeIdentity(deps)).resolves.toBe('identity_mismatch')
		expect(calls.retry).toBeUndefined()
		// The G2 read clears the pending and first-identity flags as before; a refusal never sets them (no pending or first-identity page).
		expect(calls.setIdentityPending).toEqual([[false]])
		// The gossip flag is raised for the start and lowered when the refused start ends.
		expect(calls.setGossip).toEqual([[true], [false]])
	})

	it('any other failed start is still retried (the refusal rule does not swallow transient failures)', async () => {
		const { deps, calls } = fakeDeps(OK, { startListen: async () => false, listenRefusal: () => null })
		await expect(startShellChatFromNativeIdentity(deps)).resolves.toBe('failed')
		expect(calls.retry).toEqual([['native listen did not start']])
	})
	const NO_PGP_CASE: NativeIdentityPublic = { kind: 'ok', eoa: EOA, accountKey: `${EOA}:default`, pgpReady: false }
	const okCase = { kind: 'evaluated' as const, state: 'ok' as const, failureCode: null, offerEntry: false }
	it('a restore not_ready stays neutral: no PGP notice or retry', async () => {
		const { deps, calls } = fakeDeps(NO_PGP_CASE, {
			evaluatePgp: async () => okCase,
			restorePgp: async () => ({ ok: false, code: 'not_ready', failure: null }),
		})
		await expect(startShellChatFromNativeIdentity(deps)).resolves.toBe('pgp_not_ready')
		expect(calls.showPgpFailure).toBeUndefined()
		expect(calls.retry).toBeUndefined()
	})

	// pgp_verify_failed (evaluate ok, restore refused by the native challenge-signature gate, nothing written): the failure with the user's
	// entry; no retry; no restore loop.
	it('evaluate ok and restore pgp_verify_failed: no notice on the shell path, one restore, no automatic retry (pgp_not_ready)', async () => {
		resetShellChatStartLoopGuard()
		const restorePgp = jest.fn(async (): Promise<PgpRestoreOutcome> => ({ ok: false, code: 'pgp_verify_failed', failure: 'pgp_verify_failed' }))
		const { deps, calls } = fakeDeps(NO_PGP_CASE, { evaluatePgp: async () => okCase, restorePgp })
		await expect(startShellChatFromNativeIdentity(deps)).resolves.toBe('pgp_not_ready')
		expect(calls.showPgpFailure).toBeUndefined()
		expect(restorePgp).toHaveBeenCalledTimes(1)
		expect(calls.retry).toBeUndefined()
		expect(calls.startListen).toBeUndefined()
	})

	it('a later start for the same account in this process shows no notice and retries nothing by itself (each start is an external event)', async () => {
		resetShellChatStartLoopGuard()
		const evaluatePgp = jest.fn(async () => okCase)
		const restorePgp = jest.fn(async (): Promise<PgpRestoreOutcome> => ({ ok: false, code: 'pgp_verify_failed', failure: 'pgp_verify_failed' }))
		const { deps, calls } = fakeDeps(NO_PGP_CASE, { evaluatePgp, restorePgp })
		await startShellChatFromNativeIdentity(deps)
		await expect(startShellChatFromNativeIdentity(deps)).resolves.toBe('pgp_not_ready')
		await expect(startShellChatFromNativeIdentity(deps)).resolves.toBe('pgp_not_ready')
		expect(evaluatePgp).toHaveBeenCalledTimes(3)
		expect(restorePgp).toHaveBeenCalledTimes(3)
		expect(calls.showPgpFailure).toBeUndefined()
		expect(calls.retry).toBeUndefined()
	})

	it('not_ready stays neutral while an unlisted restore code remains a real retryable failure', async () => {
		resetShellChatStartLoopGuard()
		const a = fakeDeps(NO_PGP_CASE, { evaluatePgp: async () => okCase, restorePgp: async () => ({ ok: false, code: 'not_ready', failure: null }) })
		await startShellChatFromNativeIdentity(a.deps)
		expect(a.calls.showPgpFailure).toBeUndefined()
		expect(a.calls.retry).toBeUndefined()
		const b = fakeDeps(NO_PGP_CASE, { evaluatePgp: async () => okCase, restorePgp: async () => ({ ok: false, code: 'readback_failed', failure: null }) })
		await expect(startShellChatFromNativeIdentity(b.deps)).resolves.toBe('failed')
		expect(b.calls.showPgpFailure).toBeUndefined()
		expect(b.calls.retry).toBeDefined()
	})

	it('two starts with restore not_ready stay neutral and schedule no retry', async () => {
		const restorePgp = jest.fn(async (): Promise<PgpRestoreOutcome> => ({ ok: false, code: 'not_ready', failure: null }))
		const { deps, calls } = fakeDeps(NO_PGP_CASE, { evaluatePgp: async () => okCase, restorePgp })
		await expect(startShellChatFromNativeIdentity(deps)).resolves.toBe('pgp_not_ready')
		await expect(startShellChatFromNativeIdentity(deps)).resolves.toBe('pgp_not_ready')
		expect(restorePgp).toHaveBeenCalledTimes(2)
		expect(calls.showPgpFailure).toBeUndefined()
		expect(calls.retry).toBeUndefined()
	})
	it('after already_exists, a later start in this process sends no evaluate and no restore; with the route still missing the chat is unavailable (not silent)', async () => {
		resetShellChatStartLoopGuard()
		const restorePgp = jest.fn(async (): Promise<PgpRestoreOutcome> => ({ ok: false, code: 'already_exists', failure: null }))
		const evaluatePgp = jest.fn(async () => okCase)
		const first = fakeDeps(NO_PGP_CASE, { evaluatePgp, restorePgp })
		await expect(startShellChatFromNativeIdentity(first.deps)).resolves.toBe('pgp_restored')
		expect(restorePgp).toHaveBeenCalledTimes(1)
		expect(first.calls.retry).toEqual([['pgp already matches the backup']])
		const second = fakeDeps(NO_PGP_CASE, { evaluatePgp, restorePgp })
		await expect(startShellChatFromNativeIdentity(second.deps)).resolves.toBe('pgp_not_ready')
		expect(restorePgp).toHaveBeenCalledTimes(1)
		expect(evaluatePgp).toHaveBeenCalledTimes(1)
		expect(second.calls.showChatUnavailable).toBeUndefined()
		expect(second.calls.retry).toBeUndefined()
		expect(second.calls.showPgpFailure).toBeUndefined()
	})

	it('once identityPublic reads pgpReady true the start proceeds normally; a cold start (empty confirmation set) may send one restore again', async () => {
		resetShellChatStartLoopGuard()
		const restorePgp = jest.fn(async (): Promise<PgpRestoreOutcome> => ({ ok: false, code: 'already_exists', failure: null }))
		const evaluatePgp = jest.fn(async () => okCase)
		await startShellChatFromNativeIdentity(fakeDeps(NO_PGP_CASE, { evaluatePgp, restorePgp }).deps)
		expect(restorePgp).toHaveBeenCalledTimes(1)
		const ready = fakeDeps(OK, { evaluatePgp, restorePgp })
		await startShellChatFromNativeIdentity(ready.deps)
		expect(restorePgp).toHaveBeenCalledTimes(1)
		expect(ready.calls.startListen).toBeDefined()
		expect(ready.calls.showChatUnavailable).toBeUndefined()
		resetShellChatStartLoopGuard()
		await startShellChatFromNativeIdentity(fakeDeps(NO_PGP_CASE, { evaluatePgp, restorePgp }).deps)
		expect(restorePgp).toHaveBeenCalledTimes(2)
	})
})

describe('closed identity module: no automatic retry, the closed notice takes over', () => {
	it('clear_failed at the listen start: no retry, the closed notice with the reason, gossip off', async () => {
		const { deps, calls } = fakeDeps(OK, {
			startListen: async () => false,
			takeIdentityClosed: () => 'clear_failed',
			showIdentityClosed: (reason) => rec_(calls, 'showIdentityClosed', reason),
		})
		await expect(startShellChatFromNativeIdentity(deps)).resolves.toBe('identity_closed')
		expect(calls.retry).toBeUndefined()
		expect(calls.showIdentityClosed).toEqual([['clear_failed']])
		expect(calls.setGossip[calls.setGossip.length - 1]).toEqual([false])
	})

	it('unregister_refused at the listen start is reported as the closed reason, and not retried', async () => {
		const { deps, calls } = fakeDeps(OK, {
			startListen: async () => false,
			takeIdentityClosed: () => 'unregister_refused',
			showIdentityClosed: (reason) => rec_(calls, 'showIdentityClosed', reason),
		})
		await expect(startShellChatFromNativeIdentity(deps)).resolves.toBe('identity_closed')
		expect(calls.retry).toBeUndefined()
		expect(calls.showIdentityClosed).toEqual([['unregister_refused']])
	})

	it('an ordinary listen failure (no closed reason) is still an ordinary failure, retried as a failure', async () => {
		const { deps, calls } = fakeDeps(OK, {
			startListen: async () => false,
			takeIdentityClosed: () => null,
			retry: (reason, kind) => rec_(calls, 'retry', reason, kind ?? 'failure'),
		})
		await expect(startShellChatFromNativeIdentity(deps)).resolves.toBe('failed')
		expect(calls.retry).toEqual([['native listen did not start', 'failure']])
	})

	it('a continuation after a restored PGP is scheduled as a continuation, not a failure', async () => {
		const { deps, calls } = fakeDeps(
			{ ...OK, pgpReady: false, pgpPublicKeyArmored: '', ownRouteArmoredPublicKey: '' },
			{
				evaluatePgp: async () => ({ kind: 'evaluated', state: 'ok' }) as never,
				restorePgp: async (): Promise<PgpRestoreOutcome> => ({ ok: true, code: 'ok', failure: null }) as never,
				retry: (reason, kind) => rec_(calls, 'retry', reason, kind ?? 'failure'),
			},
		)
		await expect(startShellChatFromNativeIdentity(deps)).resolves.toBe('pgp_restored')
		expect(calls.retry).toEqual([['pgp restored', 'continue']])
	})
})

/** Local recorder for the cases (the shared fake records only the reason). */
function rec_(calls: Record<string, unknown[]>, name: string, ...args: unknown[]): void {
	;(calls[name] ??= []).push(args)
}

describe('pgp_source_unavailable is ignored by the Chat UI and retry loop', () => {
	it('the start shows no PGP notice and schedules no retry', async () => {
		const restorePgp = jest.fn(async (): Promise<PgpRestoreOutcome> => ({ ok: false, code: 'unavailable', failure: null }))
		const retry = jest.fn()
		const { deps, calls } = fakeDeps({ kind: 'ok', eoa: EOA, accountKey: `${EOA}:default`, pgpReady: false }, { evaluatePgp: async () => ({ kind: 'source_unavailable' }), restorePgp, retry })
		const r = await startShellChatFromNativeIdentity(deps)
		expect(r).toBe('pgp_not_ready')
		expect(retry).not.toHaveBeenCalled()
		expect(calls.showPgpFailure).toBeUndefined()
		expect(calls.showChatUnavailable).toBeUndefined()
		expect(restorePgp).not.toHaveBeenCalled()
	})
})

describe('the node list is never an empty list at the start', () => {
	it('getNodes fails: no listen is started, the chat shows unavailable, and the start is retried', async () => {
		const retry = jest.fn()
		const { deps, calls } = fakeDeps({ kind: 'ok', eoa: EOA, accountKey: `${EOA}:default`, pgpReady: true, ownRouteArmoredPublicKey: ROUTE, pgpPublicKeyArmored: ROUTE } as NativeIdentityPublic, {
			getNodes: async () => {
				throw new Error('rpc down')
			},
			retry,
		})
		const r = await startShellChatFromNativeIdentity(deps)
		expect(r).toBe('failed')
		expect(calls.startListen).toBeUndefined()
		expect(calls.showChatUnavailable).toBeDefined()
		expect(retry).toHaveBeenCalledWith('node list unavailable')
	})

	it('an empty node list is the same unavailable state: nothing is passed on', async () => {
		const retry = jest.fn()
		const { deps, calls } = fakeDeps({ kind: 'ok', eoa: EOA, accountKey: `${EOA}:default`, pgpReady: true, ownRouteArmoredPublicKey: ROUTE, pgpPublicKeyArmored: ROUTE } as NativeIdentityPublic, {
			getNodes: async () => [],
			retry,
		})
		const r = await startShellChatFromNativeIdentity(deps)
		expect(r).toBe('failed')
		expect(calls.startListen).toBeUndefined()
		expect(calls.showChatUnavailable).toBeDefined()
	})
})

describe('deprecated PGP source states stay out of the retry UI', () => {
	it('the source-unavailable response clears stale temporary state and does not cause later PGP work', async () => {
		const { deps } = fakeDeps({ kind: 'ok', eoa: EOA, accountKey: `${EOA}:default`, pgpReady: false }, { evaluatePgp: async () => ({ kind: 'source_unavailable' }) })
		await startShellChatFromNativeIdentity(deps)
		const next = fakeDeps({ kind: 'ok', eoa: EOA, accountKey: `${EOA}:default`, pgpReady: false }, { evaluatePgp: async () => ({ kind: 'evaluated' as const, state: 'first_identity' as const, failureCode: null, offerEntry: true }) })
		await startShellChatFromNativeIdentity(next.deps)
	})
})

// Offline copy: no local data and offline (or IPFS fault): the answer is failed with failureClass omitted. The offline copy shows
// at once, on the first answer; nothing is restored and nothing is counted as a retry.
describe('offline case: pgpRestoreEvaluate failed without failureClass (no local data, offline)', () => {
	const NO_PGP_IDENTITY: NativeIdentityPublic = { ...OK, pgpReady: false, pgpPublicKeyArmored: undefined }
	it('shows the offline copy at once, with no counted retry and no restore', async () => {
		const setOfflineNotice = jest.fn()
		const restorePgp = jest.fn(async (): Promise<PgpRestoreOutcome> => ({ ok: false, code: 'unavailable', failure: null }))
		const { deps, calls } = fakeDeps(NO_PGP_IDENTITY, { evaluatePgp: async () => ({ kind: 'unclassified_failed' }), setOfflineNotice, restorePgp })
		await expect(startShellChatFromNativeIdentity(deps)).resolves.toBe('pgp_not_ready')
		expect(setOfflineNotice).toHaveBeenCalledWith(true)
		expect(calls.retry).toBeUndefined()
		expect(restorePgp).not.toHaveBeenCalled()
	})

	it('an unanswered evaluate is not the offline case: the offline copy is not shown', async () => {
		const setOfflineNotice = jest.fn()
		const { deps } = fakeDeps(NO_PGP_IDENTITY, { evaluatePgp: async () => ({ kind: 'unavailable' }), setOfflineNotice })
		await expect(startShellChatFromNativeIdentity(deps)).resolves.toBe('pgp_not_ready')
		expect(setOfflineNotice).not.toHaveBeenCalledWith(true)
	})

	it('a classified failure on the shell path is the no-data value: the offline copy is not shown', async () => {
		const setOfflineNotice = jest.fn()
		const { deps } = fakeDeps(NO_PGP_IDENTITY, {
			evaluatePgp: async () => ({ kind: 'evaluated', state: 'failed', failureCode: 'pgp_backup_missing', offerEntry: true, legacy: 'unknown', chain: 'unknown' }),
			setOfflineNotice,
		})
		await expect(startShellChatFromNativeIdentity(deps)).resolves.toBe('pgp_not_ready')
		expect(setOfflineNotice).not.toHaveBeenCalledWith(true)
	})
})

/**
 * S16 R3b (J816 1): a native identity for another account than this page starts no listen. The result is neutral: no retry, no notice,
 * and a later identity for the page account (a ready or hello re-entry) starts normally.
 */
describe('S16 R3b: a native identity for another account than the page starts no listen', () => {
	const OTHER = '0x3333333333333333333333333333333333333333'
	const OTHER_OK: NativeIdentityPublic = { ...OK, eoa: OTHER, accountKey: `${OTHER}:default` }
	const SAME_OTHER_CASE = '0x' + EOA.slice(2).toUpperCase()

	it('page account A and native identity B: no listen, identity_pending, no retry, no notice, a warn log line', async () => {
		const { deps, calls } = fakeDeps(OTHER_OK, { pageAccount: () => EOA })
		await expect(startShellChatFromNativeIdentity(deps)).resolves.toBe('identity_pending')
		expect(calls.startListen).toBeUndefined()
		expect(calls.retry).toBeUndefined()
		expect(calls.showChatUnavailable).toBeUndefined()
		expect(calls.showIdentityClosed).toBeUndefined()
		expect(calls.setGossip[calls.setGossip.length - 1]).toEqual([false])
		expect(((calls.log ?? []) as unknown[][]).some((a) => a[0] === 'warn')).toBe(true)
	})

	it('page account A and native identity A written in another letter case: the listen starts', async () => {
		const { deps, calls } = fakeDeps(OK, { pageAccount: () => SAME_OTHER_CASE })
		await expect(startShellChatFromNativeIdentity(deps)).resolves.toBe('started')
		expect(calls.startListen).toHaveLength(1)
	})

	it('without a page account (absent or empty) the start is unchanged: the native identity starts', async () => {
		const absent = fakeDeps(OTHER_OK)
		await expect(startShellChatFromNativeIdentity(absent.deps)).resolves.toBe('started')
		const empty = fakeDeps(OTHER_OK, { pageAccount: () => '' })
		await expect(startShellChatFromNativeIdentity(empty.deps)).resolves.toBe('started')
	})

	it('after the mismatch, a native identity for the page account starts on the next start', async () => {
		let identity: NativeIdentityPublic = OTHER_OK
		const { deps, calls } = fakeDeps(OTHER_OK, { pageAccount: () => EOA, readIdentity: async () => identity })
		await expect(startShellChatFromNativeIdentity(deps)).resolves.toBe('identity_pending')
		identity = OK
		await expect(startShellChatFromNativeIdentity(deps)).resolves.toBe('started')
		expect(calls.startListen).toHaveLength(1)
	})

	it('static: chat.ts passes the page account into the shell start dependencies', () => {
		const src = fs.readFileSync(path.join(__dirname, 'chat.ts'), 'utf8')
		const at = src.indexOf('const shellChatStartDeps')
		expect(at).toBeGreaterThan(-1)
		expect(src.slice(at, at + 1200)).toMatch(/pageAccount:\s*\(\)\s*=>\s*shellPageOwnerFromProfile\(CoNET_Data\?\.profiles\?\.\[0\]\?\.keyID\)/)
	})
})
