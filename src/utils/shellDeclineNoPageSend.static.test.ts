/**
 * Static pins for the shell decline and timeout handler (Chat call protocol §5A and the native reject rule). The shell's native
 * sender answers the peer for a callee's decline or timeout, so the page only records the call row. Each pin is a source-text
 * match: removing a pin's text turns this file red, and adding a page send into the handler turns it red too. A pin proves the
 * text is present, not that it runs; the runtime checks sit in the module tests for the send rules.
 */
import * as fs from 'fs'
import * as path from 'path'

const app = fs.readFileSync(path.join(__dirname, '../App.tsx'), 'utf8')
const chat = fs.readFileSync(path.join(__dirname, '../pages/chat/chat.tsx'), 'utf8')
const controller = fs.readFileSync(path.join(__dirname, '../services/voiceCallController.ts'), 'utf8')

const HANDLER_START = 'const onNativeDecline = (event: Event) => {'
const HANDLER_END = "window.addEventListener('cashtreesandroid', onNativeDecline)"

function shellDeclineHandler(): string {
	const start = app.indexOf(HANDLER_START)
	const end = app.indexOf(HANDLER_END)
	expect(start).toBeGreaterThan(-1)
	expect(end).toBeGreaterThan(start)
	return app.slice(start, end)
}

describe('shell decline and timeout: the page records the call row and sends nothing', () => {
	test('the shell handler does not send: no protected control, no controller end, no peer resolve or decline', () => {
		const handler = shellDeclineHandler()
		for (const banned of ['sendProtectedControl', 'timeoutIncomingVoiceOffer', 'declineIncomingVoiceOffer', 'resolvePeerVoiceMaterialAsync', 'controller.end', 'tryNotifyPeer']) {
			expect(handler).not.toContain(banned)
		}
	})

	test('the shell handler keeps no retry: no timer, no retry counter', () => {
		const handler = shellDeclineHandler()
		for (const banned of ['retryTimer', 'setTimeout', 'attempts']) {
			expect(handler).not.toContain(banned)
		}
	})

	test('the shell handler keeps the call-row record write', () => {
		const handler = shellDeclineHandler()
		expect(handler).toContain('replacePhoneCallInRows(rows, merged)')
		expect(handler).toContain('void storeSystemData()')
	})

	test('the browser decline path still sends: the page-side decline and the browser timeouts are unchanged', () => {
		expect(app).toContain('const declineBrowserIncomingVoiceOffer = useCallback(async (offer: VoiceCallSignal')
		expect(app).toContain('await declineIncomingVoiceOffer({')
		expect(chat).toContain('await timeoutIncomingVoiceOffer({')
	})

	test('the shell interception in the controller still stops the page from sending a protected control', () => {
		expect(controller).toContain('const sendProtectedControl = async (offer: VoiceCallSignal, type: V4Control[\'type\'], reason?: V4Control[\'reason\']): Promise<boolean> => {')
		expect(controller).toContain('if (!V4_RELAY_INTEROP_READY || isCashTreesNativeWebView() || !offerV4SchemaOk(offer)')
	})
})
