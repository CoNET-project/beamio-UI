import {
	qaSampleCaseEpoch,
	qaSampleClear,
	qaSampleClearPairChallenge,
	qaSampleCreatePairChallenge,
	qaSampleImportCaseKeyBytes,
	qaSampleVerifyPairChallenge,
	type QaSampleKeyImport,
	type QaSamplePairVerdict,
} from '../utils/qaFutureSampleTrace'
import { qaFutureSampleOriginAllowed } from './futureSamplePreflight'

export type QaProfileRole = 'A' | 'B' | 'UNKNOWN'
export type QaPairState = 'UNKNOWN' | 'WAITING' | QaSamplePairVerdict

export type QaCaseKeyApi = Readonly<{
	importKeyBytes(bytes: Uint8Array): Promise<QaSampleKeyImport>
	caseEpoch(): number | undefined
	createChallenge(candidateId: string, origin: string): Promise<string | null>
	verifyChallenge(candidateId: string, origin: string, challenge: string): Promise<QaSamplePairVerdict>
	clearPairChallenge(): void
	clearCase(): void
}>

export type QaCaseKeyUiOptions = Readonly<{
	enabled: boolean
	origin: string
	candidateId: string
	role: QaProfileRole
	isDocumentAllowed(): boolean
	onChange?: () => void
	onInvalid?(): void
}>

export type QaCaseKeyUi = Readonly<{
	isReady(): boolean
	currentPermit(): object | undefined
	isPermitCurrent(permit: object): boolean
	clear(): void
}>

const PAIR_TTL_MS = 120_000
const KEY_INPUT_LABEL = 'One-time QA key (64 hex characters)'
const CHALLENGE_INPUT_LABEL = 'One-time pairing challenge'
const validCandidate = (candidateId: string): boolean => /^[a-zA-Z0-9._:-]{1,80}$/.test(candidateId)

const defaultApi: QaCaseKeyApi = Object.freeze({
	importKeyBytes: qaSampleImportCaseKeyBytes,
	caseEpoch: qaSampleCaseEpoch,
	createChallenge: qaSampleCreatePairChallenge,
	verifyChallenge: qaSampleVerifyPairChallenge,
	clearPairChallenge: qaSampleClearPairChallenge,
	clearCase: qaSampleClear,
})

function hexToBytes(hex: string): Uint8Array | undefined {
	if (!/^[0-9a-fA-F]{64}$/.test(hex)) return undefined
	const bytes = new Uint8Array(32)
	for (let i = 0; i < bytes.length; i += 1) bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)
	return bytes
}

function bytesToHex(bytes: Uint8Array): string {
	return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function scrubInput(input: HTMLInputElement): void {
	input.value = ''
	input.type = 'password'
}

function configureSensitiveInput(input: HTMLInputElement, label: string): void {
	input.type = 'password'
	input.setAttribute('aria-label', label)
	input.setAttribute('autocomplete', 'off')
	input.setAttribute('autocapitalize', 'off')
	input.setAttribute('autocorrect', 'off')
	input.setAttribute('spellcheck', 'false')
	input.setAttribute('data-lpignore', 'true')
	input.setAttribute('data-1p-ignore', 'true')
	input.maxLength = 128
	input.name = ''
	input.formNoValidate = true
}

/** QA-only vanilla DOM input. Secret material is never placed in React state or any persistent/API surface. */
export function mountFutureSampleKeyUi(
	container: HTMLElement,
	options: QaCaseKeyUiOptions,
	api: QaCaseKeyApi = defaultApi,
): QaCaseKeyUi {
	if (!options.enabled || typeof document === 'undefined' || typeof window === 'undefined') {
		return Object.freeze({ isReady: () => false, currentPermit: () => undefined, isPermitCurrent: () => false, clear: () => undefined })
	}
	try {
		if (!options.isDocumentAllowed()) return Object.freeze({ isReady: () => false, currentPermit: () => undefined, isPermitCurrent: () => false, clear: () => undefined })
	} catch {
		return Object.freeze({ isReady: () => false, currentPermit: () => undefined, isPermitCurrent: () => false, clear: () => undefined })
	}

	const validScope = validCandidate(options.candidateId) && qaFutureSampleOriginAllowed(options.origin, options.origin)
	const roleIsValid = options.role === 'A' || options.role === 'B'
	const section = document.createElement('section')
	section.setAttribute('aria-label', 'Temporary QA case key setup')
	const originLine = document.createElement('p')
	originLine.textContent = `QA origin: ${validScope ? options.origin : 'UNKNOWN'}`
	const candidateLine = document.createElement('p')
	candidateLine.textContent = `Candidate: ${validCandidate(options.candidateId) ? options.candidateId : 'UNKNOWN'}`
	const roleLine = document.createElement('p')
	roleLine.textContent = `Profile role: ${roleIsValid ? options.role : 'UNKNOWN'}`
	const riskLine = document.createElement('p')
	riskLine.textContent = 'Use only a one-time QA key. Browser/OS memory cannot be physically erased; do not save, record, or share the key.'
	const keyLabel = document.createElement('label')
	keyLabel.textContent = KEY_INPUT_LABEL
	const keyInput = document.createElement('input')
	configureSensitiveInput(keyInput, KEY_INPUT_LABEL)
	keyInput.inputMode = 'text'
	keyInput.readOnly = options.role === 'A'
	keyLabel.appendChild(keyInput)
	const generateButton = document.createElement('button')
	generateButton.type = 'button'
	generateButton.textContent = 'Generate one-time key (profile A)'
	generateButton.disabled = !validScope || options.role !== 'A'
	const revealButton = document.createElement('button')
	revealButton.type = 'button'
	revealButton.textContent = 'Reveal key for 30 seconds'
	revealButton.disabled = true
	const importButton = document.createElement('button')
	importButton.type = 'button'
	importButton.textContent = 'Import key'
	importButton.disabled = !validScope || !roleIsValid
	const keyStatus = document.createElement('p')
	keyStatus.textContent = 'UNKNOWN'
	const challengeButton = document.createElement('button')
	challengeButton.type = 'button'
	challengeButton.textContent = 'Create one-time challenge (profile A)'
	challengeButton.disabled = true
	const challengeOutput = document.createElement('code')
	challengeOutput.setAttribute('aria-label', 'Temporary one-time challenge')
	const confirmMatchButton = document.createElement('button')
	confirmMatchButton.type = 'button'
	confirmMatchButton.textContent = 'B displays MATCH; confirm here (profile A)'
	confirmMatchButton.disabled = true
	const challengeLabel = document.createElement('label')
	challengeLabel.textContent = CHALLENGE_INPUT_LABEL
	const challengeInput = document.createElement('input')
	configureSensitiveInput(challengeInput, CHALLENGE_INPUT_LABEL)
	challengeInput.inputMode = 'text'
	challengeInput.readOnly = options.role !== 'B'
	const verifyButton = document.createElement('button')
	verifyButton.type = 'button'
	verifyButton.textContent = 'Verify one-time challenge (profile B)'
	verifyButton.disabled = true
	const pairStatusNode = document.createElement('p')
	pairStatusNode.textContent = 'UNKNOWN'
	const clearButton = document.createElement('button')
	clearButton.type = 'button'
	clearButton.textContent = 'Clear current QA case'
	challengeLabel.appendChild(challengeInput)
	section.append(originLine, candidateLine, roleLine, riskLine, keyLabel, generateButton, revealButton, importButton, keyStatus,
		challengeButton, challengeOutput, confirmMatchButton, challengeLabel, verifyButton, pairStatusNode, clearButton)
	container.appendChild(section)

	let keyReady = false
	let pairState: QaPairState = 'UNKNOWN'
	let importing = false
	let creatingChallenge = false
	let verifyingChallenge = false
	let challengeActive = false
	let destroyed = false
	let uiEpoch = 0
	let permitRevision = 0
	let activePermit: Readonly<{ revision: number; caseEpoch: number }> | undefined
	let revealTimer: number | undefined
	let generatedKeyTimer: number | undefined
	let challengeTimer: number | undefined
	let qualificationTimer: number | undefined
	let challengeExpiresAt = 0
	let invalidationNotified = false

	function clear(): void {
		if (destroyed) return
		destroyed = true
		uiEpoch += 1
		revokePermit()
		if (qualificationTimer !== undefined) window.clearInterval(qualificationTimer)
		qualificationTimer = undefined
		clearRevealTimer()
		if (generatedKeyTimer !== undefined) window.clearTimeout(generatedKeyTimer)
		generatedKeyTimer = undefined
		clearChallenge()
		try { api.clearCase() } catch { /* best effort */ }
		keyReady = false
		pairState = 'UNKNOWN'
		importing = false
		creatingChallenge = false
		verifyingChallenge = false
		scrubInput(keyInput)
		challengeInput.value = ''
		challengeOutput.textContent = ''
		section.remove()
		notify()
	}
	const documentAllowed = (): boolean => {
		try { return options.isDocumentAllowed() } catch { return false }
	}
	const requireCurrentDocument = (): boolean => {
		if (destroyed) return false
		if (documentAllowed()) return true
		clear()
		if (!invalidationNotified) {
			invalidationNotified = true
			try { options.onInvalid?.() } catch { /* invalid QA document remains blocked */ }
		}
		return false
	}

	const isReady = (): boolean => {
		try { return !destroyed && validScope && roleIsValid && requireCurrentDocument() && keyReady && pairState === 'MATCH' && api.caseEpoch() !== undefined }
		catch { return false }
	}
	const revokePermit = (): void => { permitRevision += 1; activePermit = undefined }
	const currentPermit = (): object | undefined => {
		if (!isReady()) { revokePermit(); return undefined }
		const epoch = liveCaseEpoch()
		if (epoch === undefined || activePermit?.caseEpoch !== epoch) { revokePermit(); return undefined }
		return activePermit
	}
	const isPermitCurrent = (permit: object): boolean => currentPermit() === permit
	const grantPermit = (): void => {
		const epoch = liveCaseEpoch()
		if (!keyReady || pairState !== 'MATCH' || epoch === undefined || !requireCurrentDocument()) { revokePermit(); return }
		permitRevision += 1
		activePermit = Object.freeze({ revision: permitRevision, caseEpoch: epoch })
	}
	const notify = (): void => { try { options.onChange?.() } catch { /* QA presentation cannot affect application behavior */ } }
	const update = (): void => {
		keyStatus.textContent = keyReady ? 'READY' : 'UNKNOWN'
		pairStatusNode.textContent = pairState
		// Read-only is a usability guard only; input handlers below also invalidate pending work.
		keyInput.readOnly = options.role === 'A' || importing
		challengeInput.readOnly = options.role !== 'B' || verifyingChallenge
		challengeButton.disabled = !validScope || options.role !== 'A' || !keyReady || destroyed || challengeActive || creatingChallenge
		confirmMatchButton.disabled = options.role !== 'A' || !keyReady || !challengeActive || pairState !== 'WAITING' || Date.now() >= challengeExpiresAt || destroyed
		verifyButton.disabled = !validScope || options.role !== 'B' || !keyReady || destroyed || verifyingChallenge
		importButton.disabled = !validScope || !roleIsValid || destroyed || importing || keyReady
		generateButton.disabled = !validScope || options.role !== 'A' || destroyed || importing
		revealButton.disabled = !validScope || options.role !== 'A' || !keyInput.value || keyReady || destroyed
		notify()
	}
	const clearRevealTimer = (clearValue = true): void => {
		if (revealTimer !== undefined) window.clearTimeout(revealTimer)
		revealTimer = undefined
		if (clearValue) scrubInput(keyInput)
		else keyInput.type = 'password'
		revealButton.textContent = 'Reveal key for 30 seconds'
	}
	const clearChallenge = (): void => {
		if (challengeTimer !== undefined) window.clearTimeout(challengeTimer)
		challengeTimer = undefined
		challengeExpiresAt = 0
		challengeActive = false
		challengeOutput.textContent = ''
		challengeInput.value = ''
		try { api.clearPairChallenge() } catch { pairState = 'UNKNOWN' }
	}
	const resetCase = (preserveKeyInput = false): void => {
		uiEpoch += 1
		revokePermit()
		keyReady = false
		pairState = 'UNKNOWN'
		importing = false
		creatingChallenge = false
		verifyingChallenge = false
		clearRevealTimer(!preserveKeyInput)
		if (generatedKeyTimer !== undefined) window.clearTimeout(generatedKeyTimer)
		generatedKeyTimer = undefined
		clearChallenge()
		if (!preserveKeyInput) scrubInput(keyInput)
		try { api.clearCase() } catch { /* best effort; no secret is retained by this UI */ }
		update()
	}
	const blockTransfer = (event: Event): void => { event.preventDefault(); event.stopPropagation() }
	const liveCaseEpoch = (): number | undefined => { try { return api.caseEpoch() } catch { return undefined } }
	for (const input of [keyInput, challengeInput]) {
		for (const type of ['paste', 'drop', 'copy', 'cut', 'contextmenu', 'dragstart']) input.addEventListener(type, blockTransfer)
		input.addEventListener('beforeinput', (event) => {
			if (!requireCurrentDocument()) { blockTransfer(event); return }
			const inputEvent = event as InputEvent
			if (['insertFromPaste', 'insertFromDrop', 'insertReplacementText'].includes(inputEvent.inputType)) blockTransfer(event)
		})
		input.addEventListener('keydown', (event) => {
			if ((event.metaKey || event.ctrlKey) && ['v', 'c', 'x'].includes(event.key.toLowerCase()) || event.shiftKey && event.key === 'Insert') blockTransfer(event)
		})
	}
	keyInput.addEventListener('input', () => {
		if (!requireCurrentDocument()) return
		if (importing) {
			// A programmatic/late input event can still arrive for a read-only field. Revoke the
			// pending import synchronously and discard both the draft and any helper-owned key.
			resetCase()
			return
		}
		revokePermit()
		if (keyReady || pairState === 'MATCH' || pairState === 'WAITING' || pairState === 'MISMATCH') resetCase(true)
		update()
	})
	challengeInput.addEventListener('input', () => {
		if (!requireCurrentDocument()) return
		if (verifyingChallenge) {
			// Never let a verify started for an earlier draft validate a replacement challenge.
			uiEpoch += 1
			verifyingChallenge = false
			challengeInput.value = ''
			pairState = 'UNKNOWN'
			revokePermit()
			try { api.clearPairChallenge() } catch { /* unknown is the only safe result */ }
			update()
			return
		}
		revokePermit()
		if (pairState === 'MATCH' || pairState === 'MISMATCH') pairState = 'UNKNOWN'
		update()
	})

	generateButton.addEventListener('click', () => {
		if (!requireCurrentDocument() || !validScope || options.role !== 'A') return
		resetCase()
		let bytes: Uint8Array | undefined
		let encoded = ''
		try {
			bytes = window.crypto.getRandomValues(new Uint8Array(32))
			encoded = bytesToHex(bytes)
			keyInput.value = encoded
			keyInput.readOnly = true
			encoded = ''
			generatedKeyTimer = window.setTimeout(() => {
				generatedKeyTimer = undefined
				if (keyReady || !requireCurrentDocument()) return
				scrubInput(keyInput)
				clearRevealTimer()
				pairState = 'UNKNOWN'
				update()
			}, PAIR_TTL_MS)
		} catch {
			encoded = ''
			scrubInput(keyInput)
			keyStatus.textContent = 'UNKNOWN'
		} finally {
			bytes?.fill(0)
			bytes = undefined
		}
		update()
	})
	revealButton.addEventListener('click', () => {
		if (!requireCurrentDocument() || options.role !== 'A' || !keyInput.value || keyReady) return
		if (keyInput.type === 'text') {
			clearRevealTimer(false)
			return
		}
		if (revealTimer !== undefined) window.clearTimeout(revealTimer)
		keyInput.type = 'text'
		revealButton.textContent = 'Hide key now'
		revealTimer = window.setTimeout(() => clearRevealTimer(), 30_000)
	})
	importButton.addEventListener('click', async () => {
		if (!requireCurrentDocument() || !validScope || !roleIsValid) return
		const operation = ++uiEpoch
		importing = true
		let raw = keyInput.value
		scrubInput(keyInput)
		if (generatedKeyTimer !== undefined) window.clearTimeout(generatedKeyTimer)
		generatedKeyTimer = undefined
		clearRevealTimer()
		clearChallenge()
		keyReady = false
		pairState = 'UNKNOWN'
		const bytes = hexToBytes(raw)
		raw = ''
		if (!bytes) {
			importing = false
			try { api.clearCase() } catch { /* no-op */ }
			update()
			return
		}
		let pending: Promise<QaSampleKeyImport>
		try { pending = api.importKeyBytes(bytes) }
		catch {
			importing = false
			bytes.fill(0)
			try { api.clearCase() } catch { /* no-op */ }
			update()
			return
		}
		bytes.fill(0)
		update()
		let result: QaSampleKeyImport = 'UNKNOWN'
		try { result = await pending } catch { result = 'UNKNOWN' }
		if (!requireCurrentDocument() || operation !== uiEpoch) return
		importing = false
		keyReady = result === 'READY' && api.caseEpoch() !== undefined
		pairState = 'UNKNOWN'
		update()
	})
	challengeButton.addEventListener('click', async () => {
		if (!requireCurrentDocument() || options.role !== 'A' || !keyReady || !validScope) return
		revokePermit()
		const operation = ++uiEpoch
		creatingChallenge = true
		clearChallenge()
		pairState = 'WAITING'
		const expiresAt = Date.now() + PAIR_TTL_MS
		challengeExpiresAt = expiresAt
		update()
		let challenge: string | null = null
		try { challenge = await api.createChallenge(options.candidateId, options.origin) } catch { challenge = null }
		if (!requireCurrentDocument() || operation !== uiEpoch) return
		if (liveCaseEpoch() === undefined) {
			creatingChallenge = false
			clearChallenge()
			pairState = 'UNKNOWN'
			update()
			return
		}
		creatingChallenge = false
		if (!challenge || Date.now() >= expiresAt) {
			clearChallenge()
			pairState = 'UNKNOWN'
			update()
			return
		}
		challengeActive = true
		challengeOutput.textContent = challenge
		challengeExpiresAt = expiresAt
		challengeTimer = window.setTimeout(() => {
			if (destroyed || operation !== uiEpoch) return
			clearChallenge()
			pairState = 'UNKNOWN'
			revokePermit()
			update()
		}, Math.max(0, expiresAt - Date.now()))
		update()
	})
	confirmMatchButton.addEventListener('click', () => {
		if (!requireCurrentDocument() || options.role !== 'A' || !keyReady || !challengeActive || pairState !== 'WAITING' || Date.now() >= challengeExpiresAt) return
		clearChallenge()
		pairState = 'MATCH'
		grantPermit()
		update()
	})
	verifyButton.addEventListener('click', async () => {
		if (!requireCurrentDocument() || options.role !== 'B' || !keyReady || !validScope) return
		revokePermit()
		const operation = ++uiEpoch
		verifyingChallenge = true
		let challenge = challengeInput.value
		challengeInput.value = ''
		pairState = 'UNKNOWN'
		try { api.clearPairChallenge() } catch { /* verdict will remain UNKNOWN */ }
		update()
		if (!challenge || challenge.length > 128) {
			challenge = ''
			verifyingChallenge = false
			update()
			return
		}
		let verdict: QaSamplePairVerdict = 'UNKNOWN'
		try { verdict = await api.verifyChallenge(options.candidateId, options.origin, challenge) } catch { verdict = 'UNKNOWN' }
		challenge = ''
		if (!requireCurrentDocument() || operation !== uiEpoch) return
		if (liveCaseEpoch() === undefined) {
			verifyingChallenge = false
			pairState = 'UNKNOWN'
			update()
			return
		}
		verifyingChallenge = false
		pairState = verdict === 'MATCH' || verdict === 'MISMATCH' ? verdict : 'UNKNOWN'
		if (pairState === 'MATCH') grantPermit()
		else revokePermit()
		update()
	})
	clearButton.addEventListener('click', () => resetCase())
	qualificationTimer = window.setInterval(() => { requireCurrentDocument() }, 500)
	update()
	return Object.freeze({ isReady, currentPermit, isPermitCurrent, clear })
}
