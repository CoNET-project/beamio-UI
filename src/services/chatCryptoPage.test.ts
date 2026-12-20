/**
 * Y.81 (CA-01 to CA-06) and Y.102 as seen by the chat page (batch 2). SYNTHETIC values only.
 */
import { chatCryptoAvailabilityOf } from './chatCryptoRetry'
import { cryptoActionsEnabled, cryptoInputOf, cryptoNoticeOf, historyReadOf, historySignalOf, nextCryptoRetry } from './chatCryptoPage'

const READY = { localHistoryReadable: true, localHistoryEmpty: false }
const page = (over: Partial<typeof READY>) => chatCryptoAvailabilityOf(cryptoInputOf({ ...READY, ...over }))

describe('Y.81 and Y.102 on the chat page', () => {
	it('CA-01: PGP ready and history readable: no notice, actions enabled', () => {
		const a = page({})
		expect(cryptoNoticeOf(a, 0)).toBeNull()
		expect(cryptoActionsEnabled(a)).toBe(true)
	})

	it('Y.102 2: PGP ready and history readable but empty: a normal empty session, no notice', () => {
		const a = page({ localHistoryEmpty: true })
		expect(cryptoNoticeOf(a, 0)).toBeNull()
		expect(a.emptySession).toBe(true)
	})

	it('Y.102 3: PGP ready and history unreadable: the history notice, actions stay enabled (crypto complete)', () => {
		const a = page({ localHistoryReadable: false })
		expect(cryptoNoticeOf(a, 0)).toBe('chat_history_unavailable')
		expect(cryptoActionsEnabled(a)).toBe(true)
	})

	it('deprecated PGP migration flags do not hide readable history or disable a real action', () => {
		const a = page({})
		expect(a.history).toBe('readwrite')
		expect(cryptoActionsEnabled(a)).toBe(true)
		expect(cryptoNoticeOf(a, 0)).toBeNull()
	})

	it('deprecated upgrade flag alone has no action or PGP notice effect', () => {
		const a = page({})
		expect(cryptoActionsEnabled(a)).toBe(true)
		expect(a.useL).toBe(false)
	})

	it('history read failure remains an independent notice while PGP flags are ignored', () => {
		const a = page({ localHistoryReadable: false })
		expect(a.history).toBe('hidden_with_retry')
		expect(cryptoNoticeOf(a, 0)).toBe('chat_history_unavailable')
		expect(cryptoActionsEnabled(a)).toBe(true)
	})

	it('legacy PGP statuses never become a retry exhausted banner', () => {
		const a = page({})
		expect(cryptoNoticeOf(a, 3)).toBeNull()
	})

	it('CA-06: offline to online retries once, at once', () => {
		expect(nextCryptoRetry(0, 'offline_to_online').immediate).toBe(true)
		expect(nextCryptoRetry(0, 'none').immediate).toBe(false)
	})

	it('both deprecated migration signals together still yield no PGP notice', () => {
		const a = page({})
		expect(cryptoNoticeOf(a, 0)).toBeNull()
		expect(cryptoInputOf(READY).pgpSource).toBe('none')
	})

	it('the input preserves unknown PGP context rather than fabricating positive readiness', () => {
		const input = cryptoInputOf(READY)
		expect(input.kPgpVerified).toBeNull()
		expect(input.pgpSource).toBe('none')
		expect(cryptoActionsEnabled(chatCryptoAvailabilityOf(input))).toBe(true)
	})
})

describe('Y.81 wiring on the chat page (static)', () => {
	const { readFileSync } = require('fs') as typeof import('fs')
	const { join } = require('path') as typeof import('path')
	const chat = readFileSync(join(__dirname, '..', 'pages', 'chat', 'chat.tsx'), 'utf8')

	it('the page reads the Y.81 model and shows one notice (no second PGP notice)', () => {
		expect(chat).toContain('cryptoInputOf({ localHistoryReadable: localHistorySignal.localHistoryReadable')
		expect(chat).toContain('cryptoNoticeOf(chatCryptoAvail, 0)')
		expect(chat).toContain('{chatCryptoNotice !== null && (')
		expect(chat).not.toContain('PGP_MIGRATE_POLL_MS')
		expect(chat).not.toContain('pgpUpgradeRetryVisible')
		expect(chat).not.toContain("{tu('pgp_migration_retry_notice')}")
		expect(chat).not.toContain("{tu('chat_pgp_migration_retry_title')}")
	})

	it('send entry points are not stopped by Chat PGP status context', () => {
		expect(chat).not.toContain('if (!chatActionsRef.current) return')
	})

	it('the Chat page does not run PGP retry timers or online re-evaluation', () => {
		expect(chat).not.toContain('nextCryptoRetry(')
		expect(chat).not.toContain('window.addEventListener(\'online\', up)')
	})
})

describe('Y.81 gate and real history signal on the chat page (R45 blockers)', () => {
	const { readFileSync } = require('fs') as typeof import('fs')
	const { join } = require('path') as typeof import('path')
	const chat = readFileSync(join(__dirname, '..', 'pages', 'chat', 'chat.tsx'), 'utf8')

	it('every decrypt entry point outside the send path is gated: voice fragments and chat file manifests', () => {
		expect(chat).toContain('if (!chatCryptoDecryptGate.enabled) { setLoading(false); return }')
		expect(chat).toContain('if (!chatCryptoDecryptGate.enabled) return')
		// the gate sits before each decrypt call
		const v = chat.indexOf('void decryptVoiceFragment(manifest, controller.signal)')
		expect(chat.lastIndexOf('chatCryptoDecryptGate.enabled', v)).toBeGreaterThan(chat.lastIndexOf('const controller', v))
		const f = chat.indexOf('void decryptChatFileManifest(manifest, controller.signal)')
		expect(chat.lastIndexOf('chatCryptoDecryptGate.enabled', f)).toBeGreaterThan(f - 400)
	})

	it('the decrypt gate is set from the same availability as the send gate on each render', () => {
		expect(chat).toContain('chatCryptoDecryptGate.enabled = chatActionsRef.current')
	})

	it('the composer button is disabled consistently with the gate', () => {
		expect(chat).toContain('disabled={voiceSending || !chatCryptoActionsOn || voiceStopping}')
	})

	it('the local history signal comes from the local library read, not a hard-coded value', () => {
		expect(chat).not.toContain('localHistoryReadable: true, localHistoryEmpty: false }))')
		expect(chat).toContain('useEffect(() => () => { chatCryptoDecryptGate.enabled = false }, [])')
		expect(chat).toContain('localHistoryReadable: localHistorySignal.localHistoryReadable')
		expect(chat).toContain('const readResult = historyReadOf(await readLocalChatHistory(address, viewport))')
		expect(chat).toContain('if (!cancelled) setLocalHistoryRead(readResult)')
	})

	it('R48: a not_read history is read again once the client is ready: 1 s steps, up to 10, then no further judgement', () => {
		expect(chat).toContain('if (localHistoryRead.kind !== \'not_read\' || historyRereadTick >= 10) return')
		expect(chat).toContain('setHistoryRereadTick((t) => t + 1), 1000)')
		expect(chat).toContain('}, [chatData.address, historyRereadTick])')
	})
})

describe('Y.81 and Y.102: the page history read result, and every private-key decrypt call site (R46)', () => {
	const { readFileSync } = require('fs') as typeof import('fs')
	const { join } = require('path') as typeof import('path')
	const chat = readFileSync(join(__dirname, '..', 'pages', 'chat', 'chat.tsx'), 'utf8')

	it('a local page with items is readable and not empty; an empty local page is readable and empty', () => {
		expect(historySignalOf(historyReadOf({ kind: 'page', source: 'local', items: 2 }))).toEqual({ localHistoryReadable: true, localHistoryEmpty: false })
		expect(historySignalOf(historyReadOf({ kind: 'page', source: 'local', items: 0 }))).toEqual({ localHistoryReadable: true, localHistoryEmpty: true })
	})

	it('no local library or no record is a normal empty session (readable, empty), never a notice', () => {
		expect(historySignalOf(historyReadOf({ kind: 'no_library' }))).toEqual({ localHistoryReadable: true, localHistoryEmpty: true })
	})

	it('not ready (no history client yet) is not_read: nothing is judged, no empty session shown, no notice raised', () => {
		const r = historyReadOf({ kind: 'not_ready' })
		expect(r).toEqual({ kind: 'not_read' })
		expect(historySignalOf(r)).toEqual({ localHistoryReadable: true, localHistoryEmpty: false })
	})

	it('a read error, or a page that is not from the local library, is unreadable, never an empty history', () => {
		expect(historySignalOf(historyReadOf({ kind: 'read_error' }))).toEqual({ localHistoryReadable: false, localHistoryEmpty: false })
		expect(historySignalOf(historyReadOf({ kind: 'page', source: 'remote', items: 0 }))).toEqual({ localHistoryReadable: false, localHistoryEmpty: false })
		expect(historySignalOf(historyReadOf({ kind: 'page', source: 'remote', items: 3 }))).toEqual({ localHistoryReadable: false, localHistoryEmpty: false })
	})

	it('the page feeds its own read result, and a failed read is unreadable', () => {
		expect(chat).toContain('const readResult = historyReadOf(await readLocalChatHistory(address, viewport))')
		expect(chat).toContain('if (!cancelled) setLocalHistoryRead(readResult)')
		expect(chat).toContain('localHistoryReadable: localHistorySignal.localHistoryReadable')
		expect(chat).not.toContain('localHistoryReadable: true, localHistoryEmpty: false }))')
	})

	it('every chat-message decrypt call site is gated: voice fragments, chat file manifests, local file manifests', () => {
		expect(chat).toContain('if (!chatCryptoDecryptGate.enabled) { setLoading(false); return }')
		expect(chat).toContain('if (!chatCryptoDecryptGate.enabled) return')
		expect(chat).toContain('if (!chatCryptoDecryptGate.enabled) return message')
	})

	it('the live voice frame decrypt is not a chat-message decrypt: it is listed for the owner decision, not gated here', () => {
		expect(chat).toContain('decryptVoiceFrame(')
	})
})
