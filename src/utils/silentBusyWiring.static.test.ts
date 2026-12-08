/**
 * @jest-environment node
 */
/**
 * The page side of the silent-busy offer (contract I1, §2.3): the transport notes the mark, and App's offer pass records the line without
 * ringing, reporting it to the native shell, or remembering it for accept. Source pins, like callUpgradeTap.static.test.ts.
 */
import * as fs from 'fs'
import * as path from 'path'

const app = fs.readFileSync(path.join(__dirname, '../App.tsx'), 'utf8')
const bridge = fs.readFileSync(path.join(__dirname, '../services/chatWorkerBridge.ts'), 'utf8')

describe('I1 silent-busy offer wiring', () => {
	it('the bridge notes the mark on the message payload for this account', () => {
		const onMessage = bridge.indexOf("client.on('message', (env) => {")
		const note = bridge.indexOf('noteSilentBusyLine(env.line)')
		expect(onMessage).toBeGreaterThan(0)
		expect(note).toBeGreaterThan(onMessage)
		expect(bridge.slice(onMessage, note)).toMatch(/\.silentBusy === true\)/)
	})

	it('App records a silent busy offer and does not ring it: the branch comes before the ring, and no native report or remember happens inside it', () => {
		const silent = app.indexOf('if (!settledBefore && isSilentBusyLine(raw)) {')
		const busy = app.indexOf('} else if (busyHere) {', silent)
		const ring = app.indexOf('rememberIncomingVoiceOffer(signal)', silent)
		expect(silent).toBeGreaterThan(0)
		expect(busy).toBeGreaterThan(silent)
		expect(ring).toBeGreaterThan(busy)
		const block = app.slice(silent, busy)
		expect(block).toMatch(/markVoiceCallTerminal\(signal\.callId, signal\.sessionId\)/)
		expect(block).toMatch(/status: 'busy'/)
		expect(block).not.toMatch(/rememberIncomingVoiceOffer|reportNativeIncomingSystemCall|declineIncomingVoiceOffer/)
	})

	it('the marker reader is imported into App from the shared module', () => {
		expect(app).toMatch(/import \{ isSilentBusyLine \} from '@\/utils\/voiceSilentBusy'/)
	})
})
