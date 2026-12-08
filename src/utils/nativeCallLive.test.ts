/**
 * The shell's "native call live" answers (contract C3, C4). The outer channel is the shell's own; only the inner `live` is read.
 */
import { installBeamioShellReceiver } from './beamioShellChannel'
import { nativeCallLiveFromAck, nativeCallLiveFromEvent, queryNativeCallLive } from './nativeCallLive'

type ShellGlobals = { CashTreesIOS?: unknown; BeamioShell?: unknown }
const host = window as unknown as ShellGlobals
let uninstall: (() => void) | null = null

afterEach(() => {
	uninstall?.()
	uninstall = null
	delete host.CashTreesIOS
	delete host.BeamioShell
})

describe('C3 live event', () => {
	it('the event carries live: true or false and reads as that value', () => {
		expect(nativeCallLiveFromEvent({ action: 'voiceV4NativeCallLive', live: true })).toBe(true)
		expect(nativeCallLiveFromEvent({ action: 'voiceV4NativeCallLive', live: false })).toBe(false)
	})

	it('a live value that is not a boolean, or another action, is not this event', () => {
		expect(nativeCallLiveFromEvent({ action: 'voiceV4NativeCallLive', live: 'yes' })).toBeNull()
		expect(nativeCallLiveFromEvent({ action: 'callEnded', live: true })).toBeNull()
		expect(nativeCallLiveFromEvent(null)).toBeNull()
	})
})

describe('C4 query answer', () => {
	it('ok with result.live true is a live call', () => {
		expect(nativeCallLiveFromAck({ ok: true, result: { live: true } })).toBe(true)
	})

	it('ok with live false, ok without a result, and a non-boolean live are not a live call', () => {
		expect(nativeCallLiveFromAck({ ok: true, result: { live: false } })).toBe(false)
		expect(nativeCallLiveFromAck({ ok: true })).toBe(false)
		expect(nativeCallLiveFromAck({ ok: true, result: { live: 'yes' } })).toBe(false)
	})

	it('a refusal, such as an old shell answering unknown_command, is no native call', () => {
		expect(nativeCallLiveFromAck({ ok: false, result: { live: true } })).toBe(false)
	})
})

describe('C4 query over the iOS and Android channels', () => {
	it('iOS: the cashtreesios answer {action, ok, result:{live}} is read', async () => {
		host.CashTreesIOS = {
			voiceV4NativeCallLiveQuery: jest.fn(() => {
				window.dispatchEvent(new CustomEvent('cashtreesios', {
					detail: { action: 'voiceV4NativeCallLiveQuery', ok: true, result: { live: true } },
				}))
			}),
		}
		await expect(queryNativeCallLive()).resolves.toBe(true)
	})

	it('iOS: a shell without the query answers capability_missing, which reads as no native call', async () => {
		host.CashTreesIOS = {}
		await expect(queryNativeCallLive()).resolves.toBe(false)
	})

	it('Android: the ack {type:"ack", reqId, ok, result:{live}} is read', async () => {
		const shell: { postMessage: (raw: string) => void; onmessage: ((ev: unknown) => void) | null } = {
			postMessage: (raw: string) => {
				const { reqId } = JSON.parse(raw) as { reqId: number }
				shell.onmessage?.({ data: JSON.stringify({ type: 'ack', reqId, ok: true, result: { live: true } }) })
			},
			onmessage: null,
		}
		host.BeamioShell = shell
		uninstall = installBeamioShellReceiver()
		await expect(queryNativeCallLive()).resolves.toBe(true)
	})

	it('Android: an old shell that answers unknown_command reads as no native call', async () => {
		const shell: { postMessage: (raw: string) => void; onmessage: ((ev: unknown) => void) | null } = {
			postMessage: (raw: string) => {
				const { reqId } = JSON.parse(raw) as { reqId: number }
				shell.onmessage?.({ data: JSON.stringify({ type: 'ack', reqId, ok: false, error: 'unknown_command' }) })
			},
			onmessage: null,
		}
		host.BeamioShell = shell
		uninstall = installBeamioShellReceiver()
		await expect(queryNativeCallLive()).resolves.toBe(false)
	})
})
