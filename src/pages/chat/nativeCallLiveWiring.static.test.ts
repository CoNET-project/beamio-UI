/**
 * @jest-environment node
 */
/**
 * The chat page wiring of the native "call live" answers (contract C3, C4). The reads are in utils/nativeCallLive.test.ts and the button
 * rule in services/callButtonNativeLive.test.ts; this file pins where the page asks and listens. Source pins, like callUpgradeTap.static.test.ts.
 */
import * as fs from 'fs'
import * as path from 'path'

const chat = fs.readFileSync(path.join(__dirname, 'chat.tsx'), 'utf8')
const header = fs.readFileSync(path.join(__dirname, 'components/ChatHeaderIOS.tsx'), 'utf8')

describe('chat native call live wiring', () => {
	it('the live event is read before the callId guard and sets the state; it is not taken for a callId event', () => {
		const live = chat.indexOf('const liveNow = nativeCallLiveFromEvent(detail)')
		const guard = chat.indexOf('if (!detail?.action || (!detail.callId && !detail.sessionId)) return')
		expect(live).toBeGreaterThan(0)
		expect(guard).toBeGreaterThan(live)
		expect(chat.slice(live, guard)).toMatch(/if \(liveNow !== null\) \{\s*nativeLiveRef\.current = liveNow\s*setNativeCallLive\(liveNow\)\s*return\s*\}/)
	})

	it('the query runs at cold start (the first ask) and on every return to the foreground, and only inside the shell', () => {
		const effect = chat.indexOf('const [nativeCallLive, setNativeCallLive] = useState(false)')
		const block = chat.slice(effect, effect + 900)
		expect(block).toMatch(/if \(!isCashTreesNativeWebView\(\)\) return/)
		expect(block).toMatch(/ask\(\)\s*const onVisible/)
		expect(block).toMatch(/document\.addEventListener\('visibilitychange', onVisible\)/)
		expect(block).toMatch(/void queryNativeCallLive\(\)\.then\(\(live\) => \{\s*if \(active\) \{\s*nativeLiveRef\.current = live\s*setNativeCallLive\(live\)/)
	})

	it('the header gets the live flag, and the header passes it to the button view', () => {
		expect(chat).toMatch(/nativeCallLive=\{nativeCallLive\}/)
		expect(header).toMatch(/callButtonView\(\{ oldShell: !!oldShell, online, nativeWakeable, callBusy, nativeCallLive \}\)/)
	})
})
