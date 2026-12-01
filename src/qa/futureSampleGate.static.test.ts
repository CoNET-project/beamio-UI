import fs from 'fs'
import path from 'path'
import { clearQaGateOwnership, qaFutureSampleDocumentAllowed, qaFutureSampleOriginAllowed, qaFutureSamplePathAllowed } from './futureSamplePreflight'

const root = path.resolve(__dirname, '../..')
const read = (name: string): string => fs.readFileSync(path.join(root, name), 'utf8')

describe('future-sample QA startup boundary', () => {
	it('selects a separate QA entry only for the explicit compile-time flag', () => {
		const craco = read('craco.config.js')
		expect(craco).toContain("if (process.env.REACT_APP_QA_FUTURE_SAMPLE_TRACE === 'true')")
		expect(craco).toContain("webpackConfig.entry = path.resolve(__dirname, 'src/index.futureSampleQA.ts')")
		const qaEntry = read('src/index.futureSampleQA.ts')
		expect(qaEntry.indexOf("import './utils/webSocketGuard'")).toBeLessThan(qaEntry.indexOf("import './utils/retiredHostGuardBoot'"))
		expect(qaEntry).not.toMatch(/from ['"].*(App|Provider|Daemon|Database|chatWorker|chat\.ts|sdk)/i)
	})

	it('keeps the original entry as the only QA-off bootstrap', () => {
		const craco = read('craco.config.js')
		const branch = craco.slice(craco.indexOf("if (process.env.REACT_APP_QA_FUTURE_SAMPLE_TRACE === 'true')"), craco.indexOf('webpackConfig.plugins ='))
		expect(branch).toContain('webpackConfig.entry =')
		expect(branch).not.toContain('else')
		expect(read('src/index.tsx')).toContain("import { probeWebSocketRefusal } from './utils/webSocketGuard'")
	})

	it('does not statically import the app from the inert lazy starter', () => {
		const starter = read('src/qa/startExistingPwa.ts')
		expect(starter).not.toMatch(/^\s*import\b/m)
		expect(starter).toContain('export function startExistingPwaOnce()')
		expect(starter).toContain("createOneShotStarter(() => require('../index'))")
		expect(starter).toContain('return startOriginalApplication()')
	})

	it('only requests the lazy starter from the explicit setup button handler', () => {
		const gate = read('src/qa/futureSampleGate.ts')
		expect(gate).toContain("continueButton.addEventListener('click'")
		expect(gate).toContain("() => import('./startExistingPwa')")
		expect(gate).toContain('await startFlow.proceed()')
		expect(gate.indexOf('await startFlow.proceed()')).toBeGreaterThan(gate.indexOf("continueButton.addEventListener('click'"))
		expect(gate).toContain('qaSampleCaseEpoch() !== ownerEpoch')
		expect(gate).toContain('window.addEventListener(\'pagehide\', onSetupPageHide')
		expect(gate).toContain('window.removeEventListener(\'pagehide\', onSetupPageHide)')
		expect(gate).toContain('window.addEventListener(\'pagehide\', onBusinessPageHide')
		expect(gate).toContain('window.location.href')
		expect(gate).toContain('webSocketConstructorIsRefused()')
		expect(gate).toContain('serviceWorker?.controller')
		const handoffStart = gate.indexOf('(starter) => {')
		const handoffEnd = gate.indexOf('\n\t\t},', handoffStart)
		expect(gate.slice(handoffStart, handoffEnd)).not.toContain('root.replaceChildren')
	})

	it('accepts only the exact configured HTTP loopback origin and /app path', () => {
		const allowed = 'http://127.0.0.1:55410'
		expect(qaFutureSampleOriginAllowed(allowed, allowed)).toBe(true)
		for (const invalid of ['', 'https://127.0.0.1:55410', 'http://localhost:55410', 'http://beamio.ca', 'http://127.0.0.1', 'http://qa@127.0.0.1:55410']) {
			expect(qaFutureSampleOriginAllowed(invalid, invalid)).toBe(false)
		}
		expect(qaFutureSampleOriginAllowed(allowed, 'http://127.0.0.1:55411')).toBe(false)
		expect(qaFutureSamplePathAllowed('/app')).toBe(true)
		expect(qaFutureSamplePathAllowed('/app/')).toBe(true)
		for (const invalidPath of ['/', '/app/chat', '/app?x=1', '/app/#/home']) expect(qaFutureSamplePathAllowed(invalidPath)).toBe(false)
	})

	it('fails closed on an unrefused WebSocket constructor and rejects URL userinfo', () => {
		const base = {
			qaEnabled: true,
			webSocketRefused: true,
			expectedOrigin: 'http://127.0.0.1:55410',
			href: 'http://127.0.0.1:55410/app/',
			isTop: true,
			hasLegacyRestoreStash: false,
			hasServiceWorkerController: false,
			hasNativeBridgeMarker: false,
		}
		expect(qaFutureSampleDocumentAllowed(base)).toBe(true)
		expect(qaFutureSampleDocumentAllowed({ ...base, webSocketRefused: false })).toBe(false)
		expect(qaFutureSampleDocumentAllowed({ ...base, href: 'http://fixture@127.0.0.1:55410/app/' })).toBe(false)
		expect(qaFutureSampleDocumentAllowed({ ...base, href: 'http://fixture:secret@127.0.0.1:55410/app/' })).toBe(false)
		for (const href of ['https://127.0.0.1:55410/app/', 'http://127.0.0.1/app/', 'http://localhost:55410/app/', 'http://127.0.0.1:55410/']) {
			expect(qaFutureSampleDocumentAllowed({ ...base, href })).toBe(false)
		}
	})

	it('does not clear a React-owned root on pagehide but always clears QA owner state', () => {
		const clearOwner = jest.fn()
		const clearRoot = jest.fn()
		clearQaGateOwnership(true, clearOwner, clearRoot)
		expect(clearOwner).toHaveBeenCalledTimes(1)
		expect(clearRoot).not.toHaveBeenCalled()
		clearQaGateOwnership(false, clearOwner, clearRoot)
		expect(clearOwner).toHaveBeenCalledTimes(2)
		expect(clearRoot).toHaveBeenCalledTimes(1)
	})

	it('pagehide and cancel clear the QA key owner; only setup owns removable root DOM', () => {
		const gate = read('src/qa/futureSampleGate.ts')
		const start = gate.indexOf('const clearCase = (): void =>')
		const end = gate.indexOf('\n\tconst onSetupPageHide', start)
		const clearCase = gate.slice(start, end)
		expect(clearCase).toContain('keyUi?.clear()')
		expect(clearCase).toContain('() => root.replaceChildren()')
		const setupHide = gate.slice(gate.indexOf('const onSetupPageHide'), gate.indexOf('const onBusinessPageHide'))
		expect(setupHide).toContain('flow?.cancel()')
		expect(setupHide).toContain('clearCase()')
		const businessHide = gate.slice(gate.indexOf('const onBusinessPageHide'), gate.indexOf('const cancelSetup'))
		expect(businessHide).toContain('clearCase()')
		expect(gate).toContain('clearQaGateOwnership(businessOwnsRoot')
	})

	it('gate Continue is controlled only by the QA key and pair readiness state', () => {
		const gate = read('src/qa/futureSampleGate.ts')
		expect(gate).toContain("role !== 'UNKNOWN' && keyUi?.isReady() === true")
		expect(gate).toContain('keyUi?.currentPermit()')
		expect(gate).toContain('keyUi?.isPermitCurrent(ownerPermit)')
		expect(gate).toContain('REACT_APP_QA_FUTURE_SAMPLE_CANDIDATE')
		expect(gate).not.toContain('REACT_APP_QA_FUTURE_SAMPLE_ROLE')
		expect(gate).toContain('Declare Chrome QA temp (profile A)')
		expect(gate).toContain('Declare Edge Guest (profile B)')
		expect(gate).toContain('The page cannot verify browser profile identity')
		expect(gate).toContain('origin: qaOrigin')
	})

	it('requires an operator-declared profile before mounting key controls and clears the old case on switch', () => {
		const gate = read('src/qa/futureSampleGate.ts')
		expect(gate.indexOf('if (!approved)')).toBeLessThan(gate.indexOf('const profileAButton'))
		expect(gate.indexOf('const chooseProfile')).toBeLessThan(gate.indexOf('mountFutureSampleKeyUi(panel'))
		const choose = gate.slice(gate.indexOf('const chooseProfile'), gate.indexOf("profileAButton.addEventListener('click'"))
		expect(choose).toContain('flow?.cancel()')
		expect(choose).toContain('ownerPermit = undefined')
		expect(choose).toContain('keyUi?.clear()')
		expect(choose).toContain('flow = createFlow()')
		expect(read('src/qa/futureSampleKeyUi.ts')).toContain('api.clearPairChallenge()')
		expect(read('src/qa/futureSampleKeyUi.ts')).toContain('api.clearCase()')
	})
})
