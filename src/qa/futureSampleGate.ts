import {
	QA_FUTURE_SAMPLE_TRACE,
	qaSampleCaseEpoch,
} from '../utils/qaFutureSampleTrace'
import { webSocketConstructorIsRefused } from '../utils/webSocketGuard'
import { createLazyStartFlow, type LazyStartResult } from './lazyStartFlow'
import { clearQaGateOwnership, qaFutureSampleDocumentAllowed } from './futureSamplePreflight'
import { mountFutureSampleKeyUi, type QaCaseKeyUi, type QaProfileRole } from './futureSampleKeyUi'

type GateState = 'READY' | 'BLOCKED' | 'STARTING' | 'UNKNOWN'

function ordinaryQaDocument(): boolean {
	try {
		const expected = process.env.REACT_APP_QA_FUTURE_SAMPLE_ORIGIN || ''
		const serviceWorker = Reflect.get(navigator, 'serviceWorker') as ServiceWorkerContainer | undefined
		// Check only for own injected bridge markers; never call native methods or inspect their values.
		let hasNativeBridgeMarker = false
		for (const marker of ['BeamioShell', 'CashTreesIOS', 'CashTreesAndroid', 'ReactNativeWebView']) {
			if (Object.prototype.hasOwnProperty.call(window, marker)) hasNativeBridgeMarker = true
		}
		return qaFutureSampleDocumentAllowed({
			qaEnabled: QA_FUTURE_SAMPLE_TRACE,
			webSocketRefused: webSocketConstructorIsRefused(),
			expectedOrigin: expected,
			href: window.location.href,
			isTop: window.top === window,
			hasLegacyRestoreStash: Object.prototype.hasOwnProperty.call(window, '__beamioLegacyRestoreLink'),
			hasServiceWorkerController: !!serviceWorker?.controller,
			hasNativeBridgeMarker,
		})
	} catch {
		return false
	}
}

function setStatus(node: HTMLElement, state: GateState): void {
	node.textContent = state
}

/** Vanilla DOM only: no React root, app/provider, SDK, database, Worker, service worker, or API imports. */
export function mountFutureSampleGate(): void {
	if (!QA_FUTURE_SAMPLE_TRACE || typeof document === 'undefined' || typeof window === 'undefined') return
	const root = document.getElementById('root')
	if (!root) return

	const approved = ordinaryQaDocument()
	if (!approved) {
		const blockedPanel = document.createElement('main')
		blockedPanel.setAttribute('aria-label', 'Future sample QA blocked')
		const blockedTitle = document.createElement('h1')
		blockedTitle.textContent = 'Future sample QA setup'
		const blockedStatus = document.createElement('p')
		setStatus(blockedStatus, 'BLOCKED')
		const disabledContinue = document.createElement('button')
		disabledContinue.type = 'button'
		disabledContinue.textContent = 'Continue to Beamio'
		disabledContinue.disabled = true
		blockedPanel.append(blockedTitle, blockedStatus, disabledContinue)
		root.replaceChildren(blockedPanel)
		return
	}
	const panel = document.createElement('main')
	panel.setAttribute('aria-label', 'Future sample QA setup')
	panel.style.cssText = 'min-height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;background:#000414;color:#fff;font:16px sans-serif;padding:24px;box-sizing:border-box'
	const title = document.createElement('h1')
	title.textContent = 'Future sample QA setup'
	const status = document.createElement('p')
	setStatus(status, 'BLOCKED')
	const continueButton = document.createElement('button')
	continueButton.type = 'button'
	continueButton.textContent = 'Continue to Beamio'
	continueButton.disabled = true
	const cancelButton = document.createElement('button')
	cancelButton.type = 'button'
	cancelButton.textContent = 'Cancel QA setup'
	const profilePrompt = document.createElement('p')
	profilePrompt.textContent = 'Declare which named isolated QA profile you are using. The page cannot verify browser profile identity.'
	const profileAButton = document.createElement('button')
	profileAButton.type = 'button'
	profileAButton.textContent = 'Declare Chrome QA temp (profile A)'
	const profileBButton = document.createElement('button')
	profileBButton.type = 'button'
	profileBButton.textContent = 'Declare Edge Guest (profile B)'
	const profileStatus = document.createElement('p')
	profileStatus.textContent = 'Profile: UNKNOWN'
	panel.append(title, status, profilePrompt, profileAButton, profileBButton, profileStatus, continueButton, cancelButton)
	let setupActive = true
	let started = false
	let businessOwnsRoot = false
	let caseCleared = false
	let qualificationTimer: number | undefined
	let keyUi: QaCaseKeyUi | undefined
	let ownerPermit: object | undefined
	let role: QaProfileRole = 'UNKNOWN'
	const qaOrigin = process.env.REACT_APP_QA_FUTURE_SAMPLE_ORIGIN || ''
	const candidateId = process.env.REACT_APP_QA_FUTURE_SAMPLE_CANDIDATE || ''
	const updateReady = (): void => {
		const ready = approved && ordinaryQaDocument() && role !== 'UNKNOWN' && keyUi?.isReady() === true
		continueButton.disabled = !ready
		if (!started) setStatus(status, ready ? 'READY' : 'BLOCKED')
	}
	root.replaceChildren(panel)

	const ownerDocument = document
	const ownerOrigin = window.location.origin
	let ownerEpoch = qaSampleCaseEpoch()
	const blocked = (): boolean => !setupActive || started || !ordinaryQaDocument() || document !== ownerDocument || window.location.origin !== ownerOrigin || ownerEpoch === undefined || qaSampleCaseEpoch() !== ownerEpoch || ownerPermit === undefined || !keyUi?.isPermitCurrent(ownerPermit)
	let flow: { proceed(): Promise<LazyStartResult>; cancel(): void } | undefined

	const clearCase = (): void => {
		if (caseCleared) return
		caseCleared = true
		setupActive = false
		ownerPermit = undefined
		if (qualificationTimer !== undefined) window.clearInterval(qualificationTimer)
		qualificationTimer = undefined
		window.removeEventListener('popstate', recheckDocument)
		window.removeEventListener('hashchange', recheckDocument)
		window.removeEventListener('pageshow', recheckDocument)
		try { navigator.serviceWorker?.removeEventListener('controllerchange', recheckDocument) } catch { /* no-op */ }
		clearQaGateOwnership(businessOwnsRoot, () => keyUi?.clear(), () => root.replaceChildren())
	}
	const recheckDocument = (): boolean => {
		if (!setupActive || ordinaryQaDocument()) return setupActive
		continueButton.disabled = true
		flow?.cancel()
		clearCase()
		if (!businessOwnsRoot) {
			const blockedPanel = document.createElement('main')
			blockedPanel.setAttribute('aria-label', 'Future sample QA blocked')
			const blockedTitle = document.createElement('h1')
			blockedTitle.textContent = 'Future sample QA setup'
			const blockedStatus = document.createElement('p')
			setStatus(blockedStatus, 'BLOCKED')
			blockedPanel.append(blockedTitle, blockedStatus)
			root.replaceChildren(blockedPanel)
		}
		return false
	}
	const onSetupPageHide = (): void => {
		window.removeEventListener('pagehide', onSetupPageHide)
		cancelButton.removeEventListener('click', cancelSetup)
		flow?.cancel()
		clearCase()
	}
	const onBusinessPageHide = (): void => clearCase()
	const cancelSetup = (): void => {
		window.removeEventListener('pagehide', onSetupPageHide)
		cancelButton.removeEventListener('click', cancelSetup)
		flow?.cancel()
		clearCase()
	}
	const createFlow = (): { proceed(): Promise<LazyStartResult>; cancel(): void } => createLazyStartFlow(
		() => import('./startExistingPwa'),
		() => !blocked(),
		(starter) => {
			// React's first render owns replacement of its root. Keep setup DOM until then; a partial
			// module-evaluation failure must also not let pagehide clear a root React may already own.
			businessOwnsRoot = true
			if (!starter.startExistingPwaOnce()) throw new Error('qa_start_already_consumed')
			started = true
			setupActive = false
			window.removeEventListener('pagehide', onSetupPageHide)
			cancelButton.removeEventListener('click', cancelSetup)
			window.addEventListener('pagehide', onBusinessPageHide, { once: true })
		},
	)
	flow = createFlow()
	const chooseProfile = (nextRole: 'A' | 'B'): void => {
		if (!setupActive || started) return
		if (!ordinaryQaDocument()) { recheckDocument(); return }
		if (role === nextRole) return
		flow?.cancel()
		ownerPermit = undefined
		keyUi?.clear()
		keyUi = undefined
		role = nextRole
		profileStatus.textContent = nextRole === 'A' ? 'Operator declared: Chrome QA temp (A)' : 'Operator declared: Edge Guest (B)'
		ownerEpoch = qaSampleCaseEpoch()
		flow = createFlow()
		keyUi = mountFutureSampleKeyUi(panel, {
			enabled: QA_FUTURE_SAMPLE_TRACE,
			origin: qaOrigin,
			candidateId,
			role,
			isDocumentAllowed: ordinaryQaDocument,
			onChange: updateReady,
			onInvalid: () => { recheckDocument() },
		})
		updateReady()
	}
	profileAButton.addEventListener('click', () => chooseProfile('A'))
	profileBButton.addEventListener('click', () => chooseProfile('B'))
	window.addEventListener('pagehide', onSetupPageHide, { once: true })
	window.addEventListener('popstate', recheckDocument)
	window.addEventListener('hashchange', recheckDocument)
	window.addEventListener('pageshow', recheckDocument)
	try { navigator.serviceWorker?.addEventListener('controllerchange', recheckDocument) } catch { /* no-op */ }
	qualificationTimer = window.setInterval(() => { recheckDocument() }, 500)
	cancelButton.addEventListener('click', cancelSetup, { once: true })
	continueButton.addEventListener('click', async () => {
		const permit = keyUi?.currentPermit()
		if (!ordinaryQaDocument() || permit === undefined || !keyUi?.isPermitCurrent(permit) || qaSampleCaseEpoch() === undefined) {
			setStatus(status, 'BLOCKED')
			continueButton.disabled = true
			return
		}
		ownerPermit = permit
		ownerEpoch = qaSampleCaseEpoch()
		continueButton.disabled = true
		setStatus(status, 'STARTING')
		const startFlow = flow
		const result = startFlow ? await startFlow.proceed() : 'blocked'
		if (result !== 'started' && setupActive) setStatus(status, 'UNKNOWN')
	}, { once: true })
}
