/**
 * 2026-11-30 (PWA engineering seat): the start route of a locally invalid mnemonic through the REAL storage read chain.
 *
 * Chain under test (production code, not replaced): AppEntryGate → checkStorageWithTransientRetry → readStorageWithStatus → readPageIdbInit,
 * and on a valid native plaintext the write-back persistPageIdbMnemonic (wrap, durable put, read-back).
 * I/O boundaries only are replaced, all synthetic: PouchDB is an in-memory document store (every put is recorded), the device IndexedDB is
 * fake-indexeddb, WebCrypto is Node's implementation, and the native shell is a trusted-bridge double answering the pre-read and walletStatus.
 * The public BIP-39 test phrases are used. Derivation is the real ethers package, except for the three pinned valid vectors: jsdom cannot finish
 * ethers' derivation (a Buffer from another realm fails its BytesLike check), so those three return the address pinned from the real package
 * (verified by consumerWalletGate.mnemonicVerdict.test.ts in node). Every other phrase, including the invalid ones, runs the real ethers code.
 */
import 'fake-indexeddb/auto'
import './AppEntryGate.realStoragePreread.env'
import { act, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { encodeInitRaw, parseInitRaw } from '@/services/initRecordCodec'
import AppEntryGate from './AppEntryGate'
import { setNativeReadCapMsForTest } from '@/services/nativeReadDeadline'
import { ethers } from 'ethers'
import { persistPageIdbMnemonic } from '@/services/beamio'
import * as walletSwitchSignal from '@/services/walletSwitchSignal'
import { clearPendingCreateTag, markPendingForwardSent, readPendingCreateRecord, readPendingCreateRecordChecked, writePendingCreateTag } from '@/services/pendingCreateTag'
import * as beamioModule from '@/services/beamio'
import { clearResumeFired, hasResumeFired, resetResumeCreateForTest, resumeCreateCheck as realResumeCreateCheck } from '@/services/resumeCreate'
import { dismissResumeNotice, getResumeNotice } from '@/services/resumeNotice'

// Public BIP-39 test phrases. PHRASE_BAD fails the word list (a confirmed invalid local mnemonic, real ethers). PHRASE_FAULT is a synthetic
// derivation fault (the derivation throws a runtime error): undecidable, never a verdict about the phrase.
const PHRASE_LOCAL = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
const PHRASE_NATIVE = 'zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo wrong'
const PHRASE_OTHER = 'letter advice cage absurd amount doctor acoustic avoid letter advice cage above'
const PHRASE_BAD = 'undecodable synthetic phrase words here'
const PHRASE_FAULT = 'runtime fault synthetic phrase words here'
// The pinned EOAs (lower case) of the three valid vectors, as the real ethers package derives them.
const EOA_LOCAL = '0x9858effd232b4033e47d90003d41ec34ecaeda94'
const EOA_NATIVE = '0xfc2077ca7f403cbeca41b1b0f62d91b5ea631b5e'
const EOA_OTHER = '0x3061750d3df69ef7b8d4407cb7f3f879fd9d2398'
const PINNED_EOA: Record<string, string> = { [PHRASE_LOCAL]: EOA_LOCAL, [PHRASE_NATIVE]: EOA_NATIVE, [PHRASE_OTHER]: EOA_OTHER }

jest.mock('../locale/beamioLocale', () => ({ tu: (key: string) => key }))
jest.mock('@/locale/beamioLocale', () => ({ tu: (key: string) => key }), { virtual: true })
jest.mock('./PgpRestoreFailedNotice', () => () => null)
jest.mock('./PgpFirstIdentityNotice', () => () => null)
jest.mock('../services/pgpRestore', () => ({ getPgpRestoreFailure: () => null, subscribePgpRestoreFailure: () => () => undefined }))
jest.mock('../services/shellIdentitySource', () => ({
	getShellFirstIdentity: () => false,
	getShellIdentityPending: () => false,
	subscribeShellFirstIdentity: () => () => undefined,
	subscribeShellIdentityPending: () => () => undefined,
	setShellIdentityPending: () => undefined,
	setShellFirstIdentity: () => undefined,
	persistShellEoa: () => undefined,
	readPersistedShellEoa: jest.fn(() => ''),
}))
jest.mock('@/providers/DaemonProvider', () => ({ useDaemonContext: () => ({ setIsInitialLoading: () => undefined }) }), { virtual: true })
// I/O boundary: the in-memory document store. Every put is recorded; the documents are reachable for seeding and inspection.
jest.mock('pouchdb', () => {
	// one store for every database name (the page keeps its records in one local database): created at load, so a seed before the first read lands here
	const store = new Map<string, { _id: string; _rev: string; title?: string }>()
	function PouchDB(_name: string) {
		const docs = store
		const g = globalThis as { __pouchPuts?: string[] }
		return {
			get: async (id: string) => {
				// r4 test seam: a held page read (the start waiting on it has begun but has not read natively)
				const hold = (globalThis as { __pouchGetHold?: Promise<unknown> | null }).__pouchGetHold
				if (hold) await hold
				// r5 test seam: a per-document hook (a read of one named document held apart from the others)
				const hook = (globalThis as { __pouchGetHook?: ((id: string) => Promise<unknown> | void) | null }).__pouchGetHook
				if (hook) await hook(id)
				const d = docs.get(id)
				if (!d) {
					const e: { status?: number; name?: string; message?: string } = new Error('missing')
					e.status = 404
					e.name = 'not_found'
					throw e
				}
				return { ...d }
			},
			put: async (doc: { _id: string; _rev?: string; title?: string }) => {
				// test seams: a one-shot hook runs after the caller's read and before the write (a concurrent writer), a one-shot failure
				const hook = (globalThis as { __putHook?: ((d: { _id: string }) => void) | null }).__putHook
				if (hook) {
					;(globalThis as { __putHook?: unknown }).__putHook = null
					hook(doc)
				}
				const failFor = (globalThis as { __putFailFor?: string | null }).__putFailFor
				if (failFor && failFor === doc._id) {
					;(globalThis as { __putFailFor?: unknown }).__putFailFor = null
					const e: { status?: number; name?: string; message?: string } = new Error('synthetic write failure')
					e.status = 500
					e.name = 'internal_server_error'
					throw e
				}
				const cur = docs.get(doc._id)
				if (cur && doc._rev !== cur._rev) {
					const e: { status?: number; name?: string } = new Error('conflict')
					e.status = 409
					e.name = 'conflict'
					throw e
				}
				const rev = `${cur ? Number(cur._rev.split('-')[0]) + 1 : 1}-m`
				docs.set(doc._id, { _id: doc._id, _rev: rev, title: doc.title })
				;(g.__pouchPuts ??= []).push(doc._id)
				return { ok: true, id: doc._id, rev }
			},
			remove: async (doc: { _id: string }) => {
				docs.delete(doc._id)
				;(g.__pouchPuts ??= []).push(`remove:${doc._id}`)
			},
			close: async () => undefined,
		}
	}
	return { __esModule: true, default: PouchDB, __store: store }
})
jest.mock('@/services/pendingSync', () => ({
	markPendingSync: (reason: string) => {
		;(globalThis as { __pendingMarks?: string[] }).__pendingMarks!.push(reason)
	},
	takePendingSync: () => null,
}), { virtual: true })
jest.mock('@/services/pendingServerSync', () => ({ registerPendingSender: jest.fn() }), { virtual: true })
jest.mock('@/services/shellRecordStore', () => ({ resumeDeferredWrite: jest.fn(), allowFirstNativeWrite: jest.fn(), retryDeferredWriteNow: jest.fn(), retryDeferredWriteNow2: jest.fn() }), { virtual: true })
jest.mock('@/services/nativeKeyState', () => ({ installNativeNoKeyWatcher: () => null, NO_KEY_ERROR: 'no_key' }), { virtual: true })
jest.mock('@/services/nativeWalletEstablished', () => ({ NATIVE_WALLET_ESTABLISHED_EVENT: 'beamio:native-wallet-established', announceNativeWalletEstablished: jest.fn() }), { virtual: true })
jest.mock('@/services/nativeFlowPending', () => ({ NATIVE_FLOW_PENDING_EVENT: 'beamio:native-flow-pending' }), { virtual: true })
jest.mock('@/services/pgpMigrationRunner', () => ({ startPgpMigrationOnce: jest.fn() }), { virtual: true })
// r7: the call module is idle (the late resume route is idle-only; the real module loads on demand and counts as busy until loaded)
// r8: the device wallet's address from the trusted channel (the pending-create check asks it before a resume is routed)
jest.mock('@/services/walletEoaAddress', () => ({
	readWalletEoaAddress: async () => {
		const ng = globalThis as { __nativeEoa?: string; __nativeEoaHold?: Promise<unknown> | null; __nativeAsked?: boolean }
		if (ng.__nativeEoaHold) {
			ng.__nativeAsked = true
			await ng.__nativeEoaHold
		}
		return { kind: 'address', eoa: ng.__nativeEoa }
	},
}), { virtual: true })
jest.mock('@/utils/voiceCallSession', () => ({ browserVoiceCallBusyFor: () => !!(globalThis as { __voiceBusy?: boolean }).__voiceBusy }), { virtual: true })
// r6: the registry check of a pending create record is the I/O boundary (held per test); the record store and the routing are the real code
jest.mock('@/services/resumeCreate', () => {
	const actual = jest.requireActual('@/services/resumeCreate')
	return {
		...actual,
		resumeCreateCheck: (...a: unknown[]) => {
			const hook = (globalThis as { __resumeCheck?: ((...x: unknown[]) => Promise<unknown>) | null }).__resumeCheck
			const gg = globalThis as { __resumeCalls?: number }
			gg.__resumeCalls = (gg.__resumeCalls ?? 0) + 1
			return hook ? hook(...a) : (actual.resumeCreateCheck as (...x: unknown[]) => Promise<unknown>)(...a)
		},
	}
})
jest.mock('@/services/shellChatCapability', () => ({
	// r8: the chat capability start is counted (it is an effect of an entry, so it follows the entry's verdict)
	ensureShellChatState: () => {
		const cg = globalThis as { __chatCalls?: number }
		cg.__chatCalls = (cg.__chatCalls ?? 0) + 1
		return Promise.resolve('chat_unavailable')
	},
	shellChatBlockedNow: () => true,
}), { virtual: true })
jest.mock('@/services/nativeChatRouteRegister', () => ({
	helloWithinWindow: () => true,
	onHelloValid: () => () => undefined,
	getCachedHello: () => undefined,
	getCachedHelloRaw: () => undefined,
	// r5 test seam: the Nth capability probe of the run can be held (a start waiting between its page read and its read of the late slot)
	probeNativeCapabilities: async () => {
		const pg = globalThis as { __probeCalls?: number; __probeHook?: ((n: number) => Promise<unknown> | void) | null }
		pg.__probeCalls = (pg.__probeCalls ?? 0) + 1
		if (pg.__probeHook) {
			const held = await pg.__probeHook(pg.__probeCalls)
			// a hook may also give the answer of that probe (e.g. unanswered)
			if (held && typeof held === 'object' && 'answered' in (held as object)) return held as never
		}
		return { answered: true, capabilities: ['identity.native-keys.v1'] }
	},
	requestNativeAck: jest.fn(async () => ({ kind: 'none' })),
}), { virtual: true })
jest.mock('@/services/nativeWallet', () => ({
	NATIVE_WALLET_READY_EVENT: 'beamio:native-wallet-ready',
	notifyNativeWalletReady: jest.fn(),
	publicWalletSeed: (eoa: string) => ({ profiles: [{ keyID: eoa, isPrimary: true }] }),
	reachNativeWallet: async () => ({ status: 'unknown' }),
	rememberNativeEoa: jest.fn(),
	releaseInitLockedHold: jest.fn(),
	takeInitRefusal: () => null,
}), { virtual: true })
// the real module is kept (injectShellSessionKey and the rest are its own); only the native hold and the signer state are replaced
jest.mock('@/services/shellSessionSigner', () => ({
	...jest.requireActual('@/services/shellSessionSigner'),
	// r6: the holds and releases are counted (a superseded adoption must not release a hold that is not its own)
	holdShellSessionFromPhrase: (_phrase: string, eoa: string) => {
		;((globalThis as { __holds?: string[] }).__holds ??= []).push(String(eoa))
		// r15: the hold can be refused (the attempt is recorded either way)
		return (globalThis as { __holdRefuse?: boolean }).__holdRefuse ? { kind: 'refused', code: 'synthetic_refused' } : { kind: 'ok' }
	},
	releaseShellSessionSignerHold: () => {
		;(globalThis as { __releases?: number }).__releases = ((globalThis as { __releases?: number }).__releases ?? 0) + 1
	},
	loadShellSessionSigner: jest.fn(),
	recordCarriesAccountKey: () => false,
	refreshShellSessionInMemory: jest.fn(),
	shellSessionEoa: () => '',
}), { virtual: true })
jest.mock('@/utils/globals', () => ({ setCoNET_Data: jest.fn() }), { virtual: true })
jest.mock('@/components/PasscodeLockScreen', () => () => null, { virtual: true })
jest.mock('@/services/walletVaultEvents', () => ({ VAULT_LOCKED_EVENT: 'beamio:vault-locked' }), { virtual: true })
// r6: the splash is observable (a marker while it is visible)
jest.mock('@/components/SplashScreen', () => {
	const R = require('react')
	return () => R.createElement('div', null, 'SPLASH-VISIBLE')
}, { virtual: true })
jest.mock('@/components/EmbeddedPwaUpdateBanner', () => ({ EmbeddedPwaUpdateBanner: () => null }), { virtual: true })
jest.mock('@/pages/Home/LoadingPage', () => {
	const R = require('react')
	return () => R.createElement('div', null, 'ONBOARDING-PAGE')
}, { virtual: true })
jest.mock('@/utils/cashTreesNativeNfc', () => ({ isCashTreesNativeWebView: () => true, getCashTreesNativeNfcHost: () => null }), { virtual: true })
jest.mock('@/utils/cashTreesNativePwaLog', () => ({
	publishNativePwaLog: (_level: string, message: string) => {
		;(globalThis as { __logs?: string[] }).__logs!.push(String(message))
		// r5 test seam: a hook that runs at one named log line (the line is published in the same synchronous run as the step that follows it)
		const hook = (globalThis as { __logHook?: ((m: string) => void) | null }).__logHook
		if (hook) hook(String(message))
	},
}), { virtual: true })
jest.mock('@/services/shellContext', () => ({ isShellContext: () => true }), { virtual: true })
jest.mock('@/services/shellStoreWait', () => {
	const actual = jest.requireActual('../services/shellStoreWait')
	return { ...actual, nativeStoreWaitDelayMs: () => 0, splashDeadlineAction: () => 'release' }
}, { virtual: true })
jest.mock('@/services/shellMnemonicSync', () => {
	const actual = jest.requireActual('../services/shellMnemonicSync')
	return {
		...actual,
		pageSyncPayload: (ev: { kind: string; phrase?: string; eoa?: string }) => (ev.kind === 'valid' && ev.phrase && ev.eoa ? { phrase: ev.phrase, eoa: ev.eoa } : null),
		shellMnemonicSync: {
			...actual.shellMnemonicSync,
			sync: async (phrase: string, eoa: string) => {
				;(globalThis as { __syncCalls?: Array<{ phrase: string; eoa: string }> }).__syncCalls!.push({ phrase, eoa })
				return { kind: 'synced', tx: 1 }
			},
		},
	}
}, { virtual: true })
// trusted native bridge double: the pre-read answers come from a queue; walletStatus and passcodeStatus are settable per case
jest.mock('@/services/nativeRecovery', () => ({
	queryNativeWalletStatus: async () => {
		const g = globalThis as { __calls?: { walletStatus: number }; __walletStatusAnswer?: unknown }
		g.__calls!.walletStatus += 1
		return g.__walletStatusAnswer ?? { status: 'no_key' }
	},
	nativeRecoveryOpen: jest.fn(),
	onNativeRecoveryResult: jest.fn(() => () => undefined),
	recoveryOpenErrorKey: () => '',
	nativeRecoveryCopyKey: () => null,
	queryNativeWalletState: jest.fn(async () => ({ status: 'unknown' })),
	queryNativePasscodeStatus: async () => ({ walletState: 'not_reported', hasKey: 'not_reported' }),
	queryNativeMnemonicPreread: async () => {
		const g = globalThis as { __calls?: { preread: number; prereadSent?: number }; __prereadAnswers?: unknown[]; __prereadDeferred?: Promise<unknown> | null; __prereadHoldFrom?: number | null; __prereadByCall?: Record<number, Promise<unknown>> | null; __prereadHook?: (() => void) | null }
		g.__calls!.preread += 1
		;(globalThis as { __order?: string[] }).__order!.push('preread')
		// r17 test seam: one action run when the pre-read is asked (after the start's first page read, before any adoption read), then cleared
		const seam = g.__prereadHook
		if (seam) {
			g.__prereadHook = null
			seam()
		}
		// r3: an answer given per call number (1 = the first read of the run), so that reads of different starts can be held apart
		const byCall = g.__prereadByCall?.[g.__calls!.preread]
		if (byCall) return byCall
		const deferred = g.__prereadDeferred
		// the deferred answer is given from call number __prereadHoldFrom on (default: every call)
		if (deferred && g.__calls!.preread >= (g.__prereadHoldFrom ?? 1)) return deferred
		const list = g.__prereadAnswers ?? []
		return list.length > 1 ? list.shift() : (list[0] ?? { kind: 'unknown' })
	},
}), { virtual: true })
jest.mock('@/utils/ephemeralCouponClaimWallet', () => ({ ensureEphemeralWalletForCouponClaim: jest.fn() }), { virtual: true })
jest.mock('@/utils/beamioWalletReadyEvent', () => ({ BEAMIO_WALLET_READY_EVENT: 'beamio:wallet-ready', dispatchBeamioWalletReady: jest.fn() }), { virtual: true })
jest.mock('@/services/bridgeGuard', () => ({ IDENTITY_CAPABILITY_MISSING: 'identity_capability_missing' }), { virtual: true })
// the real beamio module loads these worker bridges, which cannot run in jest (import.meta); a call fails closed
jest.mock('@/workers/appDaemon/client', () => ({}))
jest.mock('@/workers/beamioTag/client', () => ({}))
jest.mock('@/services/chatWorkerBridge', () => ({}))
jest.mock('@/services/chatMediaWorkerBridge', () => ({}))
jest.mock('@/services/argon2WorkerBridge', () => ({
	argon2idAsync: () => {
		throw new Error('argon2idAsync must not run in this test')
	},
}))
jest.mock('@/services/pwaWalletSyncTransport', () => ({
	pwaWalletSync: async () => ({ kind: 'synced', tx: 1 }),
	isMnemonicCipherEnvelope: (x: unknown) => !!x && typeof x === 'object' && (x as { v?: unknown }).v === 3,
}), { virtual: true })

const g = globalThis as Record<string, any>
const docs = (): Map<string, { title?: string }> => (jest.requireMock('pouchdb') as { __store: Map<string, { title?: string }> }).__store
const seedInit = (record: unknown) => {
	const m = docs()
	m.set('init', { _id: 'init', _rev: '1-seed', title: encodeInitRaw(record as Record<string, unknown>) } as never)
}
const initRecord = (): Record<string, unknown> | null => {
	const raw = docs().get('init')?.title
	return raw ? parseInitRaw(raw) : null
}
const docIds = () => Array.from(docs().keys()).sort()
const gateLogs = (): string[] => g.__logs ?? []
const writeGateOpened = (): boolean => gateLogs().some((l) => l.includes('page write gate open'))

function renderAt(path: string) {
	return render(
		<MemoryRouter initialEntries={[path]}>
			<Routes>
				<Route element={<AppEntryGate />}>
					<Route path="/settings" element={<div>SETTINGS-PAGE</div>} />
					<Route path="/free" element={<div>FREE-PAGE</div>} />
				</Route>
			</Routes>
		</MemoryRouter>,
	)
}
const settle = (ms: number) => act(async () => {
	await new Promise((resolve) => setTimeout(resolve, ms))
})

afterEach(() => {
	jest.restoreAllMocks()
	setNativeReadCapMsForTest(null)
	if (process.env.GATE_DEBUG) process.stdout.write(`\n[GATE-LOG ${expect.getState().currentTestName}]\n${(g.__logs ?? []).join('\n')}\n[DOCS ${docIds().join(',')}] ${docs().get('init')?.title?.slice(0, 40) ?? '-'}\n[PUTS ${(g.__pouchPuts ?? []).join(',')}]\n`)
})

const realFromPhrase = ethers.Wallet.fromPhrase.bind(ethers.Wallet)
beforeEach(() => {
	jest.spyOn(ethers.Wallet, 'fromPhrase').mockImplementation(((phrase: string, ...rest: unknown[]) => {
		const key = String(phrase).trim().replace(/\s+/g, ' ').toLowerCase()
		if (key === PHRASE_FAULT) throw new TypeError('synthetic derivation fault')
		const pinned = PINNED_EOA[key]
		if (pinned) return { address: pinned } as never
		return (realFromPhrase as (p: string, ...r: unknown[]) => unknown)(phrase, ...rest) as never
	}) as never)
	setNativeReadCapMsForTest(null)
	;(globalThis as { __putHook?: unknown }).__putHook = null
	;(globalThis as { __putFailFor?: unknown }).__putFailFor = null
	docs().clear()
	g.__prereadAnswers = []
	g.__prereadDeferred = null
	g.__prereadHoldFrom = null
	g.__prereadByCall = null
	g.__prereadHook = null
	g.__walletStatusAnswer = { status: 'no_key' }
	g.__calls = { preread: 0, walletStatus: 0 }
	g.__pouchPuts = []
	g.__pendingMarks = []
	g.__syncCalls = []
	g.__logs = []
	g.__order = []
	g.__pouchGetHold = null
	g.__pouchGetHook = null
	g.__holdRefuse = false
	g.__pouchPuts = []
	g.__resumeCheck = null
	g.__resumeCalls = 0
	g.__voiceBusy = false
	g.__chatCalls = 0
	g.__nativeEoa = EOA_NATIVE
	g.__nativeEoaHold = null
	g.__nativeAsked = false
	resetResumeCreateForTest()
	dismissResumeNotice()
	g.__holds = []
	g.__releases = 0
	window.localStorage.clear()
	g.__logHook = null
	g.__probeHook = null
	g.__probeCalls = 0
})

describe('real storage read chain: a locally invalid page mnemonic', () => {
	it('R1 confirmed invalid phrase + native absent: the pre-read is sent, then onboarding; the stored record is byte-identical and nothing is written', async () => {
		seedInit({ mnemonicPhrase: PHRASE_BAD, profiles: [{ keyID: EOA_LOCAL, isPrimary: true }], beamio: {} })
		const before = JSON.stringify(initRecord())
		g.__prereadAnswers = [{ kind: 'absent' }]
		renderAt('/settings')
		await waitFor(() => expect(screen.getByText('ONBOARDING-PAGE')).toBeTruthy(), { timeout: 6000 })
		expect(g.__calls.preread).toBeGreaterThanOrEqual(1)
		expect(screen.queryByText('SETTINGS-PAGE')).toBeNull()
		expect(JSON.stringify(initRecord())).toBe(before)
		expect(g.__pouchPuts).toEqual([])
		expect(writeGateOpened()).toBe(false)
		expect(g.__pendingMarks).toEqual([])
	})

	it('R2 confirmed invalid phrase (other owner) + native valid plaintext: the native phrase is written to its own document, read back, then the home; the old record is kept', async () => {
		seedInit({ mnemonicPhrase: PHRASE_BAD, profiles: [{ keyID: EOA_LOCAL, isPrimary: true }], beamio: {} })
		const before = JSON.stringify(initRecord())
		g.__prereadAnswers = [{ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE }]
		renderAt('/settings')
		await waitFor(() => expect(screen.getByText('SETTINGS-PAGE')).toBeTruthy(), { timeout: 6000 })
		expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
		expect(gateLogs().some((l) => l.includes('writeback=verified'))).toBe(true)
		// the old record document is untouched; the native account is written to its own document and reads back as that account
		expect(JSON.stringify(initRecord())).toBe(before)
		const written = docIds().filter((id) => id !== 'init' && !id.startsWith('_'))
		expect(written.length).toBeGreaterThan(0)
	})

	it('a confirmed invalid phrase of the same account as the native valid phrase: enters the home in memory on the native account; zero writes, no write permit, no other account group written', async () => {
		seedInit({ mnemonicPhrase: PHRASE_BAD, profiles: [{ keyID: EOA_NATIVE, isPrimary: true }], beamio: {} })
		const before = JSON.stringify(initRecord())
		const idsBefore = docIds()
		g.__prereadAnswers = [{ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE }]
		renderAt('/settings')
		await waitFor(() => expect(gateLogs().some((l) => l.includes('writeback='))).toBe(true), { timeout: 6000 })
		await settle(50)
		// (a) the entry is on the pre-read account (the one its mnemonic derives), in memory
		expect(screen.queryByText('SETTINGS-PAGE')).not.toBeNull()
		expect(gateLogs().some((l) => l.includes('entering on the pre-read account in memory'))).toBe(true)
		// (b) zero writes: the local record bytes are unchanged and nothing is put
		expect(JSON.stringify(initRecord())).toBe(before)
		expect(g.__pouchPuts).toEqual([])
		// (c) no write permit opened: a general save made after the entry is still discarded
		expect(writeGateOpened()).toBe(false)
		expect(require('@/services/beamio').consultPageWriteGate('after_entered_in_memory')).toBe(false)
		// (d) no write into any account's group: the set of stored documents is unchanged
		expect(docIds()).toEqual(idsBefore)
	})

	it('R4 native absent + walletStatus unlocked: the address alone never opens the home or the write permit; the pre-read is asked again and a second absence holds (no onboarding)', async () => {
		seedInit({ profiles: [{ keyID: EOA_NATIVE, isPrimary: true }], beamio: {} })
		g.__prereadAnswers = [{ kind: 'absent' }]
		g.__walletStatusAnswer = { status: 'unlocked', eoa: EOA_NATIVE }
		renderAt('/settings')
		await settle(300)
		expect(screen.queryByText('SETTINGS-PAGE')).toBeNull()
		expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
		expect(writeGateOpened()).toBe(false)
		expect(g.__calls.preread).toBeGreaterThanOrEqual(2)
		expect(g.__pouchPuts).toEqual([])
	})

	// Finding (2026-11-30): a key-only page copy (a private key, no mnemonic) is 'unknown no_mnemonic_record' at the read layer (pageReadClassification
	// SR-03). The start therefore holds before any native pre-read: the not_ready key_only navigation (gate phraseUnreadable) is not reached in a
	// shell. Nothing is written, deleted or navigated. Owner decision needed to classify the key-only copy as confirmed absent.
	it('R5 key-only page copy (SR-03 unknown) + native not_ready key_only: the onboarding (J48, PM), one confirming pre-read, record kept', async () => {
		seedInit({ profiles: [{ keyID: EOA_LOCAL, isPrimary: true, privateKeyArmor: 'synthetic-armor' }], beamio: {} })
		const before = JSON.stringify(initRecord())
		g.__prereadAnswers = [{ kind: 'absent' }]
		g.__walletStatusAnswer = { status: 'not_ready', notReadyReason: 'key_only' }
		renderAt('/settings')
		await settle(400)
		expect(screen.getByText('ONBOARDING-PAGE')).toBeTruthy()
		expect(screen.queryByText('SETTINGS-PAGE')).toBeNull()
		expect(g.__calls.preread).toBe(1)
		expect(JSON.stringify(initRecord())).toBe(before)
		expect(g.__pouchPuts).toEqual([])
		expect(writeGateOpened()).toBe(false)
	})
	it('R10 page envelope whose EOA is not the record keyID (identity conflict): the local wallet is unreadable, so onboarding (守则第 7 条); the native pre-read is asked once (SPEC v5 §3); record kept, nothing written', async () => {
		const cipher = { v: 3, mode: 'passcode', alg: 'AES-256-GCM', kdf: 'argon2id', salt: 'c2FsdA==', iv: 'aXY=', ct: 'Y3Q=', eoa: EOA_OTHER }
		seedInit({ mnemonicPhrase: cipher, profiles: [{ keyID: EOA_LOCAL, isPrimary: true }], beamio: {} })
		const before = JSON.stringify(initRecord())
		g.__prereadAnswers = [{ kind: 'absent' }]
		renderAt('/settings')
		await settle(400)
		expect(screen.queryByText('ONBOARDING-PAGE')).toBeTruthy()
		expect(screen.queryByText('SETTINGS-PAGE')).toBeNull()
		expect(g.__calls.preread).toBe(1)
		expect(JSON.stringify(initRecord())).toBe(before)
		expect(g.__pouchPuts).toEqual([])
	})

	// D142 B3 (T3-1, J489 W2): the retired keyID-mismatch hold. The valid page mnemonic is the account: entered on its EOA, the record kept as it is
	it('R10b (T3-1) valid page mnemonic of another EOA than the keyID: entered on the mnemonic account, no onboarding, record kept, nothing written', async () => {
		seedInit({ mnemonicPhrase: PHRASE_OTHER, profiles: [{ keyID: EOA_LOCAL, isPrimary: true }], beamio: {} })
		const before = JSON.stringify(initRecord())
		g.__prereadAnswers = [{ kind: 'absent' }]
		renderAt('/settings')
		await settle(400)
		expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
		expect(screen.queryByText('SETTINGS-PAGE')).not.toBeNull()
		expect(JSON.stringify(initRecord())).toBe(before)
		expect(g.__pouchPuts).toEqual([])
		expect(gateLogs().some((l) => l.includes('page_mnemonic_keyid_mismatch'))).toBe(true)
	})

	it('unreadable page document (corrupt JSON) + native valid: enters the home in memory on the native account; the damaged bytes unchanged, nothing written, no write permit, no other group', async () => {
		const m = docs()
		m.set('init', { _id: 'init', _rev: '1-seed', title: 'not-a-record!!' } as never)
		const corruptBefore = JSON.stringify(m.get('init'))
		const idsBefore = docIds()
		g.__prereadAnswers = [{ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE }]
		renderAt('/settings')
		await settle(400)
		// (a) the entry is on the pre-read account (the one its mnemonic derives), in memory
		expect(screen.queryByText('SETTINGS-PAGE')).not.toBeNull()
		expect(gateLogs().some((l) => l.includes('entering on the pre-read account in memory'))).toBe(true)
		// (b) zero writes: the damaged document's bytes are unchanged and nothing is put
		expect(JSON.stringify(m.get('init'))).toBe(corruptBefore)
		expect(m.get('init')?.title).toBe('not-a-record!!')
		expect(g.__pouchPuts).toEqual([])
		// (c) no write permit opened
		expect(writeGateOpened()).toBe(false)
		// (d) no write into another account's group: the set of stored documents is unchanged
		expect(docIds()).toEqual(idsBefore)
	})
})

describe('real storage read chain: a runtime derivation fault, ciphertext routes and read deadlines', () => {
	it('R5b the page phrase derivation faults at runtime (undecidable, not a qualifying phrase): the onboarding (J48, PM), one confirming pre-read, nothing written', async () => {
		seedInit({ mnemonicPhrase: PHRASE_FAULT, profiles: [{ keyID: EOA_LOCAL, isPrimary: true }], beamio: {} })
		const before = JSON.stringify(initRecord())
		g.__prereadAnswers = [{ kind: 'absent' }]
		renderAt('/settings')
		await settle(400)
		expect(screen.getByText('ONBOARDING-PAGE')).toBeTruthy()
		expect(screen.queryByText('SETTINGS-PAGE')).toBeNull()
		expect(g.__calls.preread).toBe(1)
		expect(JSON.stringify(initRecord())).toBe(before)
		expect(g.__pouchPuts).toEqual([])
		expect(writeGateOpened()).toBe(false)
	})

	it('R11 a local invalid phrase + native pre-read past the cap: held (no onboarding, no write permit); the late valid answer is adopted once', async () => {
		seedInit({ mnemonicPhrase: PHRASE_BAD, profiles: [{ keyID: EOA_LOCAL, isPrimary: true }], beamio: {} })
		setNativeReadCapMsForTest(60)
		let answer: (v: unknown) => void = () => undefined
		g.__prereadDeferred = new Promise((resolve) => {
			answer = resolve
		})
		renderAt('/settings')
		await settle(400)
		expect(gateLogs().some((l) => l.includes('native_read_timeout'))).toBe(true)
		expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
		expect(screen.queryByText('SETTINGS-PAGE')).toBeNull()
		expect(writeGateOpened()).toBe(false)
		expect(g.__pouchPuts).toEqual([])
		// the late answer is the one this start still waits for: it is adopted (home) and written back once, then read back
		answer({ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE })
		await waitFor(() => expect(screen.getByText('SETTINGS-PAGE')).toBeTruthy(), { timeout: 6000 })
		expect(gateLogs().some((l) => l.includes('late_result_adopted'))).toBe(true)
		expect(gateLogs().some((l) => l.includes('writeback=verified'))).toBe(true)
		expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
	})

	it('R12 a local invalid phrase + native pre-read that never answers: a wait with the timeout reason; no onboarding, nothing written', async () => {
		seedInit({ mnemonicPhrase: PHRASE_BAD, profiles: [{ keyID: EOA_LOCAL, isPrimary: true }], beamio: {} })
		const before = JSON.stringify(initRecord())
		setNativeReadCapMsForTest(60)
		let release: (v: unknown) => void = () => undefined
		g.__prereadDeferred = new Promise((resolve) => {
			release = resolve
		})
		renderAt('/settings')
		await settle(400)
		expect(gateLogs().some((l) => l.includes('native_read_timeout'))).toBe(true)
		expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
		expect(screen.queryByText('SETTINGS-PAGE')).toBeNull()
		expect(JSON.stringify(initRecord())).toBe(before)
		expect(g.__pouchPuts).toEqual([])
		expect(writeGateOpened()).toBe(false)
		release({ kind: 'unknown', reason: 'read_timeout' })
	})

	it('R13 a local passcode envelope of this account (locked, no passcode here) + native absent: the local wallet is unreadable, so onboarding (守则第 7 条); the native pre-read is asked once (SPEC v5 §3); record kept, nothing written', async () => {
		const cipher = { v: 3, mode: 'passcode', alg: 'AES-256-GCM', kdf: 'argon2id', salt: 'c2FsdA==', iv: 'aXY=', ct: 'Y3Q=', eoa: EOA_LOCAL }
		seedInit({ mnemonicPhrase: cipher, profiles: [{ keyID: EOA_LOCAL, isPrimary: true }], beamio: {} })
		const before = JSON.stringify(initRecord())
		g.__prereadAnswers = [{ kind: 'absent' }]
		renderAt('/settings')
		// the sealed page record cannot be opened without the passcode: the local wallet is unreadable (守则第 7 条), so onboarding; the native pre-read is asked once
		await waitFor(() => expect(screen.queryByText('ONBOARDING-PAGE')).toBeTruthy(), { timeout: 3000 })
		await settle(200)
		expect(g.__calls.preread).toBe(1)
		expect(screen.queryByText('ONBOARDING-PAGE')).toBeTruthy()
		expect(screen.queryByText('SETTINGS-PAGE')).toBeNull()
		expect(JSON.stringify(initRecord())).toBe(before)
		expect(g.__pouchPuts).toEqual([])
		expect(writeGateOpened()).toBe(false)
	})

	it('R14 a local invalid phrase + native ciphertext answer: the passcode route; nothing written, the local record kept, no onboarding', async () => {
		seedInit({ mnemonicPhrase: PHRASE_BAD, profiles: [{ keyID: EOA_LOCAL, isPrimary: true }], beamio: {} })
		const before = JSON.stringify(initRecord())
		const cipher = { v: 3, mode: 'passcode', alg: 'AES-256-GCM', kdf: 'argon2id', salt: 'c2FsdA==', iv: 'aXY=', ct: 'Y3Q=', eoa: EOA_NATIVE }
		g.__prereadAnswers = [{ kind: 'cipher', cipher }]
		renderAt('/settings')
		await settle(400)
		expect(g.__calls.preread).toBeGreaterThanOrEqual(1)
		expect(gateLogs().some((l) => l.includes('preread=cipher'))).toBe(true)
		expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
		expect(screen.queryByText('SETTINGS-PAGE')).toBeNull()
		expect(JSON.stringify(initRecord())).toBe(before)
		expect(g.__pouchPuts).toEqual([])
		expect(writeGateOpened()).toBe(false)
	})

	// R15 (2026-11-30): the first read answers absent and the start goes to its confirming read (a second native read, the onboarding gate).
	// That confirming read is capped like the first one. Past the cap it is an unknown with its real reason (read_timeout), held by the existing
	// deadline rule: no onboarding, no write permit, the local record kept, nothing written. The reads are counted, not the bridge: the
	// delivery of a request is covered at the transport layer (nativeRecovery.prereadSent.test.ts).
	it('R15 a local invalid phrase + native absent on the first read, then the confirming read never answers past the cap: unknown kept with read_timeout; held, no onboarding, no write permit, record kept', async () => {
		seedInit({ mnemonicPhrase: PHRASE_BAD, profiles: [{ keyID: EOA_LOCAL, isPrimary: true }], beamio: {} })
		const before = JSON.stringify(initRecord())
		g.__prereadAnswers = [{ kind: 'absent' }]
		g.__prereadHoldFrom = 2
		setNativeReadCapMsForTest(60)
		let release: (v: unknown) => void = () => undefined
		g.__prereadDeferred = new Promise((resolve) => {
			release = resolve
		})
		renderAt('/settings')
		await settle(400)
		// the first read is the explicit absence; the start asked once more (the confirming read) and that read is the one past the cap
		expect(g.__calls.preread).toBe(2)
		expect(gateLogs().some((l) => l.includes('preread=absent'))).toBe(true)
		expect(gateLogs().some((l) => l.includes('onboarding confirmation read=unknown reason=read_timeout'))).toBe(true)
		expect(gateLogs().some((l) => l.includes('native_read_timeout'))).toBe(true)
		expect(gateLogs().some((l) => l.includes('retry, no onboarding'))).toBe(true)
		expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
		expect(screen.queryByText('SETTINGS-PAGE')).toBeNull()
		expect(writeGateOpened()).toBe(false)
		expect(JSON.stringify(initRecord())).toBe(before)
		expect(g.__pouchPuts).toEqual([])
		expect(g.__pendingMarks).toEqual([])
		release({ kind: 'unknown', reason: 'read_timeout' })
	})

	// R15b (contrast): the same first answer, but the confirming read is 'unsupported' (an old shell with no pre-read command). That is not a
	// timeout and not an absence: the confirmation goes to walletStatus (no_key here) and only then to the onboarding. Both reads are counted.
	it('R15b the same start with an unsupported confirming read (old shell): not a timeout; walletStatus decides, then onboarding; both reads counted', async () => {
		seedInit({ mnemonicPhrase: PHRASE_BAD, profiles: [{ keyID: EOA_LOCAL, isPrimary: true }], beamio: {} })
		const before = JSON.stringify(initRecord())
		g.__prereadAnswers = [{ kind: 'absent' }, { kind: 'unknown', reason: 'unsupported' }]
		renderAt('/settings')
		await waitFor(() => expect(screen.getByText('ONBOARDING-PAGE')).toBeTruthy(), { timeout: 6000 })
		expect(g.__calls.preread).toBe(2)
		expect(gateLogs().some((l) => l.includes('onboarding confirmation read=unknown reason=unsupported'))).toBe(true)
		expect(gateLogs().some((l) => l.includes('walletStatus=no_key'))).toBe(true)
		expect(gateLogs().some((l) => l.includes('native_read_timeout'))).toBe(false)
		expect(screen.queryByText('SETTINGS-PAGE')).toBeNull()
		expect(JSON.stringify(initRecord())).toBe(before)
		expect(g.__pouchPuts).toEqual([])
		expect(writeGateOpened()).toBe(false)
	})
})

// r3 (2026-11-30): a native read belongs to the start that issued it and to its own request. Only the latest issued read is current. An older
// read that times out or answers after a newer read was issued is stale: no verdict, no retry, no route, no write permit, no write, and it does
// not take the late slot. A current late answer is adopted once, by the one continuation of its own start. The newer start is raised by its
// native-ready event (the same entry the bridge uses), so the reads are issued by the real gate chain.
describe('real storage read identity: a late native answer belongs to its own current read (r3)', () => {
	const held = () => {
		let resolve: (v: unknown) => void = () => undefined
		const promise = new Promise<unknown>((r) => {
			resolve = r
		})
		return { promise, resolve }
	}
	const count = (text: string): number => gateLogs().filter((l) => l.includes(text)).length
	const waitForLog = (text: string) => waitFor(() => expect(count(text)).toBeGreaterThanOrEqual(1), { timeout: 4000 })
	const newerStart = () => window.dispatchEvent(new Event('beamio:native-wallet-ready'))
	const nothingAdopted = () => {
		expect(count('late_result_adopted')).toBe(0)
		expect(screen.queryByText('SETTINGS-PAGE')).toBeNull()
		expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
		expect(writeGateOpened()).toBe(false)
		expect(g.__pouchPuts).toEqual([])
	}

	it('X1 an older start\'s read is still out when a newer start issues its own read; the older read then runs out of its cap and its late answer is valid: stale (no slot, no retry, no home, no write)', async () => {
		seedInit({ mnemonicPhrase: PHRASE_BAD, profiles: [{ keyID: EOA_LOCAL, isPrimary: true }], beamio: {} })
		const before = JSON.stringify(initRecord())
		setNativeReadCapMsForTest(500)
		const older = held()
		// the newer start's own read answers at once (not_ready): its round is done while the older read is still out
		g.__prereadByCall = { 1: older.promise, 2: Promise.resolve({ kind: 'unknown', reason: 'not_ready' }) }
		renderAt('/settings')
		await waitFor(() => expect(g.__calls.preread).toBe(1))
		await settle(50)
		newerStart()
		await waitFor(() => expect(g.__calls.preread).toBe(2))
		// the older read runs out of its cap (500 ms from its start) while it is no longer the current read; then its late answer arrives
		await settle(700)
		older.resolve({ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE })
		await settle(150)
		nothingAdopted()
		expect(count('(read_timeout): retry, no verdict')).toBe(0)
		expect(count('cause=reqid_mismatch')).toBeGreaterThanOrEqual(1)
		expect(g.__calls.preread).toBe(2)
		expect(JSON.stringify(initRecord())).toBe(before)
	})

	it('X1b an older start\'s read answers valid inside its cap, after a newer start has issued its read: the older answer is not used (no home, no write)', async () => {
		seedInit({ mnemonicPhrase: PHRASE_BAD, profiles: [{ keyID: EOA_LOCAL, isPrimary: true }], beamio: {} })
		const before = JSON.stringify(initRecord())
		setNativeReadCapMsForTest(1000)
		const older = held()
		g.__prereadByCall = { 1: older.promise, 2: Promise.resolve({ kind: 'unknown', reason: 'not_ready' }) }
		renderAt('/settings')
		await waitFor(() => expect(g.__calls.preread).toBe(1))
		await settle(50)
		newerStart()
		await waitFor(() => expect(g.__calls.preread).toBe(2))
		older.resolve({ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE })
		await settle(150)
		nothingAdopted()
		expect(count('writeback=')).toBe(0)
		expect(count('cause=reqid_mismatch')).toBeGreaterThanOrEqual(1)
		expect(g.__calls.preread).toBe(2)
		expect(JSON.stringify(initRecord())).toBe(before)
	})

	it('X2 the confirming read of a start runs out of its cap, and its late answer is valid: it is adopted once by the continuation of that start (one write, one home, no extra read)', async () => {
		seedInit({ mnemonicPhrase: PHRASE_BAD, profiles: [{ keyID: EOA_LOCAL, isPrimary: true }], beamio: {} })
		setNativeReadCapMsForTest(60)
		g.__prereadAnswers = [{ kind: 'absent' }]
		const confirming = held()
		g.__prereadByCall = { 2: confirming.promise }
		renderAt('/settings')
		await waitForLog('native_read_timeout')
		expect(g.__calls.preread).toBe(2)
		expect(screen.queryByText('SETTINGS-PAGE')).toBeNull()
		confirming.resolve({ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE })
		await waitFor(() => expect(screen.getByText('SETTINGS-PAGE')).toBeTruthy(), { timeout: 6000 })
		expect(count('late_result_adopted')).toBe(1)
		expect(count('writeback=verified')).toBe(1)
		expect(g.__calls.preread).toBe(2)
		expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
	})

	it('X3 a current read runs out of its cap, then the gate is unmounted before its late answer: the late answer is dropped (no adoption, no write, record kept)', async () => {
		seedInit({ mnemonicPhrase: PHRASE_BAD, profiles: [{ keyID: EOA_LOCAL, isPrimary: true }], beamio: {} })
		const before = JSON.stringify(initRecord())
		setNativeReadCapMsForTest(60)
		const first = held()
		g.__prereadByCall = { 1: first.promise }
		const view = renderAt('/settings')
		await waitForLog('native_read_timeout')
		view.unmount()
		first.resolve({ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE })
		await settle(150)
		expect(count('late_result_adopted')).toBe(0)
		expect(count('cause=unmounted')).toBeGreaterThanOrEqual(1)
		expect(g.__pouchPuts).toEqual([])
		expect(writeGateOpened()).toBe(false)
		expect(JSON.stringify(initRecord())).toBe(before)
		expect(screen.queryByText('SETTINGS-PAGE')).toBeNull()
	})

	it('X4 a current read runs out of its cap, then a decision (vault locked) is made before its late answer: the late answer is discarded (no adoption, no write, record kept)', async () => {
		seedInit({ mnemonicPhrase: PHRASE_BAD, profiles: [{ keyID: EOA_LOCAL, isPrimary: true }], beamio: {} })
		const before = JSON.stringify(initRecord())
		setNativeReadCapMsForTest(60)
		const first = held()
		g.__prereadByCall = { 1: first.promise }
		renderAt('/settings')
		await waitForLog('native_read_timeout')
		window.dispatchEvent(new Event('beamio:vault-locked'))
		first.resolve({ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE })
		await settle(150)
		expect(count('cause=decided')).toBeGreaterThanOrEqual(1)
		nothingAdopted()
		expect(JSON.stringify(initRecord())).toBe(before)
	})

	// r4 (2026-11-30): once a newer start has begun, an older start issues no native read of its own. Here the older start's first read is answered
	// absent after the newer start began (the newer start's page read is held: it has not decided and has asked no native read). The older start
	// must not confirm that absence with a read: no second read, no onboarding, no write, no route; the page record is kept.
	it('X6 an older start\'s first read answers absent after a newer start has begun: the older start issues no confirming read (no onboarding, no write, record kept)', async () => {
		seedInit({ mnemonicPhrase: PHRASE_BAD, profiles: [{ keyID: EOA_LOCAL, isPrimary: true }], beamio: {} })
		setNativeReadCapMsForTest(3000)
		const first = held()
		g.__prereadByCall = { 1: first.promise }
		renderAt('/settings')
		await waitFor(() => expect(g.__calls.preread).toBe(1))
		await settle(50)
		const before = JSON.stringify(initRecord())
		let releasePage: () => void = () => undefined
		g.__pouchGetHold = new Promise<void>((r) => {
			releasePage = r
		})
		newerStart()
		await settle(100)
		first.resolve({ kind: 'absent' })
		await settle(200)
		expect(g.__calls.preread).toBe(1)
		expect(count('onboarding confirmation read')).toBe(0)
		nothingAdopted()
		expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
		expect(JSON.stringify(initRecord())).toBe(before)
		releasePage()
		await settle(50)
	})
})

// r5 (2026-11-30): ownership of a native answer, from the request to the persistence commit. Only the current owner of a read (its latest issued read, no
// decision since it was issued, the gate mounted) may claim its answer once, schedule a re-run, advance the start, and commit the page record. A superseded
// operation never writes (a check right before each write); a write already committed is kept and recorded as it is, and nothing that has not happened
// yet (the active pointer, the write permit, the route, the shell sync) follows from a superseded operation. An old continuation clears only its own slot.
describe('real storage ownership: one owner per read, to the persistence commit (r5)', () => {
	const held = () => {
		let resolve: (v: unknown) => void = () => undefined
		const promise = new Promise<unknown>((r) => {
			resolve = r
		})
		return { promise, resolve }
	}
	const count = (text: string): number => gateLogs().filter((l) => l.includes(text)).length
	const waitForLog = (text: string, n = 1) => waitFor(() => expect(count(text)).toBeGreaterThanOrEqual(n), { timeout: 4000 })
	const newerStart = () => window.dispatchEvent(new Event('beamio:native-wallet-ready'))
	const ownDocOf = (eoa: string) => `wallet-init-${eoa}`
	const noSideEffects = () => {
		expect(count('writeback=verified')).toBe(0)
		expect(writeGateOpened()).toBe(false)
		expect(g.__syncCalls).toEqual([])
		expect(screen.queryByText('SETTINGS-PAGE')).toBeNull()
		expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
	}
	const seedBad = () => seedInit({ mnemonicPhrase: PHRASE_BAD, profiles: [{ keyID: EOA_LOCAL, isPrimary: true }], beamio: {} })

	it('Y1 (a) a newer start begins after the confirming read was requested and before the bridge call: the old start never sends it (no onboarding, no write)', async () => {
		seedBad()
		const before = JSON.stringify(initRecord())
		setNativeReadCapMsForTest(3000)
		g.__prereadAnswers = [{ kind: 'absent' }]
		let releasePage: () => void = () => undefined
		// the line is published in the same synchronous run as the confirming read's request; the microtask queued here runs before the bridge call of that request
		g.__logHook = (m: string) => {
			if (!m.includes('native start route=onboard')) return
			g.__logHook = null
			g.__pouchGetHold = new Promise<void>((r) => {
				releasePage = r
			})
			queueMicrotask(() => newerStart())
		}
		renderAt('/settings')
		try {
			await waitForLog('native start route=onboard')
			await settle(300)
			// the newer start is waiting on its page read: it has asked nothing natively; the old start must not have sent its confirming read either
			expect(g.__calls.preread).toBe(1)
			expect(count('onboarding confirmation read')).toBe(0)
			noSideEffects()
			expect(JSON.stringify(initRecord())).toBe(before)
			expect(g.__pouchPuts).toEqual([])
		} finally {
			// a held page read is module-level shared state: it is always released, whatever the assertions say
			releasePage()
			await settle(50)
		}
	})

	it('Y2 (b) a read answers valid inside its cap after a decision was made since it was issued: not claimed (no adoption, no write, no permit)', async () => {
		seedBad()
		const before = JSON.stringify(initRecord())
		setNativeReadCapMsForTest(2000)
		const first = held()
		g.__prereadByCall = { 1: first.promise }
		renderAt('/settings')
		await waitFor(() => expect(g.__calls.preread).toBe(1))
		window.dispatchEvent(new Event('beamio:vault-locked'))
		await settle(50)
		first.resolve({ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE })
		await settle(250)
		noSideEffects()
		expect(g.__pouchPuts).toEqual([])
		expect(JSON.stringify(initRecord())).toBe(before)
	})

	it('Y3 (c) a claimed late answer waits for its start\'s own steps and a newer read takes over meanwhile: the old continuation stops (no write, no route)', async () => {
		seedBad()
		const before = JSON.stringify(initRecord())
		setNativeReadCapMsForTest(60)
		const first = held()
		g.__prereadByCall = { 1: first.promise, 2: Promise.resolve({ kind: 'unknown', reason: 'not_ready' }) }
		renderAt('/settings')
		await waitForLog('native_read_timeout')
		const base = g.__probeCalls as number
		const p1 = held()
		g.__probeHook = (n: number) => (n === base + 1 ? p1.promise : undefined)
		first.resolve({ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE })
		await waitFor(() => expect(g.__probeCalls).toBe(base + 1))
		newerStart()
		await waitFor(() => expect(g.__calls.preread).toBeGreaterThanOrEqual(2))
		p1.resolve(undefined)
		await settle(250)
		noSideEffects()
		expect(g.__pouchPuts).toEqual([])
		expect(JSON.stringify(initRecord())).toBe(before)
	})

	it('Y4 (e) an old continuation meets a newer start\'s late answer: it clears only its own slot, the newer answer is adopted once (one write, one home)', async () => {
		seedBad()
		setNativeReadCapMsForTest(60)
		const first = held()
		const second = held()
		g.__prereadByCall = { 1: first.promise, 2: second.promise }
		renderAt('/settings')
		await waitForLog('native_read_timeout')
		const base = g.__probeCalls as number
		const p1 = held()
		const p2 = held()
		g.__probeHook = (n: number) => (n === base + 1 ? p1.promise : n === base + 3 ? p2.promise : undefined)
		// the first start's late answer is claimed and its continuation waits (probe base+1)
		first.resolve({ kind: 'valid', eoa: EOA_OTHER, phrase: PHRASE_OTHER })
		await waitFor(() => expect(g.__probeCalls).toBe(base + 1))
		// a newer start issues its own read (the first read is stale from here), runs out of its cap, and its late answer is claimed (its continuation waits at probe base+3)
		newerStart()
		await waitFor(() => expect(g.__calls.preread).toBe(2))
		await waitForLog('native_read_timeout', 2)
		second.resolve({ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE })
		await waitFor(() => expect(g.__probeCalls).toBe(base + 3))
		// the old continuation resumes first and meets the newer answer; then the newer continuation resumes
		p1.resolve(undefined)
		await settle(100)
		p2.resolve(undefined)
		await waitFor(() => expect(screen.getByText('SETTINGS-PAGE')).toBeTruthy(), { timeout: 6000 })
		expect(count('writeback=verified')).toBe(1)
		expect(g.__pouchPuts.filter((id: string) => id === ownDocOf(EOA_NATIVE)).length).toBeGreaterThanOrEqual(1)
		expect(g.__pouchPuts).not.toContain(ownDocOf(EOA_OTHER))
		expect(g.__calls.preread).toBe(2)
	}, 20_000)

	for (const variant of ['unmounted', 'decided'] as const) {
		it(`Y5 (d, f) a claimed answer is invalidated (${variant}) before the persistence commit: zero writes, no permit, no route, no sync`, async () => {
			seedBad()
			const before = JSON.stringify(initRecord())
			setNativeReadCapMsForTest(2000)
			const first = held()
			g.__prereadByCall = { 1: first.promise }
			const view = renderAt('/settings')
			await waitFor(() => expect(g.__calls.preread).toBe(1))
			const gate = held()
			let reached = false
			g.__pouchGetHook = (id: string) => {
				if (id !== ownDocOf(EOA_NATIVE)) return undefined
				g.__pouchGetHook = null
				reached = true
				return gate.promise
			}
			first.resolve({ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE })
			await waitFor(() => expect(reached).toBe(true), { timeout: 4000 })
			if (variant === 'unmounted') await act(async () => view.unmount())
			else window.dispatchEvent(new Event('beamio:vault-locked'))
			gate.resolve(undefined)
			await settle(250)
			expect(g.__pouchPuts).toEqual([])
			noSideEffects()
			expect(JSON.stringify(initRecord())).toBe(before)
		})
	}

	for (const variant of ['unmounted', 'decided'] as const) {
		it(`Y6 (d, f) the record is committed, then the owner is invalidated (${variant}): the committed record is kept and recorded, nothing after it happens (no active pointer, no permit, no route, no sync)`, async () => {
			seedBad()
			setNativeReadCapMsForTest(2000)
			const first = held()
			g.__prereadByCall = { 1: first.promise }
			const view = renderAt('/settings')
			await waitFor(() => expect(g.__calls.preread).toBe(1))
			// runs inside the document write: the owner is invalidated while that write is being committed
			g.__putHook = (d: { _id: string }) => {
				if (d._id !== ownDocOf(EOA_NATIVE)) return
				if (variant === 'unmounted') view.unmount()
				else window.dispatchEvent(new Event('beamio:vault-locked'))
			}
			first.resolve({ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE })
			await settle(400)
			// the committed document stays (data is kept); what had not happened yet is stopped
			expect(g.__pouchPuts).toContain(ownDocOf(EOA_NATIVE))
			expect(docIds()).toContain(ownDocOf(EOA_NATIVE))
			expect(g.__pouchPuts).not.toContain('wallet-active')
			noSideEffects()
			expect(count('writeback=')).toBeGreaterThanOrEqual(1)
			expect(gateLogs().some((l) => l.includes('writeback=') && !l.includes('writeback=verified'))).toBe(true)
		})
	}

	it('Y7 (f) two adoptions run at once and the newer one finishes first: the older one, no longer the owner, commits nothing and opens nothing', async () => {
		seedBad()
		setNativeReadCapMsForTest(2000)
		const first = held()
		const second = held()
		g.__prereadByCall = { 1: first.promise, 2: second.promise }
		renderAt('/settings')
		await waitFor(() => expect(g.__calls.preread).toBe(1))
		const gate = held()
		let reached = false
		g.__pouchGetHook = (id: string) => {
			if (id !== ownDocOf(EOA_NATIVE)) return undefined
			g.__pouchGetHook = null
			reached = true
			return gate.promise
		}
		first.resolve({ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE })
		await waitFor(() => expect(reached).toBe(true), { timeout: 4000 })
		// the newer start issues its read and its adoption (another account) completes while the older adoption is still on its way to the commit
		newerStart()
		await waitFor(() => expect(g.__calls.preread).toBe(2))
		second.resolve({ kind: 'valid', eoa: EOA_OTHER, phrase: PHRASE_OTHER })
		await waitFor(() => expect(screen.getByText('SETTINGS-PAGE')).toBeTruthy(), { timeout: 6000 })
		gate.resolve(undefined)
		await settle(300)
		expect(g.__pouchPuts).toContain(ownDocOf(EOA_OTHER))
		expect(g.__pouchPuts).not.toContain(ownDocOf(EOA_NATIVE))
		expect(count('writeback=verified')).toBe(1)
		expect((g.__syncCalls as Array<{ eoa: string }>).map((c) => c.eoa)).toEqual([EOA_OTHER])
	})
})

// r6 (2026-11-30): the Sol exact-C3.1 findings. (1) a late-adoption continuation that no longer holds its ticket does nothing before its own check: after its page
// read, after its identity probe, and after a deferred pending-create restore. (2) the active pointer (`wallet-active`) is a write of its own: asked right before every
// actual put of it (the active read, the revision read and a 409 retry included) and before the broadcast. An unwritten stale pointer is zero writes; a document
// or pointer already committed stays as written and is reported as its own result; nothing of another operation is rolled back.
describe('real storage ownership: the continuation and the active pointer (r6)', () => {
	const held = () => {
		let resolve: (v: unknown) => void = () => undefined
		const promise = new Promise<unknown>((r) => {
			resolve = r
		})
		return { promise, resolve }
	}
	const count = (text: string): number => gateLogs().filter((l) => l.includes(text)).length
	const waitForLog = (text: string, n = 1) => waitFor(() => expect(count(text)).toBeGreaterThanOrEqual(n), { timeout: 4000 })
	const newerStart = () => window.dispatchEvent(new Event('beamio:native-wallet-ready'))
	const ownDocOf = (eoa: string) => `wallet-init-${eoa}`
	const storeOf = () => (jest.requireMock('pouchdb') as { __store: Map<string, { _id: string; _rev: string; title?: string }> }).__store
	const seedBad = () => seedInit({ mnemonicPhrase: PHRASE_BAD, profiles: [{ keyID: EOA_LOCAL, isPrimary: true }], beamio: {} })
	const noEntry = () => {
		expect(writeGateOpened()).toBe(false)
		expect(g.__syncCalls).toEqual([])
		expect(screen.queryByText('SETTINGS-PAGE')).toBeNull()
	}

	// ---- (1) the continuation after its own earlier steps ----
	for (const variant of ['decided', 'unmounted'] as const) {
		it(`Z1 (${variant}) a claimed continuation waits on its page read; the owner is lost; the page now reads valid: no write permit, no home, no sync (the early valid branch needs the ticket)`, async () => {
			seedBad()
			setNativeReadCapMsForTest(60)
			const first = held()
			g.__prereadByCall = { 1: first.promise }
			const view = renderAt('/settings')
			await waitForLog('native_read_timeout')
			const pageHold = held()
			g.__pouchGetHold = pageHold.promise
			// what the continuation's own page read will find: a valid record of another account
			seedInit({ mnemonicPhrase: PHRASE_LOCAL, profiles: [{ keyID: EOA_LOCAL, isPrimary: true }], beamio: {} })
			first.resolve({ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE })
			await settle(60)
			if (variant === 'unmounted') await act(async () => view.unmount())
			else window.dispatchEvent(new Event('beamio:vault-locked'))
			g.__pouchGetHold = null
			pageHold.resolve(undefined)
			await settle(300)
			expect(count('page mnemonic is valid')).toBe(0)
			noEntry()
		})
	}

	it('Z2 a claimed continuation waits on its page read; the owner is lost; the page read fails (a wait branch): no startup wait, no write-permit change, no re-run', async () => {
		seedBad()
		setNativeReadCapMsForTest(60)
		const first = held()
		g.__prereadByCall = { 1: first.promise }
		renderAt('/settings')
		await waitForLog('native_read_timeout')
		const pageHold = held()
		g.__pouchGetHold = pageHold.promise
		g.__pouchGetHook = async (id: string) => {
			if (id === 'init') throw new Error('synthetic page read failure')
		}
		const before = count('startup wait')
		first.resolve({ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE })
		await settle(60)
		window.dispatchEvent(new Event('beamio:vault-locked'))
		g.__pouchGetHold = null
		pageHold.resolve(undefined)
		// the failed page read is retried once or twice before it is an answer: wait for that answer (the page-read cap is 2 s)
		await settle(3000)
		// the continuation is stale: it neither waits nor schedules a re-run on the page read it made
		expect(count('startup wait')).toBe(before)
		expect(count('startup retry: attempt')).toBe(0)
		noEntry()
	}, 15_000)

	it('Z3 a claimed continuation waits on its identity probe; a newer read takes over; the probe answers undeclared: the stale continuation changes no identity state and waits for nothing', async () => {
		seedBad()
		setNativeReadCapMsForTest(60)
		const first = held()
		g.__prereadByCall = { 1: first.promise, 2: Promise.resolve({ kind: 'unknown', reason: 'not_ready' }) }
		renderAt('/settings')
		await waitForLog('native_read_timeout')
		const base = g.__probeCalls as number
		const p1 = held()
		g.__probeHook = (n: number) => (n === base + 1 ? p1.promise.then(() => ({ answered: false, capabilities: [] })) : undefined)
		first.resolve({ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE })
		await waitFor(() => expect(g.__probeCalls).toBe(base + 1))
		newerStart()
		await waitFor(() => expect(g.__calls.preread).toBeGreaterThanOrEqual(2))
		p1.resolve(undefined)
		await settle(300)
		// the line is the identity branch of the stale continuation (the newer start's own answer is a not_ready wait, a different line)
		expect(count('native mnemonic pre-read capability')).toBe(0)
		noEntry()
		expect(g.__pouchPuts).toEqual([])
	})

	// ---- (1) the deferred pending-create restore ----
	for (const variant of ['control', 'decided', 'unmounted'] as const) {
		it(`Z4 (${variant}) an adoption of the owner reaches the pending-create check; the check answers late: ${variant === 'control' ? 'the owner still holds the ticket, so the home opens' : 'the stale adoption opens no home, no route, no write state'}`, async () => {
			seedBad()
			writePendingCreateTag(EOA_NATIVE, 'qatag')
			setNativeReadCapMsForTest(2000)
			const first = held()
			g.__prereadByCall = { 1: first.promise }
			const check = held()
			let checkAsked = false
			g.__resumeCheck = () => {
				checkAsked = true
				return check.promise.then(() => ({ kind: 'none' }))
			}
			const view = renderAt('/settings')
			await waitFor(() => expect(g.__calls.preread).toBe(1))
			first.resolve({ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE })
			await waitFor(() => expect(checkAsked).toBe(true), { timeout: 4000 })
			if (variant === 'decided') window.dispatchEvent(new Event('beamio:vault-locked'))
			if (variant === 'unmounted') await act(async () => view.unmount())
			// (a newer read cannot take this adoption over here: the account document is already committed, so a newer start reads the page as valid and asks nothing natively)
			check.resolve(undefined)
			await settle(300)
			if (variant === 'control') {
				await waitFor(() => expect(screen.getByText('SETTINGS-PAGE')).toBeTruthy(), { timeout: 4000 })
			} else {
				expect(count('local home')).toBe(0)
				expect(screen.queryByText('SETTINGS-PAGE')).toBeNull()
			}
		})
	}

	// ---- (2) the active pointer, through the real IndexedDB path ----
	// the owner is lost at the point `arm` names, after the account document is committed (`lose` is a decision)
	const runCommitted = async (arm: (lose: () => void) => void): Promise<void> => {
		seedBad()
		setNativeReadCapMsForTest(2000)
		const first = held()
		g.__prereadByCall = { 1: first.promise }
		renderAt('/settings')
		await waitFor(() => expect(g.__calls.preread).toBe(1))
		arm(() => window.dispatchEvent(new Event('beamio:vault-locked')))
		first.resolve({ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE })
		await settle(600)
	}
	const pointerNotWritten = () => {
		expect(g.__pouchPuts).toContain(ownDocOf(EOA_NATIVE))
		expect(g.__pouchPuts).not.toContain('wallet-active')
		expect(docIds()).toContain(ownDocOf(EOA_NATIVE))
		expect(gateLogs().some((l) => l.includes('writeback=committed_superseded'))).toBe(true)
		expect(count('writeback=verified')).toBe(0)
		noEntry()
	}



	it('A1 the owner is lost while the active record is read (after the document commit): the old pointer is not written; the committed document is kept and reported', async () => {
		await runCommitted((lose) => {
			let armed = false
			g.__putHook = (d: { _id: string }) => {
				if (d._id === ownDocOf(EOA_NATIVE)) armed = true
			}
			g.__pouchGetHook = (id: string) => {
				if (armed && id === 'wallet-active') {
					armed = false
					lose()
				}
			}
		})
		pointerNotWritten()
	})

	it('A2 the owner is lost while the active revision is read for the pointer put: the old pointer is not written', async () => {
		await runCommitted((lose) => {
			let armed = false
			let reads = 0
			g.__putHook = (d: { _id: string }) => {
				if (d._id === ownDocOf(EOA_NATIVE)) armed = true
			}
			g.__pouchGetHook = (id: string) => {
				if (!armed || id !== 'wallet-active') return
				reads += 1
				// the first read is the active record (the owner still holds); the second is the revision read of the pointer put itself
				if (reads === 2) lose()
			}
		})
		pointerNotWritten()
	})

	it('A3 a 409 on the pointer put (another writer moved it) and the owner is lost before the retry: the retry writes nothing; the other writer\'s pointer is kept, not overwritten', async () => {
		const other = JSON.stringify({ v: 1, doc: ownDocOf(EOA_OTHER), note: 'another operation' })
		await runCommitted((lose) => {
			// the put hook is one-shot (the mock clears it on the first put of any document): it re-arms itself until the pointer's put
			const hook = (d: { _id: string }) => {
				if (d._id !== 'wallet-active') {
					g.__putHook = hook
					return
				}
				// another operation moves the pointer between this operation's revision read and its put (a 409), and the owner is lost meanwhile
				storeOf().set('wallet-active', { _id: 'wallet-active', _rev: '9-other', title: other })
				lose()
			}
			g.__putHook = hook
		})
		expect(g.__pouchPuts).toContain(ownDocOf(EOA_NATIVE))
		expect(g.__pouchPuts).not.toContain('wallet-active')
		expect(storeOf().get('wallet-active')?.title).toBe(other)
		expect(gateLogs().some((l) => l.includes('writeback=committed_superseded'))).toBe(true)
		noEntry()
	})

	it('A4 the pointer is committed, then the owner is lost before the broadcast: the pointer stays and is reported as its own result; nothing is announced; no permit, route or sync', async () => {
		const announce = jest.spyOn(walletSwitchSignal, 'announceActiveWalletChanged').mockImplementation(() => undefined)
		await runCommitted((lose) => {
			const hook = (d: { _id: string }) => {
				if (d._id !== 'wallet-active') {
					g.__putHook = hook
					return
				}
				lose()
			}
			g.__putHook = hook
		})
		expect(g.__pouchPuts).toContain(ownDocOf(EOA_NATIVE))
		expect(g.__pouchPuts).toContain('wallet-active')
		expect(announce).not.toHaveBeenCalled()
		expect(gateLogs().some((l) => l.includes('writeback=pointer_committed_superseded'))).toBe(true)
		expect(count('writeback=verified')).toBe(0)
		noEntry()
	})

	it('A5 control: the owner holds to the end: the pointer is written and announced once, the home opens', async () => {
		const announce = jest.spyOn(walletSwitchSignal, 'announceActiveWalletChanged').mockImplementation(() => undefined)
		seedBad()
		setNativeReadCapMsForTest(2000)
		const first = held()
		g.__prereadByCall = { 1: first.promise }
		renderAt('/settings')
		await waitFor(() => expect(g.__calls.preread).toBe(1))
		first.resolve({ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE })
		await waitFor(() => expect(screen.getByText('SETTINGS-PAGE')).toBeTruthy(), { timeout: 6000 })
		expect(g.__pouchPuts).toContain('wallet-active')
		expect(announce).toHaveBeenCalledTimes(1)
		expect(count('writeback=verified')).toBe(1)
	})

	// ---- (2) the non-active document: what a later owner finds ----
	it('A6 a committed document whose pointer never moved (committed_superseded) is not a trap: a later owner of the same account writes it again, moves the pointer, and reads it back', async () => {
		seedBad()
		const rec = { mnemonicPhrase: PHRASE_OTHER, profiles: [{ keyID: EOA_OTHER, isPrimary: true }], beamio: {} }
		let asks = 0
		const first = await persistPageIdbMnemonic(rec as never, PHRASE_OTHER, EOA_OTHER, { canCommit: () => ++asks <= 1 })
		expect(first).toBe('committed_superseded')
		expect(docIds()).toContain(ownDocOf(EOA_OTHER))
		expect(g.__pouchPuts).not.toContain('wallet-active')
		const second = await persistPageIdbMnemonic(rec as never, PHRASE_OTHER, EOA_OTHER)
		expect(second).toBe('verified')
		expect(g.__pouchPuts).toContain('wallet-active')
	})

	// ---- (2) the splash: the deadline that was skipped during an adoption (real time: the deadline is 12 s) ----
	for (const variant of ['decided', 'newer'] as const) {
		it(`S1 (${variant}) the splash deadline passes while an adoption is in flight (skipped by design); that adoption then loses the owner: ${variant === 'decided' ? 'the lock screen has no splash over it' : 'the newer owner enters the app with no splash left'}`, async () => {
			seedBad()
			setNativeReadCapMsForTest(20_000)
			const first = held()
			const second = held()
			g.__prereadByCall = { 1: first.promise, 2: second.promise }
			renderAt('/settings')
			await waitFor(() => expect(g.__calls.preread).toBe(1))
			const gate = held()
			let reached = false
			g.__pouchGetHook = (id: string) => {
				if (id !== ownDocOf(EOA_NATIVE)) return undefined
				g.__pouchGetHook = null
				reached = true
				return gate.promise
			}
			first.resolve({ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE })
			await waitFor(() => expect(reached).toBe(true), { timeout: 4000 })
			await settle(12_400)
			expect(count('during an adoption: the write-back is not interrupted')).toBe(1)
			if (variant === 'decided') {
				window.dispatchEvent(new Event('beamio:vault-locked'))
			} else {
				newerStart()
				await waitFor(() => expect(g.__calls.preread).toBe(2))
				second.resolve({ kind: 'valid', eoa: EOA_OTHER, phrase: PHRASE_OTHER })
				await waitFor(() => expect(screen.getByText('SETTINGS-PAGE')).toBeTruthy(), { timeout: 6000 })
			}
			gate.resolve(undefined)
			await settle(500)
			process.stdout.write(`[S1 ${variant}] splashVisible=${screen.queryByText('SPLASH-VISIBLE') !== null}\n`)
			expect(screen.queryByText('SPLASH-VISIBLE')).toBeNull()
		}, 40_000)
	}

	// ---- (2) the held signer: guard-rail and characterization (no change made on this evidence) ----
	it('H1 guard-rail: a superseded adoption of the SAME account as the newer one releases nothing (the newer hold stays)', async () => {
		seedBad()
		setNativeReadCapMsForTest(2000)
		const first = held()
		const second = held()
		g.__prereadByCall = { 1: first.promise, 2: second.promise }
		renderAt('/settings')
		await waitFor(() => expect(g.__calls.preread).toBe(1))
		const gate = held()
		let reached = false
		g.__pouchGetHook = (id: string) => {
			if (id !== ownDocOf(EOA_NATIVE)) return undefined
			g.__pouchGetHook = null
			reached = true
			return gate.promise
		}
		first.resolve({ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE })
		await waitFor(() => expect(reached).toBe(true), { timeout: 4000 })
		newerStart()
		await waitFor(() => expect(g.__calls.preread).toBe(2))
		second.resolve({ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE })
		await waitFor(() => expect(screen.getByText('SETTINGS-PAGE')).toBeTruthy(), { timeout: 6000 })
		gate.resolve(undefined)
		await settle(300)
		expect(g.__holds).toEqual([EOA_NATIVE, EOA_NATIVE])
		expect(g.__releases).toBe(0)
	})

	for (const variant of ['decided', 'unmounted'] as const) {
		it(`H2 (${variant}) characterization: an adoption took its hold and then lost the owner with no newer owner: nothing is written; the hold/release counts are recorded as observed`, async () => {
			seedBad()
			setNativeReadCapMsForTest(2000)
			const first = held()
			g.__prereadByCall = { 1: first.promise }
			const view = renderAt('/settings')
			await waitFor(() => expect(g.__calls.preread).toBe(1))
			const gate = held()
			let reached = false
			g.__pouchGetHook = (id: string) => {
				if (id !== ownDocOf(EOA_NATIVE)) return undefined
				g.__pouchGetHook = null
				reached = true
				return gate.promise
			}
			first.resolve({ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE })
			await waitFor(() => expect(reached).toBe(true), { timeout: 4000 })
			const releasesBefore = g.__releases as number
			if (variant === 'decided') window.dispatchEvent(new Event('beamio:vault-locked'))
			else await act(async () => view.unmount())
			const releasedByTheLoss = (g.__releases as number) - releasesBefore
			gate.resolve(undefined)
			await settle(300)
			expect(g.__pouchPuts).toEqual([])
			expect(g.__holds).toEqual([EOA_NATIVE])
			// observed, not endorsed. Releases by the loss itself (the lock path) are counted apart from anything the stale adoption does afterwards.
			process.stdout.write(`[H2 ${variant}] holds=${(g.__holds as string[]).length} releasedByTheLoss=${releasedByTheLoss} releasesAfterStaleAdoption=${(g.__releases as number) - releasesBefore - releasedByTheLoss}\n`)
			expect((g.__releases as number) - releasesBefore - releasedByTheLoss).toBe(0)
		})
	}
})

// r7 (2026-11-30): the Sol exact-C6 findings. A pending-create restore decides, up to eight seconds later, whether the home opens, the create page opens, or the
// entry waits. Everything an adoption does for that entry (the write permit, the home route record, the shell sync) waits for that verdict and for the
// ownership of the read it came from; the check itself clears the pending record only for its owner and only the record it read; a late re-check and a queued
// route are bound to the entry that was accepted (its account and its generation).
describe('real storage ownership: the pending-create verdict, the check, and the late re-check (r7)', () => {
	const held = () => {
		let resolve: (v: unknown) => void = () => undefined
		const promise = new Promise<unknown>((r) => {
			resolve = r
		})
		return { promise, resolve }
	}
	const count = (text: string): number => gateLogs().filter((l) => l.includes(text)).length
	const waitForLog = (text: string, n = 1) => waitFor(() => expect(count(text)).toBeGreaterThanOrEqual(n), { timeout: 4000 })
	const newerStart = () => window.dispatchEvent(new Event('beamio:native-wallet-ready'))
	const seedBad = () => seedInit({ mnemonicPhrase: PHRASE_BAD, profiles: [{ keyID: EOA_LOCAL, isPrimary: true }], beamio: {} })
	const checkHeld = () => {
		const check = held()
		let asked = false
		g.__resumeCheck = () => {
			asked = true
			return check.promise.then(() => ({ kind: 'none' }))
		}
		return { check, asked: () => asked }
	}
	const nothingEntered = () => {
		expect(writeGateOpened()).toBe(false)
		expect(g.__syncCalls).toEqual([])
		expect(count('final_route=home')).toBe(0)
		expect(count('local home')).toBe(0)
		expect(screen.queryByText('SETTINGS-PAGE')).toBeNull()
	}

	// ---- the adoption of a native answer waits for the verdict ----
	it('P1 control: the adoption of the owner opens no write permit, records no home route and sends no sync before the pending-create verdict; after it, all three', async () => {
		seedBad()
		writePendingCreateTag(EOA_NATIVE, 'qatag')
		setNativeReadCapMsForTest(2000)
		const first = held()
		g.__prereadByCall = { 1: first.promise }
		const { check, asked } = checkHeld()
		renderAt('/settings')
		await waitFor(() => expect(g.__calls.preread).toBe(1))
		first.resolve({ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE })
		await waitFor(() => expect(asked()).toBe(true), { timeout: 4000 })
		await settle(100)
		nothingEntered()
		check.resolve(undefined)
		await waitFor(() => expect(screen.getByText('SETTINGS-PAGE')).toBeTruthy(), { timeout: 4000 })
		expect(writeGateOpened()).toBe(true)
		expect(count('final_route=home')).toBe(1)
		expect((g.__syncCalls as Array<{ eoa: string }>).map((c) => c.eoa)).toEqual([EOA_NATIVE])
	})

	for (const variant of ['decided', 'unmounted'] as const) {
		it(`P2 (${variant}) the owner is lost while the verdict is out: nothing is entered, no permit, no route record, no sync, when it answers`, async () => {
			seedBad()
			writePendingCreateTag(EOA_NATIVE, 'qatag')
			setNativeReadCapMsForTest(2000)
			const first = held()
			g.__prereadByCall = { 1: first.promise }
			const { check, asked } = checkHeld()
			const view = renderAt('/settings')
			await waitFor(() => expect(g.__calls.preread).toBe(1))
			first.resolve({ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE })
			await waitFor(() => expect(asked()).toBe(true), { timeout: 4000 })
			if (variant === 'decided') window.dispatchEvent(new Event('beamio:vault-locked'))
			else await act(async () => view.unmount())
			check.resolve(undefined)
			await settle(300)
			nothingEntered()
		})
	}

	// ---- the page-valid early branch of a continuation ----
	for (const variant of ['control', 'decided', 'unmounted'] as const) {
		it(`P3 (${variant}) a claimed continuation reads the page as valid and its pending-create verdict is out: ${variant === 'control' ? 'permit, route record and sync follow the verdict' : 'the owner is lost, so the verdict opens nothing'}`, async () => {
			seedBad()
			writePendingCreateTag(EOA_LOCAL, 'qatag')
			setNativeReadCapMsForTest(60)
			const first = held()
			g.__prereadByCall = { 1: first.promise }
			const { check, asked } = checkHeld()
			const view = renderAt('/settings')
			await waitForLog('native_read_timeout')
			// what the continuation's own page read finds: a valid record of the account that has the pending create
			seedInit({ mnemonicPhrase: PHRASE_LOCAL, profiles: [{ keyID: EOA_LOCAL, isPrimary: true }], beamio: {} })
			first.resolve({ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE })
			await waitFor(() => expect(asked()).toBe(true), { timeout: 4000 })
			await settle(100)
			// before the verdict nothing of the entry has happened (for the owner too)
			expect(writeGateOpened()).toBe(false)
			expect(count('final_route=home')).toBe(0)
			expect(count('coldStartPageValid')).toBe(0)
			if (variant === 'decided') window.dispatchEvent(new Event('beamio:vault-locked'))
			if (variant === 'unmounted') await act(async () => view.unmount())
			check.resolve(undefined)
			if (variant === 'control') {
				await waitFor(() => expect(screen.getByText('SETTINGS-PAGE')).toBeTruthy(), { timeout: 4000 })
				expect(writeGateOpened()).toBe(true)
				expect(count('final_route=home')).toBe(1)
			} else {
				await settle(300)
				expect(writeGateOpened()).toBe(false)
				expect(count('final_route=home')).toBe(0)
				expect(count('coldStartPageValid')).toBe(0)
				expect(screen.queryByText('SETTINGS-PAGE')).toBeNull()
			}
		})
	}

	// ---- the real service: a late registered answer ----
	const registeredLate = () => {
		const reply = held()
		const spy = jest.spyOn(beamioModule, 'registrationStateVia').mockImplementation((() => reply.promise.then(() => 'registered')) as never)
		return { reply, spy }
	}
	for (const variant of ['decided', 'unmounted'] as const) {
		it(`P4 (${variant}) the real check: the owner is lost, then the registry answers registered: the pending record is kept, nothing is routed, noticed or entered`, async () => {
			seedBad()
			writePendingCreateTag(EOA_NATIVE, 'qatag')
			const { reply, spy } = registeredLate()
			setNativeReadCapMsForTest(2000)
			const first = held()
			g.__prereadByCall = { 1: first.promise }
			const view = renderAt('/settings')
			await waitFor(() => expect(g.__calls.preread).toBe(1))
			first.resolve({ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE })
			await waitFor(() => expect(spy).toHaveBeenCalled(), { timeout: 4000 })
			if (variant === 'decided') window.dispatchEvent(new Event('beamio:vault-locked'))
			else await act(async () => view.unmount())
			reply.resolve(undefined)
			await settle(300)
			expect(readPendingCreateRecord(EOA_NATIVE)?.tag).toBe('qatag')
			nothingEntered()
		})
	}

	it('P4 (replaced) the real check: another operation replaced the pending record while the registry was read; the owner\'s registered answer keeps the new record', async () => {
		seedBad()
		writePendingCreateTag(EOA_NATIVE, 'qatag')
		const { reply, spy } = registeredLate()
		setNativeReadCapMsForTest(2000)
		const first = held()
		g.__prereadByCall = { 1: first.promise }
		renderAt('/settings')
		await waitFor(() => expect(g.__calls.preread).toBe(1))
		first.resolve({ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE })
		await waitFor(() => expect(spy).toHaveBeenCalled(), { timeout: 4000 })
		writePendingCreateTag(EOA_NATIVE, 'newtag')
		reply.resolve(undefined)
		await waitFor(() => expect(screen.getByText('SETTINGS-PAGE')).toBeTruthy(), { timeout: 4000 })
		expect(readPendingCreateRecord(EOA_NATIVE)?.tag).toBe('newtag')
	})

	it('P4 (control) the real check: the owner holds, the record is unchanged: registered clears it and the home opens', async () => {
		seedBad()
		writePendingCreateTag(EOA_NATIVE, 'qatag')
		const { reply, spy } = registeredLate()
		setNativeReadCapMsForTest(2000)
		const first = held()
		g.__prereadByCall = { 1: first.promise }
		renderAt('/settings')
		await waitFor(() => expect(g.__calls.preread).toBe(1))
		first.resolve({ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE })
		await waitFor(() => expect(spy).toHaveBeenCalled(), { timeout: 4000 })
		reply.resolve(undefined)
		await waitFor(() => expect(screen.getByText('SETTINGS-PAGE')).toBeTruthy(), { timeout: 4000 })
		expect(readPendingCreateRecord(EOA_NATIVE)).toBeNull()
	})

	// ---- the late re-check after an uncertain entry ----
	const RECHECK_MS = 300
	const switchAccount = async () => {
		// another account becomes the page's one record and a newer start enters it (a new entry generation for another account)
		docs().clear()
		seedInit({ mnemonicPhrase: PHRASE_OTHER, profiles: [{ keyID: EOA_OTHER, isPrimary: true }], beamio: {} })
		newerStart()
		await waitForLog('final_route=home', 2)
	}
	const uncertainEntry = async (path: string, second: () => Promise<unknown>) => {
		seedBad()
		writePendingCreateTag(EOA_NATIVE, 'qatag')
		const seq: Array<() => Promise<unknown>> = [
			() => Promise.resolve({ kind: 'uncertain', why: 'test', recheckInMs: RECHECK_MS }),
			second,
		]
		g.__resumeCheck = () => (seq.length > 1 ? seq.shift()!() : seq[0]())
		setNativeReadCapMsForTest(2000)
		const first = held()
		g.__prereadByCall = { 1: first.promise }
		renderAt(path)
		await waitFor(() => expect(g.__calls.preread).toBe(1))
		first.resolve({ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE })
		await waitForLog('final_route=home')
	}
	const RESUME_VERDICT = () => Promise.resolve({ kind: 'resume', tag: 'qatag' })

	// ---- r8: entries with no ticket (an ordinary start), and what a resume to the create page does not do ----
	const seedLocalValid = () => seedInit({ mnemonicPhrase: PHRASE_LOCAL, profiles: [{ keyID: EOA_LOCAL, isPrimary: true }], beamio: {} })
	for (const variant of ['control', 'decided', 'unmounted'] as const) {
		it(`Q1 (${variant}) an ordinary start (a valid page record, no read ticket) reaches the real pending-create check; ${variant === 'control' ? 'registered clears it and the home opens' : 'the gate is locked or unmounted first, so the late registered answer clears nothing and enters nothing'}`, async () => {
			seedLocalValid()
			writePendingCreateTag(EOA_LOCAL, 'qatag')
			const { reply, spy } = registeredLate()
			const view = renderAt('/settings')
			await waitFor(() => expect(spy).toHaveBeenCalled(), { timeout: 4000 })
			if (variant === 'decided') window.dispatchEvent(new Event('beamio:vault-locked'))
			if (variant === 'unmounted') await act(async () => view.unmount())
			reply.resolve(undefined)
			if (variant === 'control') {
				await waitFor(() => expect(screen.getByText('SETTINGS-PAGE')).toBeTruthy(), { timeout: 4000 })
				expect(readPendingCreateRecord(EOA_LOCAL)).toBeNull()
				return
			}
			await settle(300)
			expect(readPendingCreateRecord(EOA_LOCAL)?.tag).toBe('qatag')
			expect(count('coldStartPageValid')).toBe(0)
			expect(g.__chatCalls).toBe(0)
			nothingEntered()
		})
	}

	for (const entry of ['adoption', 'page-valid'] as const) {
		it(`Q2 (${entry}) the pending-create verdict is resume: the create page opens and none of the home's effects happen (no home route record, no sync, no chat capability)`, async () => {
			if (entry === 'adoption') {
				seedBad()
				writePendingCreateTag(EOA_NATIVE, 'qatag')
			} else {
				seedLocalValid()
				writePendingCreateTag(EOA_LOCAL, 'qatag')
			}
			const check = held()
			let asked = false
			g.__resumeCheck = () => {
				asked = true
				return check.promise.then(() => ({ kind: 'resume', tag: 'qatag' }))
			}
			setNativeReadCapMsForTest(2000)
			const first = held()
			g.__prereadByCall = { 1: first.promise }
			renderAt('/free')
			if (entry === 'adoption') {
				await waitFor(() => expect(g.__calls.preread).toBe(1))
				first.resolve({ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE })
			}
			await waitFor(() => expect(asked).toBe(true), { timeout: 4000 })
			check.resolve(undefined)
			await waitFor(() => expect(screen.getByText('ONBOARDING-PAGE')).toBeTruthy(), { timeout: 4000 })
			await settle(200)
			expect(count('final_route=home')).toBe(0)
			expect(count('coldStartPageValid')).toBe(0)
			expect(g.__syncCalls).toEqual([])
			expect(g.__chatCalls).toBe(0)
		})
	}

	it('Q2 (chat) the adoption of the owner starts the chat capability only after the pending-create verdict, once', async () => {
		seedBad()
		writePendingCreateTag(EOA_NATIVE, 'qatag')
		setNativeReadCapMsForTest(2000)
		const first = held()
		g.__prereadByCall = { 1: first.promise }
		const { check, asked } = checkHeld()
		renderAt('/settings')
		await waitFor(() => expect(g.__calls.preread).toBe(1))
		first.resolve({ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE })
		await waitFor(() => expect(asked()).toBe(true), { timeout: 4000 })
		await settle(150)
		expect(g.__chatCalls).toBe(0)
		check.resolve(undefined)
		await waitFor(() => expect(screen.getByText('SETTINGS-PAGE')).toBeTruthy(), { timeout: 4000 })
		expect(g.__chatCalls).toBe(1)
	})

	// ---- r8: the foreground return keeps the bind it was made with ----
	it('P6 an uncertain re-check is waiting; the same account is entered again (no pending record, so no new check); the foreground return does not take the new generation for the old re-check', async () => {
		await uncertainEntry('/free', () => Promise.resolve({ kind: 'uncertain', why: 'test', recheckInMs: 600_000 }))
		await waitFor(() => expect(g.__resumeCalls).toBe(2), { timeout: 4000 })
		await settle(50)
		clearPendingCreateTag(EOA_NATIVE)
		newerStart()
		await waitForLog('final_route=home', 2)
		document.dispatchEvent(new Event('visibilitychange'))
		await settle(1600)
		expect(g.__resumeCalls).toBe(2)
	}, 20_000)

	// ---- r8: the record the verdict was read for is the record it routes for ----
	const unregisteredLate = () => {
		const reply = held()
		const spy = jest.spyOn(beamioModule, 'registrationStateVia').mockImplementation((() => reply.promise.then(() => 'unregistered')) as never)
		return { reply, spy }
	}
	it('Q4 (real service, replaced while read) both hosts say unregistered while another operation replaced the record: the old resume is not routed, not marked fired; the home opens and the new record stays', async () => {
		seedBad()
		writePendingCreateTag(EOA_NATIVE, 'qatag')
		const { reply, spy } = unregisteredLate()
		setNativeReadCapMsForTest(2000)
		const first = held()
		g.__prereadByCall = { 1: first.promise }
		renderAt('/free')
		await waitFor(() => expect(g.__calls.preread).toBe(1))
		first.resolve({ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE })
		await waitFor(() => expect(spy).toHaveBeenCalled(), { timeout: 4000 })
		writePendingCreateTag(EOA_NATIVE, 'newtag')
		reply.resolve(undefined)
		await waitForLog('final_route=home')
		await settle(200)
		expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
		expect(hasResumeFired(EOA_NATIVE)).toBe(false)
		expect(readPendingCreateRecord(EOA_NATIVE)?.tag).toBe('newtag')
	})

	it('Q4 (Gate, verdict for an older tag) a resume verdict arrives for a tag that is no longer the pending record: nothing is routed, not marked fired; the home opens', async () => {
		seedBad()
		writePendingCreateTag(EOA_NATIVE, 'qatag')
		const check = held()
		let asked = false
		g.__resumeCheck = () => {
			asked = true
			return check.promise.then(() => ({ kind: 'resume', tag: 'qatag' }))
		}
		setNativeReadCapMsForTest(2000)
		const first = held()
		g.__prereadByCall = { 1: first.promise }
		renderAt('/free')
		await waitFor(() => expect(g.__calls.preread).toBe(1))
		first.resolve({ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE })
		await waitFor(() => expect(asked).toBe(true), { timeout: 4000 })
		writePendingCreateTag(EOA_NATIVE, 'newtag')
		check.resolve(undefined)
		await waitForLog('final_route=home')
		await settle(200)
		expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
		expect(hasResumeFired(EOA_NATIVE)).toBe(false)
	})

	it('Q4 (queued) a resume route waits in the idle-only queue; another operation replaces the pending record; the idle signal does not start the old route and does not mark it fired', async () => {
		g.__voiceBusy = true
		await uncertainEntry('/free', RESUME_VERDICT)
		await waitFor(() => expect(g.__resumeCalls).toBe(2), { timeout: 4000 })
		await settle(100)
		writePendingCreateTag(EOA_NATIVE, 'newtag')
		g.__voiceBusy = false
		window.dispatchEvent(new PopStateEvent('popstate'))
		await settle(300)
		expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
		expect(hasResumeFired(EOA_NATIVE)).toBe(false)
	})

	// ---- r9: the B2 history is the record's, through the real service and the foreground return ----
	const METB1_MS = 31 * 60_000
	const withMono = (start: number) => {
		const clock = { now: start }
		jest.spyOn(performance, 'now').mockImplementation(() => clock.now)
		return clock
	}
	const unregisteredNow = () => jest.spyOn(beamioModule, 'registrationStateVia').mockImplementation((() => Promise.resolve('unregistered')) as never)
	const foregroundReturn = async () => {
		document.dispatchEvent(new Event('visibilitychange'))
		await settle(1500)
	}
	const sentRecord = (tag: string) => {
		writePendingCreateTag(EOA_NATIVE, tag)
		markPendingForwardSent(EOA_NATIVE, Date.now() - METB1_MS)
	}
	// the first entry runs the real check once: the first "unregistered" round of a record with step 3 marked (B1 met) waits for a second round
	const entryWithOneRound = async () => {
		seedBad()
		sentRecord('qatag')
		unregisteredNow()
		setNativeReadCapMsForTest(2000)
		const first = held()
		g.__prereadByCall = { 1: first.promise }
		renderAt('/free')
		await waitFor(() => expect(g.__calls.preread).toBe(1))
		first.resolve({ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE })
		await waitForLog('final_route=home')
	}

	it('B2 control: the same record, one round at the entry and a second after the gap (a foreground return): the create page opens', async () => {
		const clock = withMono(10_000)
		await entryWithOneRound()
		expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
		clock.now += 130_000
		await foregroundReturn()
		await waitFor(() => expect(screen.getByText('ONBOARDING-PAGE')).toBeTruthy(), { timeout: 4000 })
	}, 20_000)

	it('B2 (replaced) one round of evidence, then another tag replaces the record; the foreground return re-checks the new record: its first round waits, nothing opens; its second round opens the page', async () => {
		const clock = withMono(10_000)
		await entryWithOneRound()
		sentRecord('newtag')
		clock.now += 130_000
		await foregroundReturn()
		expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
		expect(hasResumeFired(EOA_NATIVE)).toBe(false)
		clock.now += 130_000
		await foregroundReturn()
		await waitFor(() => expect(screen.getByText('ONBOARDING-PAGE')).toBeTruthy(), { timeout: 4000 })
	}, 30_000)

	// ---- r9: the 60 s failure retry keeps its bind (a retry that was made for an entry that has been replaced is not run) ----
	for (const variant of ['control', 'reentered'] as const) {
		it(`R60 (${variant}) the re-check fails and is retried after 60 s; ${variant === 'control' ? 'no other entry: the retry runs the check again' : 'the same account is entered again first: the retry does not run'}`, async () => {
			const timers: Array<() => void> = []
			const realSetTimeout = window.setTimeout.bind(window)
			jest.spyOn(window, 'setTimeout').mockImplementation(((fn: () => void, ms?: number, ...rest: unknown[]) => {
				if (ms === 60_000) {
					timers.push(fn)
					return 0
				}
				return realSetTimeout(fn, ms, ...rest)
			}) as never)
			seedBad()
			writePendingCreateTag(EOA_NATIVE, 'qatag')
			const answers: Array<() => Promise<unknown>> = [
				() => Promise.resolve({ kind: 'uncertain', why: 'test', recheckInMs: 300 }),
				() => Promise.reject(new Error('synthetic check failure')),
				() => Promise.resolve({ kind: 'uncertain', why: 'test', recheckInMs: 600_000 }),
			]
			g.__resumeCheck = () => answers.length > 1 ? answers.shift()!() : answers[0]()
			setNativeReadCapMsForTest(2000)
			const first = held()
			g.__prereadByCall = { 1: first.promise }
			renderAt('/free')
			await waitFor(() => expect(g.__calls.preread).toBe(1))
			first.resolve({ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE })
			await waitForLog('final_route=home')
			await waitFor(() => expect(timers.length).toBe(1), { timeout: 4000 })
			expect(g.__resumeCalls).toBe(2)
			if (variant === 'reentered') {
				clearPendingCreateTag(EOA_NATIVE)
				newerStart()
				await waitForLog('final_route=home', 2)
			}
			timers[0]()
			await settle(300)
			expect(g.__resumeCalls).toBe(variant === 'control' ? 3 : 2)
		}, 20_000)
	}

	// ---- r10: a registry answer is for the record that was read (same tag with a new step mark, or a rebuilt record, is another record) ----
	type RegMode = 'unregistered' | 'registered' | 'unknown' | 'held'
	const regSpy = () => {
		const resolvers: Array<(v: string) => void> = []
		const ctl = { mode: 'unregistered' as RegMode, release: (v: string) => { resolvers.splice(0).forEach((r) => r(v)) }, calls: 0 }
		jest.spyOn(beamioModule, 'registrationStateVia').mockImplementation((() => {
			ctl.calls += 1
			if (ctl.mode === 'held') return new Promise<string>((r) => { resolvers.push(r) })
			return Promise.resolve(ctl.mode)
		}) as never)
		return ctl
	}
	const sentNow = (eoa: string) => markPendingForwardSent(eoa, Date.now() - 1000)
	// an entry whose first round is uncertain (step 3 sent a second ago: B1 not met), so a re-check is waiting for the foreground
	const waitingEntry = async (ctl: ReturnType<typeof regSpy>) => {
		seedBad()
		writePendingCreateTag(EOA_NATIVE, 'qatag')
		sentNow(EOA_NATIVE)
		setNativeReadCapMsForTest(2000)
		const first = held()
		g.__prereadByCall = { 1: first.promise }
		renderAt('/free')
		await waitFor(() => expect(g.__calls.preread).toBe(1))
		first.resolve({ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE })
		await waitForLog('final_route=home')
		expect(ctl.calls).toBeGreaterThan(0)
	}
	const replacers: Record<string, () => void> = {
		'another tag': () => {
			writePendingCreateTag(EOA_NATIVE, 'newtag')
			sentNow(EOA_NATIVE)
		},
		'the same tag, its step 3 mark updated': () => markPendingForwardSent(EOA_NATIVE, Date.now() - 500),
		'cleared and rebuilt (same tag, a new step 3 mark)': () => {
			clearPendingCreateTag(EOA_NATIVE)
			writePendingCreateTag(EOA_NATIVE, 'qatag')
			markPendingForwardSent(EOA_NATIVE, Date.now() - 700)
		},
	}
	for (const [name, replace] of Object.entries(replacers)) {
		it(`R10 (${name}) a re-check is out and its registry answer is registered; the record was replaced meanwhile: no notice, the waiting re-check is kept, the new record is checked again`, async () => {
			const ctl = regSpy()
			await waitingEntry(ctl)
			ctl.mode = 'held'
			document.dispatchEvent(new Event('visibilitychange'))
			await waitFor(() => expect(ctl.calls).toBeGreaterThanOrEqual(3), { timeout: 4000 })
			replace()
			ctl.release('registered')
			await settle(300)
			expect(getResumeNotice()).toBeNull()
			expect(readPendingCreateRecord(EOA_NATIVE)).not.toBeNull()
			// the waiting re-check was kept: the next foreground return checks the new record
			const before = ctl.calls
			ctl.mode = 'unregistered'
			document.dispatchEvent(new Event('visibilitychange'))
			await settle(1600)
			expect(ctl.calls).toBeGreaterThan(before)
		}, 20_000)
	}

	it('R10 control: the same record, registered at the re-check: the notice is shown and the record is cleared', async () => {
		const ctl = regSpy()
		await waitingEntry(ctl)
		ctl.mode = 'registered'
		document.dispatchEvent(new Event('visibilitychange'))
		await waitFor(() => expect(getResumeNotice()).not.toBeNull(), { timeout: 4000 })
		expect(readPendingCreateRecord(EOA_NATIVE)).toBeNull()
	}, 20_000)

	// ---- r11: only a clearing that this check did, read back, is a registered answer to act on ----
	const PENDING_KEY = 'beamio.pendingCreateTag.v2'
	const refuseOnly = (method: 'removeItem' | 'getItem') => {
		const original = Storage.prototype[method]
		return jest.spyOn(Storage.prototype, method).mockImplementation(function (this: Storage, ...args: [string]) {
			if (args[0] === PENDING_KEY) throw new Error('storage refuses the pending-create key')
			return original.apply(this, args)
		} as never)
	}
	const registeredAnswerWith = async (disturb: (release: () => void) => Promise<void> | void) => {
		const ctl = regSpy()
		await waitingEntry(ctl)
		ctl.mode = 'held'
		document.dispatchEvent(new Event('visibilitychange'))
		await waitFor(() => expect(ctl.calls).toBeGreaterThanOrEqual(3), { timeout: 4000 })
		await disturb(() => ctl.release('registered'))
		await settle(300)
		return ctl
	}
	it('R11 (local removal fails) registered at the re-check, the storage refuses the removal and the record stays: no notice, the waiting re-check is kept', async () => {
		let refuse: jest.SpyInstance | undefined
		const ctl = await registeredAnswerWith((release) => {
			refuse = refuseOnly('removeItem')
			release()
		})
		refuse?.mockRestore()
		expect(getResumeNotice()).toBeNull()
		expect(readPendingCreateRecord(EOA_NATIVE)?.tag).toBe('qatag')
		const before = ctl.calls
		ctl.mode = 'unregistered'
		document.dispatchEvent(new Event('visibilitychange'))
		await settle(1600)
		expect(ctl.calls).toBeGreaterThan(before)
	}, 20_000)

	it('R11 (another round cleared it) registered at the re-check, the record was removed by another round first: this check did not clear it, no notice', async () => {
		await registeredAnswerWith((release) => {
			clearPendingCreateTag(EOA_NATIVE)
			release()
		})
		expect(getResumeNotice()).toBeNull()
	}, 20_000)

	it('R11 (local read fails) registered at the re-check, the local read fails at that moment (it looks like no record): no notice', async () => {
		let unreadable: jest.SpyInstance | undefined
		await registeredAnswerWith((release) => {
			unreadable = refuseOnly('getItem')
			release()
		})
		unreadable?.mockRestore()
		expect(getResumeNotice()).toBeNull()
	}, 20_000)

	// ---- r15/r16: a native answer adopted while a Create is open for this account ----
	const createOpenNative = async () => {
		const view = await openCreate('native')
		await waitFor(() => expect(screen.getByText('ONBOARDING-PAGE')).toBeTruthy(), { timeout: 6000 })
		expect(hasResumeFired(EOA_NATIVE)).toBe(true)
		return view
	}
	const refreshCalls = (): number => (jest.requireMock('@/services/shellSessionSigner') as { refreshShellSessionInMemory: jest.Mock }).refreshShellSessionInMemory.mock.calls.length
	const wall = () => ({
		home: count('final_route=home'),
		permit: count('page write gate open'),
		sync: (g.__syncCalls as unknown[]).length,
		chat: (g.__chatCalls as number) ?? 0,
		waits: count('startup wait') + count('startup retry'),
		splash: screen.queryByText('SPLASH-VISIBLE') !== null,
		holds: ((g.__holds ?? []) as string[]).length,
		refresh: refreshCalls(),
		puts: (g.__pouchPuts as string[]).filter((x) => x === 'init').length,
	})
	// every put attempt of any document (a success or a failure), counted by a re-arming put hook
	const armPutAttempts = (): { n: number } => {
		const box = { n: 0 }
		const hook = (): void => {
			box.n += 1
			g.__putHook = hook
		}
		g.__putHook = hook
		return box
	}
	// the Create is kept: visible, not replaced by a wait, no home effect, no permit change, no sync, no chat. The hold, the put and the memory refresh are
	// reported by the caller (they are the effects that may still happen before a write is confirmed)
	const expectKept = (before: ReturnType<typeof wall>, after: ReturnType<typeof wall>) => {
		expect(screen.getByText('ONBOARDING-PAGE')).toBeTruthy()
		expect(screen.queryByText('SETTINGS-PAGE')).toBeNull()
		expect(screen.queryByText('SPLASH-VISIBLE')).toBeNull()
		expect({ ...after, holds: 0, refresh: 0, puts: 0 }).toEqual({ ...before, holds: 0, refresh: 0, puts: 0 })
		expect(hasResumeFired(EOA_NATIVE)).toBe(true)
	}
	// the page copy is absent and the pending record is still the readable one the Create wrote (the r15 cases: the adoption is allowed to run)
	const readableReentry = () => {
		docs().clear()
		g.__pouchPuts = []
		expect(readPendingCreateRecordChecked(EOA_NATIVE).ok).toBe(true)
	}

	it('R15 (write-back fails) a Create open and fired with its pending record readable, no page copy: the adoption fails to write and the Create stays (no wait, no permit change, no home, no sync)', async () => {
		const view = await createOpenNative()
		readableReentry()
		g.__putFailFor = 'init'
		const before = wall()
		newerStart()
		await settle(1200)
		const after = wall()
		expectKept(before, after)
		expect(count('writeback=write_failed')).toBe(1)
		expect(after.holds).toBe(before.holds + 1)
		expect(after.refresh).toBe(before.refresh)
		view.unmount()
	}, 30_000)

	it('R15 (read-back not confirmed) a Create open and fired with its pending record readable: the write lands but its read-back does not answer; the Create stays as in the write-failure case', async () => {
		const view = await createOpenNative()
		readableReentry()
		let postPutGets = 0
		g.__pouchGetHook = (id: string) => {
			if (id === 'init' && (g.__pouchPuts as string[]).includes('init')) {
				postPutGets += 1
				if (postPutGets === 2) throw new Error('synthetic read-back failure')
			}
		}
		const before = wall()
		const verifiedBefore = count('writeback=readback_unknown')
		newerStart()
		await settle(1200)
		g.__pouchGetHook = null
		const after = wall()
		expectKept(before, after)
		expect(count('writeback=readback_unknown') - verifiedBefore).toBe(1)
		expect(after.puts).toBe(before.puts + 1)
		expect(after.refresh).toBe(before.refresh)
		view.unmount()
	}, 30_000)

	it('R15 (hold refused) a Create open and fired with its pending record readable: the held key is refused; the Create stays and nothing is written', async () => {
		const view = await createOpenNative()
		readableReentry()
		g.__holdRefuse = true
		const before = wall()
		newerStart()
		await settle(1200)
		g.__holdRefuse = false
		const after = wall()
		expectKept(before, after)
		expect(after.holds).toBe(before.holds + 1)
		expect(after.puts).toBe(before.puts)
		view.unmount()
	}, 30_000)

	it('R15 (characterization: the write verified) a Create open and fired with its pending record readable: the write lands and reads back; the page record and the memory are refreshed; the Create stays with no home effect', async () => {
		const view = await createOpenNative()
		readableReentry()
		const before = wall()
		const verifiedBefore = count('writeback=verified')
		newerStart()
		await settle(1200)
		const after = wall()
		expect(screen.getByText('ONBOARDING-PAGE')).toBeTruthy()
		expect(screen.queryByText('SETTINGS-PAGE')).toBeNull()
		expect({ ...after, holds: 0, refresh: 0, puts: 0 }).toEqual({ ...before, holds: 0, refresh: 0, puts: 0 })
		expect(after.puts).toBe(before.puts + 1)
		expect(after.holds).toBe(before.holds + 1)
		expect(after.refresh).toBe(before.refresh + 1)
		expect(count('writeback=verified') - verifiedBefore).toBe(1)
		view.unmount()
	}, 30_000)

	// ---- r16: a Create open for this account, its pending record unreadable or damaged, and no page copy: nothing is done before the first adoption effect ----
	const damagedReentry = (damage: () => void) => {
		docs().clear()
		g.__pouchPuts = []
		damage()
	}
	const expectGuarded = (before: ReturnType<typeof wall>, after: ReturnType<typeof wall>) => {
		expect(screen.getByText('ONBOARDING-PAGE')).toBeTruthy()
		expect(screen.queryByText('SETTINGS-PAGE')).toBeNull()
		expect(screen.queryByText('SPLASH-VISIBLE')).toBeNull()
		expect(after).toEqual(before)
		expect(hasResumeFired(EOA_NATIVE)).toBe(true)
	}
	for (const [name, damage] of [
		['not JSON', () => localStorage.setItem(PENDING_KEY, '{not json')],
		['an invalid present s', () => localStorage.setItem(PENDING_KEY, JSON.stringify({ [EOA_NATIVE]: { t: 'qatag', s: 'abc' } }))],
	] as const) {
		it(`R16 (the pending record is damaged: ${name}) a Create open and fired, no page copy: the native-ready re-entry takes no hold, makes no put attempt and refreshes no memory; the Create stays with no wait, permit, home, sync or chat`, async () => {
			const view = await createOpenNative()
			damagedReentry(damage)
			const attempts = armPutAttempts()
			const before = wall()
			const verifiedBefore = count('writeback=')
			newerStart()
			await settle(1200)
			g.__putHook = null
			const after = wall()
			expectGuarded(before, after)
			expect(attempts.n).toBe(0)
			expect(count('writeback=') - verifiedBefore).toBe(0)
			view.unmount()
		}, 30_000)
	}

	it('R16 (the pending record cannot be read) a Create open and fired, no page copy, and the store refuses the read: the native-ready re-entry takes no hold, makes no put attempt and refreshes no memory; the Create stays', async () => {
		const view = await createOpenNative()
		docs().clear()
		g.__pouchPuts = []
		const refuse = refuseOnly('getItem')
		const attempts = armPutAttempts()
		const before = wall()
		const verifiedBefore = count('writeback=')
		newerStart()
		await settle(1200)
		refuse.mockRestore()
		g.__putHook = null
		const after = wall()
		expectGuarded(before, after)
		expect(attempts.n).toBe(0)
		expect(count('writeback=') - verifiedBefore).toBe(0)
		view.unmount()
	}, 30_000)

	it('R16 (control: the first adoption, no Create open) the write lands: the hold, the write attempt and the memory refresh happen, and the home opens', async () => {
		localStorage.removeItem(PENDING_KEY)
		docs().clear()
		g.__pouchPuts = []
		g.__prereadAnswers = [{ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE }]
		const attempts = armPutAttempts()
		const before = wall()
		const view = renderAt('/free')
		await waitFor(() => expect(count('final_route=home')).toBeGreaterThan(before.home), { timeout: 6000 })
		g.__putHook = null
		const after = wall()
		expect(after.permit).toBe(before.permit + 1)
		expect(after.holds).toBe(before.holds + 1)
		expect(attempts.n).toBe(1)
		expect(after.puts).toBe(before.puts + 1)
		expect(after.refresh).toBe(before.refresh + 1)
		view.unmount()
	}, 30_000)

	it('control, the first adoption with no Create open: the write fails: entered on the pre-read account in memory (one attempt, no permit, no other group written); not the start wait', async () => {
		localStorage.removeItem(PENDING_KEY)
		docs().clear()
		g.__pouchPuts = []
		g.__prereadAnswers = [{ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE }]
		g.__putFailFor = 'init'
		const idsBefore = docIds()
		const before = wall()
		const view = renderAt('/free')
		await waitFor(() => expect(count('writeback=write_failed')).toBe(1), { timeout: 6000 })
		await waitFor(() => expect(count('final_route=home')).toBeGreaterThan(before.home), { timeout: 6000 })
		const after = wall()
		// (a) the entry is on the pre-read account (the one its mnemonic derives), in memory: the home opens, the splash does not stay
		expect(gateLogs().some((l) => l.includes('entering on the pre-read account in memory'))).toBe(true)
		expect(screen.queryByText('SPLASH-VISIBLE')).toBeNull()
		// (b) zero writes beyond the one failed attempt: no put lands, the memory refresh is the only side effect of the entry
		expect(after.puts).toBe(before.puts)
		expect(g.__pouchPuts).toEqual([])
		// (c) no write permit opened by the entry
		expect(after.permit).toBe(before.permit)
		expect(writeGateOpened()).toBe(false)
		// (d) no write into another account's group: the set of stored documents is unchanged
		expect(docIds()).toEqual(idsBefore)
		view.unmount()
	}, 30_000)

	it('R16 (control: the Create completed) the create page is left, the pending record is cleared and its mark is cleared: the next native answer is adopted and the home opens', async () => {
		const view = await createOpenNative()
		view.unmount()
		clearPendingCreateTag(EOA_NATIVE)
		clearResumeFired(EOA_NATIVE)
		docs().clear()
		g.__pouchPuts = []
		g.__prereadAnswers = [{ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE }]
		const attempts = armPutAttempts()
		const before = wall()
		const view2 = renderAt('/free')
		await waitFor(() => expect(count('final_route=home')).toBeGreaterThan(before.home), { timeout: 6000 })
		g.__putHook = null
		const after = wall()
		expect(after.holds).toBe(before.holds + 1)
		expect(attempts.n).toBeGreaterThan(0)
		expect(after.refresh).toBe(before.refresh + 1)
		view2.unmount()
	}, 30_000)

	// ---- r17 (C17): the guard's own page read. A Create open with its record unreadable is never released by a second page read that does not confirm the page
	// copy absent (unknown, a slow failure, an invalid phrase). A valid page copy keeps the C16 behaviour. ----
	const openCreateAbsentPage = async () => {
		docs().clear()
		writePendingCreateTag(EOA_NATIVE, 'qatag')
		g.__prereadAnswers = [{ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE }]
		g.__resumeCheck = () => Promise.resolve({ kind: 'resume', tag: 'qatag' })
		const view = renderAt('/free')
		await waitFor(() => expect(screen.getByText('ONBOARDING-PAGE')).toBeTruthy(), { timeout: 6000 })
		expect(hasResumeFired(EOA_NATIVE)).toBe(true)
		return view
	}
	const damageJson = (): (() => void) => {
		localStorage.setItem(PENDING_KEY, '{not json')
		return () => undefined
	}
	const damageUnreadable = (): (() => void) => {
		const refuse = refuseOnly('getItem')
		return () => refuse.mockRestore()
	}
	const guardReadCases: Array<[string, () => void]> = [
		['the guard read is unknown (it throws)', () => {
			g.__pouchGetHook = (id: string) => {
				if (id === 'init') throw new Error('synthetic guard read failure')
			}
		}],
		['the guard read is slow and then fails (a read that runs out)', () => {
			g.__pouchGetHook = async (id: string) => {
				if (id === 'init') {
					await new Promise((r) => setTimeout(r, 300))
					throw new Error('synthetic slow guard read failure')
				}
			}
		}],
		['the guard read finds an invalid phrase', () => {
			seedBad()
		}],
	]
	for (const [readName, arm] of guardReadCases) {
		for (const [recName, damage] of [
			['the pending record is damaged', damageJson],
			['the pending record cannot be read', damageUnreadable],
		] as const) {
			it(`R17 (${readName}; ${recName}) a Create open and fired, the page copy absent at the first read: the native-ready re-entry takes no hold, makes no put attempt and refreshes no memory; the Create stays`, async () => {
				const view = await openCreateAbsentPage()
				docs().clear()
				g.__pouchPuts = []
				const restore = damage()
				// the case acts when the pre-read is asked: the start's first page read has already seen the absent copy, the guard's read comes after
				g.__prereadHook = arm
				const attempts = armPutAttempts()
				const before = wall()
				const verifiedBefore = count('writeback=')
				newerStart()
				await settle(1200)
				restore()
				g.__pouchGetHook = null
				g.__putHook = null
				g.__prereadHook = null
				const after = wall()
				expect({ holds: after.holds - before.holds, refresh: after.refresh - before.refresh, attempts: attempts.n }).toEqual({ holds: 0, refresh: 0, attempts: 0 })
				expect(count('writeback=') - verifiedBefore).toBe(0)
				expectGuarded(before, after)
				view.unmount()
			}, 30_000)
		}
	}

	it('R17 (control: the page copy is valid at the guard read; the record is damaged) the adoption is not released by the guard: it holds and writes, as in C16', async () => {
		const view = await openCreateAbsentPage()
		docs().clear()
		g.__pouchPuts = []
		localStorage.setItem(PENDING_KEY, '{not json')
		// the page copy becomes valid after the start's first read (absent) and before the guard's read
		g.__prereadHook = () => seedInit({ mnemonicPhrase: PHRASE_NATIVE, profiles: [{ keyID: EOA_NATIVE, isPrimary: true }], beamio: {} })
		const attempts = armPutAttempts()
		const before = wall()
		newerStart()
		await settle(1200)
		g.__putHook = null
		g.__prereadHook = null
		const after = wall()
		expect(after.holds).toBe(before.holds + 1)
		expect(attempts.n).toBeGreaterThan(0)
		view.unmount()
	}, 30_000)

	it('R17 (the Create completed while its mark is still set: the record is cleared, fired is still set, the page copy is absent) the native answer is adopted once: the permit opens once and the home opens', async () => {
		const view = await openCreateAbsentPage()
		// the Create page clears the pending record and announces the native wallet while its mark is still set; the mark is cleared only at the home callback
		clearPendingCreateTag(EOA_NATIVE)
		docs().clear()
		g.__pouchPuts = []
		g.__prereadAnswers = [{ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE }]
		const attempts = armPutAttempts()
		const before = wall()
		newerStart()
		await waitFor(() => expect(count('final_route=home')).toBeGreaterThan(before.home), { timeout: 6000 })
		g.__putHook = null
		const after = wall()
		expect(after.permit).toBe(before.permit + 1)
		expect(after.holds).toBe(before.holds + 1)
		expect(attempts.n).toBe(1)
		expect(after.puts).toBe(before.puts + 1)
		expect(after.refresh).toBe(before.refresh + 1)
		view.unmount()
	}, 30_000)

	// ---- r14: a Create already open for this wallet (fired) is not disturbed by a native-ready re-entry whose pending record cannot be read ----
	// the Create is opened by a real resume verdict on the first entry; then the record is damaged (or unreadable) and the native-ready re-entry runs
	const openCreate = async (eoa: 'local' | 'native') => {
		if (eoa === 'local') {
			seedLocalValid()
			writePendingCreateTag(EOA_LOCAL, 'qatag')
		} else {
			seedBad()
			writePendingCreateTag(EOA_NATIVE, 'qatag')
			g.__prereadAnswers = [{ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE }]
		}
		g.__resumeCheck = () => Promise.resolve({ kind: 'resume', tag: 'qatag' })
		return renderAt('/free')
	}
	const sideEffects = () => ({
		home: count('final_route=home'),
		permit: count('page write gate open'),
		sync: (g.__syncCalls as unknown[]).length,
		chat: (g.__chatCalls as number) ?? 0,
	})
	for (const [name, damage] of [
		['corrupt JSON', () => localStorage.setItem(PENDING_KEY, '{not json')],
		['an invalid present s', () => localStorage.setItem(PENDING_KEY, JSON.stringify({ [EOA_LOCAL]: { t: 'qatag', s: 'abc' } }))],
	] as const) {
		it(`R14 (page-valid re-entry, ${name}) the Create is open and fired: the re-entry keeps the Create, and the home has no side effect`, async () => {
			const view = await openCreate('local')
			await waitFor(() => expect(screen.getByText('ONBOARDING-PAGE')).toBeTruthy(), { timeout: 6000 })
			expect(hasResumeFired(EOA_LOCAL)).toBe(true)
			damage()
			const before = sideEffects()
			newerStart()
			await settle(1000)
			expect(screen.getByText('ONBOARDING-PAGE')).toBeTruthy()
			expect(screen.queryByText('SETTINGS-PAGE')).toBeNull()
			expect(sideEffects()).toEqual(before)
			expect(hasResumeFired(EOA_LOCAL)).toBe(true)
			view.unmount()
		}, 30_000)
	}

	it('R14 (page-valid re-entry, unreadable storage) the Create is open and fired: the re-entry keeps the Create and the home has no side effect', async () => {
		const view = await openCreate('local')
		await waitFor(() => expect(screen.getByText('ONBOARDING-PAGE')).toBeTruthy(), { timeout: 6000 })
		const refuse = refuseOnly('getItem')
		const before = sideEffects()
		newerStart()
		await settle(1000)
		refuse.mockRestore()
		expect(screen.getByText('ONBOARDING-PAGE')).toBeTruthy()
		expect(sideEffects()).toEqual(before)
		expect(hasResumeFired(EOA_LOCAL)).toBe(true)
		view.unmount()
	}, 30_000)

	it('R14 (native pre-read re-entry, corrupt JSON) the Create is open and fired; the page record is gone again, so the re-entry adopts the native answer: the Create is kept, no home, no write permit, no sync', async () => {
		const view = await openCreate('native')
		await waitFor(() => expect(screen.getByText('ONBOARDING-PAGE')).toBeTruthy(), { timeout: 6000 })
		expect(hasResumeFired(EOA_NATIVE)).toBe(true)
		docs().clear()
		localStorage.setItem(PENDING_KEY, '{not json')
		const before = sideEffects()
		newerStart()
		await settle(1200)
		expect(screen.getByText('ONBOARDING-PAGE')).toBeTruthy()
		expect(screen.queryByText('SETTINGS-PAGE')).toBeNull()
		expect(sideEffects()).toEqual(before)
		expect(hasResumeFired(EOA_NATIVE)).toBe(true)
		view.unmount()
	}, 30_000)

	it('R14 (control: a normal close) the Create was closed normally (its state is gone) and the pending record is damaged: the next entry opens the home and keeps a re-check', async () => {
		const view = await openCreate('local')
		await waitFor(() => expect(screen.getByText('ONBOARDING-PAGE')).toBeTruthy(), { timeout: 6000 })
		// the normal close: the onboarding's home callback clears the fired mark and the Create state; the gate is then a new mount
		clearResumeFired(EOA_LOCAL)
		view.unmount()
		localStorage.setItem(PENDING_KEY, '{not json')
		seedLocalValid()
		const homeBefore = count('final_route=home')
		const view2 = renderAt('/free')
		await waitFor(() => expect(count('final_route=home')).toBeGreaterThan(homeBefore), { timeout: 6000 })
		expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
		expect(hasResumeFired(EOA_LOCAL)).toBe(false)
		view2.unmount()
	}, 30_000)

	it('R14 (control: a cold start with no Create) the pending record is unreadable: the home opens, and the re-check is kept and runs once the storage reads again', async () => {
		seedLocalValid()
		writePendingCreateTag(EOA_LOCAL, 'qatag')
		const refuse = refuseOnly('getItem')
		const callsBefore = g.__resumeCalls as number
		const homeBefore = count('final_route=home')
		const view = renderAt('/free')
		await waitFor(() => expect(count('final_route=home')).toBeGreaterThan(homeBefore), { timeout: 6000 })
		refuse.mockRestore()
		expect(hasResumeFired(EOA_LOCAL)).toBe(false)
		document.dispatchEvent(new Event('visibilitychange'))
		await waitFor(() => expect(g.__resumeCalls as number).toBeGreaterThan(callsBefore), { timeout: 6000 })
		view.unmount()
	}, 30_000)

	// ---- r13: the entry's one checked read is the read the check uses; a second read that fails once does not skip the check ----
	it('R13 (first entry, a second read of the record fails once) the outer checked read succeeded: the entry still checks, and once the storage reads again the next foreground return routes the create page', async () => {
		regSpy()
		seedBad()
		writePendingCreateTag(EOA_NATIVE, 'qatag')
		let keyReads = 0
		const original = Storage.prototype.getItem
		const once = jest.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, k: string) {
			if (k === PENDING_KEY) {
				keyReads += 1
				if (keyReads === 2) throw new Error('synthetic single read failure')
			}
			return original.call(this, k)
		} as never)
		setNativeReadCapMsForTest(2000)
		const first = held()
		g.__prereadByCall = { 1: first.promise }
		renderAt('/free')
		await waitFor(() => expect(g.__calls.preread).toBe(1))
		first.resolve({ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE })
		await waitFor(() => expect(keyReads).toBeGreaterThanOrEqual(2), { timeout: 4000 })
		await settle(300)
		once.mockRestore()
		document.dispatchEvent(new Event('visibilitychange'))
		await waitFor(() => expect(screen.getByText('ONBOARDING-PAGE')).toBeTruthy(), { timeout: 6000 })
	}, 30_000)

	it('R13 (first entry, an invalid present s) the record is corrupt: the entry does not route to the create page, nothing is marked fired', async () => {
		regSpy()
		seedBad()
		localStorage.setItem(PENDING_KEY, JSON.stringify({ [EOA_NATIVE]: { t: 'qatag', s: 'abc' } }))
		setNativeReadCapMsForTest(2000)
		const first = held()
		g.__prereadByCall = { 1: first.promise }
		renderAt('/free')
		await waitFor(() => expect(g.__calls.preread).toBe(1))
		first.resolve({ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE })
		// the decision settles (a create page or the home); the corrupt record must not have produced the create page
		await settle(1200)
		expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
		expect(hasResumeFired(EOA_NATIVE)).toBe(false)
	}, 20_000)

	it('R13 (control: a historical string record) the same entry with the string form of the record: the create page opens for a resume verdict', async () => {
		regSpy()
		seedBad()
		localStorage.setItem(PENDING_KEY, JSON.stringify({ [EOA_NATIVE]: 'qatag' }))
		setNativeReadCapMsForTest(2000)
		const first = held()
		g.__prereadByCall = { 1: first.promise }
		renderAt('/free')
		await waitFor(() => expect(g.__calls.preread).toBe(1))
		first.resolve({ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE })
		await waitFor(() => expect(screen.getByText('ONBOARDING-PAGE')).toBeTruthy(), { timeout: 6000 })
	}, 20_000)

	it('R13 (queued route, the storage cannot be read at the idle signal) the old route opens nothing and marks nothing fired; the re-check that was kept checks again once the storage reads again', async () => {
		g.__voiceBusy = true
		await uncertainEntry('/free', RESUME_VERDICT)
		await waitFor(() => expect(g.__resumeCalls).toBe(2), { timeout: 4000 })
		await settle(100)
		const refuse = refuseOnly('getItem')
		g.__voiceBusy = false
		window.dispatchEvent(new PopStateEvent('popstate'))
		await settle(400)
		refuse.mockRestore()
		expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
		expect(hasResumeFired(EOA_NATIVE)).toBe(false)
		document.dispatchEvent(new Event('visibilitychange'))
		await waitFor(() => expect(screen.getByText('ONBOARDING-PAGE')).toBeTruthy(), { timeout: 6000 })
	}, 30_000)

	// ---- r12: a storage that cannot be read is not "no record" ----
	it('R12 (late re-check, storage unreadable) the waiting re-check meets an unreadable storage: it keeps waiting; when the storage reads again the next foreground return checks', async () => {
		const ctl = regSpy()
		await waitingEntry(ctl)
		const before = ctl.calls
		const refuse = refuseOnly('getItem')
		document.dispatchEvent(new Event('visibilitychange'))
		await settle(1600)
		refuse.mockRestore()
		expect(ctl.calls).toBe(before)
		expect(getResumeNotice()).toBeNull()
		// the storage reads again: the waiting re-check is still there
		document.dispatchEvent(new Event('visibilitychange'))
		await settle(1600)
		expect(ctl.calls).toBeGreaterThan(before)
	}, 20_000)

	it('R12 (first entry, storage unreadable) the entry opens the home without a check (it cannot know), and keeps a re-check waiting: when the storage reads again the next foreground return checks', async () => {
		const ctl = regSpy()
		seedBad()
		writePendingCreateTag(EOA_NATIVE, 'qatag')
		sentNow(EOA_NATIVE)
		const refuse = refuseOnly('getItem')
		setNativeReadCapMsForTest(2000)
		const first = held()
		g.__prereadByCall = { 1: first.promise }
		renderAt('/free')
		await waitFor(() => expect(g.__calls.preread).toBe(1))
		first.resolve({ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE })
		await waitForLog('final_route=home')
		refuse.mockRestore()
		expect(ctl.calls).toBe(0)
		document.dispatchEvent(new Event('visibilitychange'))
		await settle(1600)
		expect(ctl.calls).toBeGreaterThan(0)
	}, 20_000)

	// ---- r12: only an explicit cleared === true is a clearing ----
	it('R12 (cleared must be true) a registered answer that does not say cleared is not a clearing: no notice', async () => {
		seedBad()
		writePendingCreateTag(EOA_NATIVE, 'qatag')
		g.__resumeCheck = () => Promise.resolve({ kind: 'registered' })
		setNativeReadCapMsForTest(2000)
		const first = held()
		g.__prereadByCall = { 1: first.promise }
		renderAt('/free')
		await waitFor(() => expect(g.__calls.preread).toBe(1))
		first.resolve({ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE })
		await waitForLog('final_route=home')
		await settle(200)
		expect(getResumeNotice()).toBeNull()
	})

	// ---- r12: a reset between the service's verdict and the Gate's receipt of it ----
	// the hook runs the real service, then (before the Gate receives the verdict) another round of the same record answers unknown: the history is reset
	// the real service, not the test's wrapper of it (the wrapper would run this hook again)
	const actualService = () => jest.requireActual('@/services/resumeCreate') as typeof import('@/services/resumeCreate')
	const actualRound = () => actualService().resumeCreateCheck(EOA_NATIVE, {
		now: () => Date.now(),
		mono: () => performance.now(),
		read: (url, tag, eoa) => beamioModule.registrationStateVia(url, tag, eoa),
		primaryUrl: 'P',
		secondaryUrl: 'S',
		timeoutMs: 100,
	})
	const resetBetween = (): void => {
		g.__resumeCheck = async (...a: unknown[]) => {
			const verdict = await (actualService().resumeCreateCheck as (...x: unknown[]) => Promise<{ kind: string }>)(...a)
			if (verdict.kind === 'resume') {
				ctlRef.current!.mode = 'unknown'
				await actualRound()
				ctlRef.current!.mode = 'unregistered'
			}
			return verdict
		}
	}
	const ctlRef: { current: ReturnType<typeof regSpy> | null } = { current: null }
	it('R12 (first entry) the service says resume for a record with no step 3 mark; before the Gate receives it another round resets the history: the create page does not open, not fired', async () => {
		ctlRef.current = regSpy()
		seedBad()
		writePendingCreateTag(EOA_NATIVE, 'qatag')
		resetBetween()
		setNativeReadCapMsForTest(2000)
		const first = held()
		g.__prereadByCall = { 1: first.promise }
		renderAt('/free')
		await waitFor(() => expect(g.__calls.preread).toBe(1))
		first.resolve({ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE })
		// the entry ends either in the home (the verdict was set aside) or in the create page (it was acted on)
		await waitFor(() => expect(count('final_route=home') > 0 || screen.queryByText('ONBOARDING-PAGE') !== null).toBe(true), { timeout: 4000 })
		await settle(400)
		expect(count('final_route=home')).toBe(1)
		expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
		expect(hasResumeFired(EOA_NATIVE)).toBe(false)
	}, 20_000)

	for (const variant of ['immediate', 'queued'] as const) {
		it(`R12 (${variant}) the re-check's verdict is resume; before the Gate receives it another round resets the history: ${variant === 'immediate' ? 'no navigation now' : 'the route is not queued to be started at the idle signal'}, not fired`, async () => {
			const clock = withMono(10_000)
			ctlRef.current = regSpy()
			seedBad()
			sentRecord('qatag')
			setNativeReadCapMsForTest(2000)
			const first = held()
			g.__prereadByCall = { 1: first.promise }
			renderAt('/free')
			await waitFor(() => expect(g.__calls.preread).toBe(1))
			first.resolve({ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE })
			await waitForLog('final_route=home')
			if (variant === 'queued') g.__voiceBusy = true
			resetBetween()
			clock.now += 130_000
			document.dispatchEvent(new Event('visibilitychange'))
			await settle(1800)
			expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
			g.__voiceBusy = false
			window.dispatchEvent(new PopStateEvent('popstate'))
			await settle(400)
			expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
			expect(hasResumeFired(EOA_NATIVE)).toBe(false)
		}, 30_000)
	}

	// ---- r11: the queued route carries the B2 evidence it was made on ----
	const directRound = () => realResumeCreateCheck(EOA_NATIVE, {
		now: () => Date.now(),
		mono: () => performance.now(),
		read: (url, tag, eoa) => beamioModule.registrationStateVia(url, tag, eoa),
		primaryUrl: 'P',
		secondaryUrl: 'S',
		timeoutMs: 100,
	})
	for (const variant of ['control', 'reset'] as const) {
		it(`R11 (queued route, ${variant}) the route waits for the idle signal (a call is on); ${variant === 'control' ? 'the evidence stands: the idle signal opens the create page' : 'a later round of the same record answers unknown (the B2 history is reset): the idle signal opens nothing, marks nothing fired'}`, async () => {
			const clock = withMono(10_000)
			const ctl = regSpy()
			seedBad()
			sentRecord('qatag')
			setNativeReadCapMsForTest(2000)
			const first = held()
			g.__prereadByCall = { 1: first.promise }
			renderAt('/free')
			await waitFor(() => expect(g.__calls.preread).toBe(1))
			first.resolve({ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE })
			await waitForLog('final_route=home')
			g.__voiceBusy = true
			clock.now += 130_000
			document.dispatchEvent(new Event('visibilitychange'))
			await settle(1500)
			expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
			if (variant === 'reset') {
				ctl.mode = 'unknown'
				expect((await directRound()).kind).toBe('uncertain')
			}
			g.__voiceBusy = false
			window.dispatchEvent(new PopStateEvent('popstate'))
			await settle(400)
			if (variant === 'control') {
				expect(screen.getByText('ONBOARDING-PAGE')).toBeTruthy()
			} else {
				expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
				expect(hasResumeFired(EOA_NATIVE)).toBe(false)
			}
		}, 30_000)
	}

	// ---- r10: the queued route is for the record the verdict was read for, to the idle signal ----
	const queuedRoute = async () => {
		g.__voiceBusy = true
		await uncertainEntry('/free', RESUME_VERDICT)
		await waitFor(() => expect(g.__resumeCalls).toBe(2), { timeout: 4000 })
		await settle(100)
	}
	for (const [name, change] of Object.entries({
		'the same tag, a step 3 mark added': () => markPendingForwardSent(EOA_NATIVE, Date.now() - 500),
		'cleared and rebuilt with a step 3 mark': () => {
			clearPendingCreateTag(EOA_NATIVE)
			writePendingCreateTag(EOA_NATIVE, 'qatag')
			markPendingForwardSent(EOA_NATIVE, Date.now() - 700)
		},
	})) {
		it(`R10 (queued, ${name}) the idle signal does not start the old route, does not mark it fired, and the new record is checked again`, async () => {
			await queuedRoute()
			change()
			g.__voiceBusy = false
			window.dispatchEvent(new PopStateEvent('popstate'))
			await settle(300)
			expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
			expect(hasResumeFired(EOA_NATIVE)).toBe(false)
			const before = g.__resumeCalls as number
			document.dispatchEvent(new Event('visibilitychange'))
			await settle(1600)
			expect(g.__resumeCalls).toBeGreaterThan(before)
		}, 20_000)
	}

	it('R10 (queued, control) the record is unchanged: the idle signal starts the route', async () => {
		await queuedRoute()
		g.__voiceBusy = false
		window.dispatchEvent(new PopStateEvent('popstate'))
		await waitFor(() => expect(screen.getByText('ONBOARDING-PAGE')).toBeTruthy(), { timeout: 4000 })
	}, 20_000)

	// ---- r10: one binding, two rounds in flight ----
	it('R10 (two rounds) round 2 waits for the device wallet; round 3 of the same binding resets the B2 history; round 2 opens nothing when the device wallet answers', async () => {
		const clock = withMono(10_000)
		const ctl = regSpy()
		seedBad()
		writePendingCreateTag(EOA_NATIVE, 'qatag')
		markPendingForwardSent(EOA_NATIVE, Date.now() - METB1_MS)
		setNativeReadCapMsForTest(2000)
		const first = held()
		g.__prereadByCall = { 1: first.promise }
		renderAt('/free')
		await waitFor(() => expect(g.__calls.preread).toBe(1))
		first.resolve({ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE })
		await waitForLog('final_route=home')
		// round 2: B1 and B2 are met; the device wallet's own answer is held
		const nativeAnswer = held()
		g.__nativeEoaHold = nativeAnswer.promise
		clock.now += 130_000
		document.dispatchEvent(new Event('visibilitychange'))
		await waitFor(() => expect(g.__nativeAsked).toBe(true), { timeout: 4000 })
		// round 3 of the same binding: a host does not answer: the B2 history is reset
		ctl.mode = 'unknown'
		document.dispatchEvent(new Event('visibilitychange'))
		await settle(1500)
		g.__nativeEoaHold = null
		nativeAnswer.resolve(undefined)
		await settle(400)
		expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
		expect(hasResumeFired(EOA_NATIVE)).toBe(false)
	}, 30_000)

	// the wake of an old read that ran out of its cap: the late answer is the old read's, so it neither claims anything nor touches the newer start's retry timer
	it('W1 guard: an old read ran out of its cap; a newer start issued its own read and scheduled its quick re-read; the old late answer wakes nothing and does not cancel that re-read', async () => {
		seedBad()
		setNativeReadCapMsForTest(60)
		const first = held()
		g.__prereadByCall = { 1: first.promise, 2: Promise.resolve({ kind: 'unknown', reason: 'not_ready' }) }
		renderAt('/settings')
		await waitForLog('native_read_timeout')
		newerStart()
		await waitFor(() => expect(g.__calls.preread).toBe(2))
		await waitForLog('quick re-request', 1)
		first.resolve({ kind: 'valid', eoa: EOA_NATIVE, phrase: PHRASE_NATIVE })
		await settle(150)
		expect(count('writeback=')).toBe(0)
		// the newer start's own re-read still fires (its timer was not cancelled by the stale wake)
		await waitFor(() => expect(g.__calls.preread).toBeGreaterThanOrEqual(3), { timeout: 3000 })
		expect(g.__pouchPuts).toEqual([])
	})

	it('P5 control: an uncertain entry; no other entry since: the re-check runs and routes the create page when idle', async () => {
		await uncertainEntry('/free', RESUME_VERDICT)
		await waitFor(() => expect(screen.getByText('ONBOARDING-PAGE')).toBeTruthy(), { timeout: 4000 })
		expect(g.__resumeCalls).toBe(2)
	})

	it('P5 (switched before it fires) an uncertain entry; another account is entered before the re-check fires: the re-check does not run for the old entry, nothing is routed', async () => {
		await uncertainEntry('/free', RESUME_VERDICT)
		await switchAccount()
		await settle(RECHECK_MS + 500)
		expect(g.__resumeCalls).toBe(1)
		expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
	})

	it('P5 (switched while it answers) the re-check is out when another account is entered; its resume answer routes nothing', async () => {
		const answer = held()
		await uncertainEntry('/free', () => answer.promise.then(() => ({ kind: 'resume', tag: 'qatag' })))
		await waitFor(() => expect(g.__resumeCalls).toBe(2), { timeout: 4000 })
		await switchAccount()
		answer.resolve(undefined)
		await settle(400)
		expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
	})

	for (const variant of ['control', 'switched'] as const) {
		it(`P5 (queued, ${variant}) the resume route waits in the idle-only queue (a call is on); ${variant === 'control' ? 'no other entry: the idle signal starts it' : 'another account is entered: the idle signal does not start the old route'}`, async () => {
			g.__voiceBusy = true
			await uncertainEntry('/free', RESUME_VERDICT)
			await waitFor(() => expect(g.__resumeCalls).toBe(2), { timeout: 4000 })
			await settle(100)
			expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
			if (variant === 'switched') await switchAccount()
			g.__voiceBusy = false
			window.dispatchEvent(new PopStateEvent('popstate'))
			await settle(300)
			if (variant === 'control') expect(screen.getByText('ONBOARDING-PAGE')).toBeTruthy()
			else expect(screen.queryByText('ONBOARDING-PAGE')).toBeNull()
		})
	}
})

describe('real storage write: the checked target revision is the one written (no overwrite of a newer record)', () => {
	const init = (eoa: string, phrase: string) => ({ mnemonicPhrase: phrase, profiles: [{ keyID: eoa, isPrimary: true }], beamio: {} })
	const storeOf = () => (jest.requireMock('pouchdb') as { __store: Map<string, { _rev: string; title?: string }> }).__store
	const plainFor = (eoa: string, phrase: string) => encodeInitRaw(init(eoa, phrase) as Record<string, unknown>)

	it('W1 the target changes after its check and before its write: the newer protected record (another wallet) is kept; the write is refused', async () => {
		seedInit({ mnemonicPhrase: PHRASE_BAD, profiles: [{ keyID: EOA_LOCAL, isPrimary: true }], beamio: {} })
		const newer = plainFor(EOA_OTHER, PHRASE_OTHER)
		g.__putHook = (d: { _id: string }) => {
			if (d._id === 'init') return
			storeOf().set(d._id, { _id: d._id, _rev: '2-other', title: newer } as never)
		}
		const result = await persistPageIdbMnemonic(init(EOA_NATIVE, PHRASE_NATIVE) as never, PHRASE_NATIVE, EOA_NATIVE)
		expect(result).toBe('target_changed')
		const kept = [...storeOf().entries()].filter(([id]) => id !== 'init' && id !== '_local/x').map(([, v]) => v.title)
		expect(kept).toContain(newer)
		expect(kept).not.toContain(undefined)
		expect(storeOf().get('init')?.title).toBe(plainFor(EOA_LOCAL, PHRASE_BAD))
	})

	it('W2 the target changes to a bad record of the same account: the write is refused and that record is kept', async () => {
		seedInit({ mnemonicPhrase: PHRASE_BAD, profiles: [{ keyID: EOA_LOCAL, isPrimary: true }], beamio: {} })
		const sameBad = plainFor(EOA_NATIVE, PHRASE_BAD)
		g.__putHook = (d: { _id: string }) => {
			if (d._id === 'init') return
			storeOf().set(d._id, { _id: d._id, _rev: '2-bad', title: sameBad } as never)
		}
		const result = await persistPageIdbMnemonic(init(EOA_NATIVE, PHRASE_NATIVE) as never, PHRASE_NATIVE, EOA_NATIVE)
		expect(result).not.toBe('verified')
		expect([...storeOf().values()].map((v) => v.title)).toContain(sameBad)
	})

	it('W3 new wallet, a different account group: the native phrase is written to its own document and reads back as that account', async () => {
		seedInit({ mnemonicPhrase: PHRASE_BAD, profiles: [{ keyID: EOA_LOCAL, isPrimary: true }], beamio: {} })
		const before = JSON.stringify(initRecord())
		const result = await persistPageIdbMnemonic(init(EOA_OTHER, PHRASE_OTHER) as never, PHRASE_OTHER, EOA_OTHER)
		expect(result).toBe('verified')
		expect(JSON.stringify(initRecord())).toBe(before)
		expect([...storeOf().values()].map((v) => v.title)).toContain(plainFor(EOA_OTHER, PHRASE_OTHER))
	})

	it('W4 same group: a bad record of the same account is refused (fail-closed); nothing is written to it', async () => {
		seedInit({ mnemonicPhrase: PHRASE_BAD, profiles: [{ keyID: EOA_NATIVE, isPrimary: true }], beamio: {} })
		const before = JSON.stringify(initRecord())
		const result = await persistPageIdbMnemonic(init(EOA_NATIVE, PHRASE_NATIVE) as never, PHRASE_NATIVE, EOA_NATIVE)
		expect(result).toBe('refused_invalid_existing')
		expect(JSON.stringify(initRecord())).toBe(before)
		expect(g.__pouchPuts).toEqual([])
	})

	it('W5 a failed write keeps the existing record byte-identical and reports the failure (no partial write)', async () => {
		seedInit({ mnemonicPhrase: PHRASE_BAD, profiles: [{ keyID: EOA_LOCAL, isPrimary: true }], beamio: {} })
		const before = JSON.stringify(initRecord())
		g.__putFailFor = 'wallet-init-' + EOA_OTHER
		const result = await persistPageIdbMnemonic(init(EOA_OTHER, PHRASE_OTHER) as never, PHRASE_OTHER, EOA_OTHER)
		expect(result).toBe('write_failed')
		expect(JSON.stringify(initRecord())).toBe(before)
		expect([...storeOf().values()].map((v) => v.title)).not.toContain(plainFor(EOA_OTHER, PHRASE_OTHER))
	})
})
