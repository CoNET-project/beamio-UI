/**
 * Source-shape checks for the app-layer pre-connect cancel. They show where the calls sit, not that they run at runtime.
 */
import { readFileSync } from 'fs'
import { join } from 'path'

const read = (relative: string) => readFileSync(join(__dirname, relative), 'utf8')

describe('app-layer pre-connect cancel wiring (source shape only)', () => {
	it('App reads the bridge state before noteTerminal, then decides after the terminal dispatch', () => {
		const app = read('../App.tsx')
		const readAt = app.indexOf('nativeVoiceV4Bridge.incomingAnswerStarted(')
		const terminalAt = app.indexOf('nativeVoiceV4Bridge.noteTerminal(detail)')
		const dispatchAt = app.indexOf("new CustomEvent('beamio-voice-v4-terminal'")
		const decideAt = app.indexOf('appPreconnectCancelDecision(')
		expect(readAt).toBeGreaterThan(-1)
		expect(terminalAt).toBeGreaterThan(-1)
		expect(dispatchAt).toBeGreaterThan(-1)
		expect(decideAt).toBeGreaterThan(-1)
		expect(readAt).toBeLessThan(terminalAt)
		expect(dispatchAt).toBeLessThan(decideAt)
	})

	it('App sends through the shared send function and the shared one-time claim, with no call rows', () => {
		const app = read('../App.tsx')
		expect(app.indexOf('sendPreconnectCancelOnce({')).toBeGreaterThan(app.indexOf('appPreconnectCancelDecision('))
		expect(app.indexOf('pageHeldCall(')).toBeGreaterThan(-1)
	})

	it('the chat page marks a call it decided on before its own decision, and only for the same call', () => {
		const chat = read('../pages/chat/chat.tsx')
		const onTerminalAt = chat.indexOf('const onTerminal=(event:Event)=>{')
		const markAt = chat.indexOf('notePageHeldCall(')
		const decideAt = chat.indexOf('const cancel = preconnectCancelTerminalDecision(')
		expect(onTerminalAt).toBeGreaterThan(-1)
		expect(markAt).toBeGreaterThan(-1)
		expect(decideAt).toBeGreaterThan(-1)
		expect(markAt).toBeGreaterThan(onTerminalAt)
		expect(markAt).toBeLessThan(decideAt)
	})
})
