/**
 * @jest-environment node
 */
/**
 * The chat call button on an old shell: the prompt opens on the tap and the tap returns before any dial step; the standing banner is gone.
 * Source pins (the dial flow itself needs a device; see the device acceptance of this change).
 */
import * as fs from 'fs'
import * as path from 'path'

const chat = fs.readFileSync(path.join(__dirname, 'chat.tsx'), 'utf8')

describe('chat call button on an old shell', () => {
	const start = chat.indexOf('const startVoiceCall = useCallback(')
	const body = chat.slice(start, start + 20000)
	it('the tap decision is the first thing after the in-flight guard, before timing, prepare, audio and any bridge request', () => {
		const guard = body.indexOf("dialTapAction(getCallCapabilityState()) === 'prompt_upgrade'")
		expect(guard).toBeGreaterThan(0)
		for (const later of ['beginCallTiming(', "dispatchNativeSystemCallAction('prepareSystemCall'", 'armVoicePlayback()', 'getUserMedia', 'resolveTrustedRoute(', 'probeCallCapabilityNow(']) {
			expect(body.indexOf(later)).toBeGreaterThan(guard)
		}
		const block = body.slice(guard, guard + 200)
		expect(block).toMatch(/setShowCallUpgrade\(true\)\s*return/)
	})
	it('the standing banner for an old shell is removed; the dialog is mounted and nothing opens a link by itself', () => {
		expect(chat).not.toMatch(/callCapState === 'old_shell' \? \(/)
		expect(chat).not.toMatch(/<span>\{tu\('call\.upgrade\.chat'\)\}<\/span>/)
		expect(chat).toMatch(/\{showCallUpgrade \? <CallUpgradeDialog onClose=\{\(\) => setShowCallUpgrade\(false\)\} \/> : null\}/)
		const dialog = fs.readFileSync(path.join(__dirname, '../../components/CallUpgradeDialog.tsx'), 'utf8')
		expect(dialog.match(/openExternalUrl\(/g)).toHaveLength(1)
		expect(dialog).toMatch(/onClick=\{\(\) => openExternalUrl\(l\.url\)\}/)
		expect(dialog).not.toMatch(/useEffect|window\.open|location\./)
	})
	it('the answer path keeps its own capability gate before creating the controller', () => {
		const answer = chat.slice(chat.indexOf('const acceptVoiceCall ='), chat.indexOf('const rejectVoiceCall ='))
		const probe = answer.indexOf('const answerCapability = await probeCallCapabilityNow()')
		const gate = answer.indexOf('if (!callAllowed(answerCapability))')
		expect(probe).toBeGreaterThan(0)
		expect(gate).toBeGreaterThan(probe)
		// S2: upgrade gate uses failAccept so Accept chrome returns to idle with a visible alert.
		expect(answer.slice(gate, answer.indexOf('createVoiceCallController'))).toMatch(/failAccept\(tu\('call\.upgrade\.incoming'\)\)[\s\S]*?return/)
	})
	it('the header gets the old-shell state, so the button stays tappable offline; the tap path is the guarded one', () => {
		expect(chat).toMatch(/oldShell=\{callCapState === 'old_shell'\}/)
		const header = fs.readFileSync(path.join(__dirname, 'components/ChatHeaderIOS.tsx'), 'utf8')
		expect(header).toMatch(/callButtonView\(\{ oldShell: !!oldShell, online, nativeWakeable, callBusy, nativeCallLive \}\)/)
		expect(header).toMatch(/disabled=\{view\.disabled\}/)
		expect(header).not.toMatch(/disabled=\{!canPlaceCall/)
	})
})
