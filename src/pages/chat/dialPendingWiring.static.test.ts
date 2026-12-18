/**
 * The chat call button's pending state while a dial is being placed. Source pins on chat.tsx, like dialReserveWiring.static.test.ts.
 * The first valid tap sets the pending token synchronously before the prepare request and any await. Inside the shell the page's
 * call state is not changed (no in-page call window). The token clears only on: the call page takes over, a failure, a cancel.
 */
/**
 * @jest-environment node
 */
import * as fs from 'fs'
import * as path from 'path'

const chat = fs.readFileSync(path.join(__dirname, 'chat.tsx'), 'utf8')

function body(start: string, end: string): string {
	const from = chat.indexOf(start)
	const to = chat.indexOf(end, from + start.length)
	expect(from).toBeGreaterThan(0)
	expect(to).toBeGreaterThan(from)
	return chat.slice(from, to)
}

const START = 'const startVoiceCall = useCallback(async (event?: { timeStamp?: number }) => {'
const FIRST_AWAIT = 'const trust = await resolveTrustedRoute(chatData, lookupRecipientRecord)'

describe('chat call button pending state', () => {
	it('Pending token order: the pending token is set after the pre-checks and beginCall, and before the prepare request', () => {
		const pending = chat.indexOf('setDialPendingToken(startToken)')
		expect(pending).toBeGreaterThan(0)
		expect(pending).toBeGreaterThan(chat.indexOf('if (!beginCall()) return'))
		expect(pending).toBeLessThan(chat.indexOf("dispatchNativeSystemCallAction('prepareSystemCall'"))
	})

	it('Guard and token order: the guard ref is set and the token is created before the prepare dispatch and before any await', () => {
		const head = body(START, FIRST_AWAIT)
		const ref = head.indexOf('voiceCallStartingRef.current = true')
		const token = head.indexOf('const startToken = ++voiceStartTokenRef.current')
		const dispatch = head.indexOf("dispatchNativeSystemCallAction('prepareSystemCall'")
		expect(ref).toBeGreaterThan(0)
		expect(token).toBeGreaterThan(0)
		expect(dispatch).toBeGreaterThan(0)
		expect(ref).toBeLessThan(dispatch)
		expect(token).toBeLessThan(dispatch)
		const code = head.split('\n').filter((line) => !/^\s*\/\//.test(line)).join('\n')
		expect(code).not.toMatch(/\bawait\b/)
	})

	it('Shell page state: inside the shell the pending token does not change the page call state (no in-page call window before the reply)', () => {
		const head = body(START, "dispatchNativeSystemCallAction('prepareSystemCall'")
		expect(head).not.toMatch(/setVoiceCallState\(/)
		expect(head).not.toMatch(/applyDialState\(\)/)
	})

	it('Call button state: the call button is busy and loading while the pending token is set', () => {
		expect(chat).toMatch(/callBusy=\{voiceCallState === 'outgoing' \|\| callCapState === 'loading' \|\| dialPendingToken !== null\}/)
		expect(chat).toMatch(/callLoading=\{\(voiceCallConnecting && voiceCallState === 'outgoing'\) \|\| callCapState === 'loading' \|\| dialPendingToken !== null\}/)
		expect(chat).toMatch(/const \[dialPendingToken, setDialPendingToken\] = useState<number \| null>\(null\)/)
	})

	it('Failure paths: a failure (refusal, timeout, route or offer failure) clears the pending token only when it matches this dial', () => {
		const fail = body('const failDial = (message: string) => {', 'const applyDialState = () => {')
		expect(fail).toMatch(/setDialPendingToken\(\(current\) => \(current === startToken \? null : current\)\)/)
	})

	it('Call page takeover: the call page takes over (startSystemCall dispatched) and clears the token for this dial only', () => {
		const takeover = chat.indexOf("dispatchNativeSystemCallAction('startSystemCall'")
		expect(takeover).toBeGreaterThan(0)
		const after = chat.slice(takeover, takeover + 800)
		expect(after).toMatch(/setDialPendingToken\(\(current\) => \(current === startToken \? null : current\)\)/)
	})

	it('Finally clears token: the finally clears the token only when it still matches this dial (a late callback never clears a newer dial)', () => {
		const fin = body('} finally {\n\t\t\t// Any exit without startSystemCall', '}, [allNodes')
		expect(fin).toMatch(/setDialPendingToken\(\(current\) => \(current === startToken \? null : current\)\)/)
		expect(fin).toMatch(/if \(!cancelledWhileStarting\(\)\) voiceCallStartingRef\.current = false/)
	})

	it('Cancel paths: every cancel path (stop, detach, end, accept) clears the pending token', () => {
		const count = chat.split('setDialPendingToken(null)').length - 1
		expect(count).toBeGreaterThanOrEqual(4)
		expect(body('const stopVoiceDevices = useCallback(', '}, [')).toMatch(/setDialPendingToken\(null\)/)
		expect(body('const detachLocalVoiceCall = useCallback(() => {', '}, [')).toMatch(/setDialPendingToken\(null\)/)
		expect(body('const endVoiceCall = useCallback(async (', '}, [')).toMatch(/setDialPendingToken\(null\)/)
		expect(body('const acceptVoiceCall = useCallback(async (', '}, [')).toMatch(/setDialPendingToken\(null\)/)
	})
})
