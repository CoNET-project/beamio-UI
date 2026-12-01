import fs from 'fs'
import path from 'path'
import { mountFutureSampleKeyUi, type QaCaseKeyApi } from './futureSampleKeyUi'
import { createLazyStartFlow } from './lazyStartFlow'

const ORIGIN = 'http://127.0.0.1:55410'
const CANDIDATE = 'beamio-05371-future-sample'
const SYNTHETIC_KEY = 'ab'.repeat(32)
const CHALLENGE = 'v1.k9vi0.0123456789abcdef0123456789abcdef.abcdef0123456789abcdef0123456789'

function button(container: HTMLElement, name: string): HTMLButtonElement {
	const result = Array.from(container.querySelectorAll('button')).find((node) => node.textContent === name)
	if (!result) throw new Error(`missing synthetic button ${name}`)
	return result
}

function input(container: HTMLElement, name: string): HTMLInputElement {
	const result = container.querySelector(`input[aria-label="${name}"]`)
	if (!(result instanceof HTMLInputElement)) throw new Error(`missing synthetic input ${name}`)
	return result
}

function click(target: HTMLElement): void {
	target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
}

function setup(role: 'A' | 'B', api: QaCaseKeyApi, enabled = true, isAllowed: () => boolean = () => true, onInvalid?: () => void) {
	const container = document.createElement('div')
	document.body.appendChild(container)
	const changed = jest.fn()
	const owner = mountFutureSampleKeyUi(container, { enabled, origin: ORIGIN, candidateId: CANDIDATE, role, isDocumentAllowed: isAllowed, onChange: changed, onInvalid }, api)
	return { container, changed, owner, dispose: () => { owner.clear(); container.remove() } }
}

describe('future-sample case-key setup UI', () => {
	it('QA-off has no DOM, crypto, or API side effect', () => {
		const api = {
			importKeyBytes: jest.fn(), caseEpoch: jest.fn(), createChallenge: jest.fn(), verifyChallenge: jest.fn(), clearPairChallenge: jest.fn(), clearCase: jest.fn(),
		} as unknown as QaCaseKeyApi
		const priorCrypto = Object.getOwnPropertyDescriptor(window, 'crypto')
		const cryptoGet = jest.fn((array: Uint8Array) => array)
		Object.defineProperty(window, 'crypto', { configurable: true, value: { getRandomValues: cryptoGet } })
		const container = document.createElement('div')
		const owner = mountFutureSampleKeyUi(container, { enabled: false, origin: ORIGIN, candidateId: CANDIDATE, role: 'A', isDocumentAllowed: () => true }, api)
		expect(container.childElementCount).toBe(0)
		expect(owner.isReady()).toBe(false)
		expect(api.clearCase).not.toHaveBeenCalled()
		expect(api.importKeyBytes).not.toHaveBeenCalled()
		expect(api.createChallenge).not.toHaveBeenCalled()
		expect(api.verifyChallenge).not.toHaveBeenCalled()
		expect(cryptoGet).not.toHaveBeenCalled()
		if (priorCrypto) Object.defineProperty(window, 'crypto', priorCrypto)
		else Reflect.deleteProperty(window, 'crypto')
	})

	it('does not mount sensitive controls when document preflight fails', () => {
		const api = {
			importKeyBytes: jest.fn(), caseEpoch: jest.fn(), createChallenge: jest.fn(), verifyChallenge: jest.fn(), clearPairChallenge: jest.fn(), clearCase: jest.fn(),
		} as unknown as QaCaseKeyApi
		const container = document.createElement('div')
		const owner = mountFutureSampleKeyUi(container, { enabled: true, origin: ORIGIN, candidateId: CANDIDATE, role: 'A', isDocumentAllowed: () => false }, api)
		expect(container.childElementCount).toBe(0)
		expect(owner.isReady()).toBe(false)
		expect(api.clearCase).not.toHaveBeenCalled()
	})

	it('qualification loss clears the owner before a sensitive action or late import result can commit', async () => {
		let allowed = true
		let resolveImport: ((value: 'READY' | 'UNKNOWN') => void) | undefined
		let epoch: number | undefined
		let importedBytes: Uint8Array | undefined
		const invalid = jest.fn()
		const getRandomValues = jest.fn((array: Uint8Array) => { array.fill(0x22); return array })
		const priorCrypto = Object.getOwnPropertyDescriptor(window, 'crypto')
		Object.defineProperty(window, 'crypto', { configurable: true, value: { getRandomValues } })
		const api: QaCaseKeyApi = {
			importKeyBytes: jest.fn((bytes) => { importedBytes = bytes; epoch = 3; return new Promise<'READY' | 'UNKNOWN'>((resolve) => { resolveImport = resolve }) }),
			caseEpoch: () => epoch,
			createChallenge: jest.fn(async () => CHALLENGE),
			verifyChallenge: jest.fn(async () => 'MATCH'),
			clearPairChallenge: jest.fn(),
			clearCase: jest.fn(() => { epoch = undefined }),
		}
		const ctx = setup('A', api, true, () => allowed, invalid)
		try {
			click(button(ctx.container, 'Generate one-time key (profile A)'))
			expect(getRandomValues).toHaveBeenCalledTimes(1)
			click(button(ctx.container, 'Import key'))
			allowed = false
			resolveImport?.('READY')
			await Promise.resolve()
			await Promise.resolve()
			expect(ctx.owner.isReady()).toBe(false)
			expect(importedBytes!.every((byte) => byte === 0)).toBe(true)
			expect(ctx.container.querySelector('input')).toBeNull()
			expect(invalid).toHaveBeenCalledTimes(1)
		} finally {
			if (priorCrypto) Object.defineProperty(window, 'crypto', priorCrypto)
			else Reflect.deleteProperty(window, 'crypto')
			ctx.dispose()
		}
	})

	it('A uses CSPRNG, masked transient display, explicit import, and clears the input before awaiting', async () => {
		let epoch: number | undefined
		let resolveImport: ((value: 'READY' | 'UNKNOWN') => void) | undefined
		let importedBytes: Uint8Array | undefined
		const importKeyBytes = jest.fn((bytes: Uint8Array) => {
			importedBytes = bytes
			epoch = 7
			return new Promise<'READY' | 'UNKNOWN'>((resolve) => { resolveImport = resolve })
		})
		const api: QaCaseKeyApi = {
			importKeyBytes,
			caseEpoch: () => epoch,
			createChallenge: jest.fn(async () => CHALLENGE),
			verifyChallenge: jest.fn(async () => 'MATCH'),
			clearPairChallenge: jest.fn(),
			clearCase: jest.fn(() => { epoch = undefined }),
		}
		const priorCrypto = Object.getOwnPropertyDescriptor(window, 'crypto')
		const generated = jest.fn((array: Uint8Array) => { array.fill(0xab); return array })
		Object.defineProperty(window, 'crypto', { configurable: true, value: { getRandomValues: generated } })
		const ctx = setup('A', api)
		try {
			const keyInput = input(ctx.container, 'One-time QA key (64 hex characters)')
			const generateButton = button(ctx.container, 'Generate one-time key (profile A)')
			click(generateButton)
			expect(generated).toHaveBeenCalledTimes(1)
			expect(keyInput.type).toBe('password')
			expect(keyInput.readOnly).toBe(true)
			expect(keyInput.value).toMatch(/^[0-9a-f]{64}$/)
			expect(ctx.container.textContent).not.toContain(keyInput.value)
			expect(keyInput.getAttribute('autocomplete')).toBe('off')
			expect(keyInput.getAttribute('data-lpignore')).toBe('true')
			click(button(ctx.container, 'Reveal key for 30 seconds'))
			expect(keyInput.type).toBe('text')
			const generatedValue = keyInput.value
			click(button(ctx.container, 'Hide key now'))
			expect(keyInput.type).toBe('password')
			expect(keyInput.value).toBe(generatedValue)
			click(button(ctx.container, 'Reveal key for 30 seconds'))
			expect(keyInput.type).toBe('text')
			const paste = new Event('paste', { bubbles: true, cancelable: true })
			keyInput.dispatchEvent(paste)
			expect(paste.defaultPrevented).toBe(true)
			click(button(ctx.container, 'Import key'))
			expect(keyInput.value).toBe('')
			expect(keyInput.type).toBe('password')
			expect(importKeyBytes).toHaveBeenCalledTimes(1)
			const passedBytes = importedBytes!
			expect(passedBytes).toHaveLength(32)
			expect(passedBytes.every((byte) => byte === 0)).toBe(true)
			expect(ctx.container.textContent).not.toContain(SYNTHETIC_KEY)
			resolveImport?.('READY')
			await Promise.resolve()
			await Promise.resolve()
			expect(ctx.container.textContent).toContain('READY')
			expect(ctx.container.textContent).not.toContain(SYNTHETIC_KEY)
		} finally {
			if (priorCrypto) Object.defineProperty(window, 'crypto', priorCrypto)
			else Reflect.deleteProperty(window, 'crypto')
			ctx.dispose()
		}
	})

	it('B imports manually without paste and returns only a fixed challenge enum; reset revokes the case', async () => {
		let epoch: number | undefined
		let importedBytes: Uint8Array | undefined
		const verifyChallenge = jest.fn(async (_candidate: string, _origin: string, challenge: string) => challenge === CHALLENGE ? 'MATCH' as const : 'MISMATCH' as const)
		const api: QaCaseKeyApi = {
			importKeyBytes: jest.fn((bytes) => { importedBytes = bytes; epoch = 8; return Promise.resolve('READY' as const) }),
			caseEpoch: () => epoch,
			createChallenge: jest.fn(async () => CHALLENGE),
			verifyChallenge,
			clearPairChallenge: jest.fn(),
			clearCase: jest.fn(() => { epoch = undefined }),
		}
		const ctx = setup('B', api)
		try {
			const keyInput = input(ctx.container, 'One-time QA key (64 hex characters)')
			keyInput.value = SYNTHETIC_KEY
			keyInput.dispatchEvent(new Event('input', { bubbles: true }))
			const paste = new Event('drop', { bubbles: true, cancelable: true })
			keyInput.dispatchEvent(paste)
			expect(paste.defaultPrevented).toBe(true)
			click(button(ctx.container, 'Import key'))
			expect(keyInput.value).toBe('')
			expect(importedBytes!.every((byte) => byte === 0)).toBe(true)
			await Promise.resolve()
			await Promise.resolve()
			expect(ctx.container.textContent).toContain('READY')
			const challengeInput = input(ctx.container, 'One-time pairing challenge')
			challengeInput.value = CHALLENGE
			click(button(ctx.container, 'Verify one-time challenge (profile B)'))
			expect(challengeInput.value).toBe('')
			await Promise.resolve()
			await Promise.resolve()
			expect(ctx.container.textContent).toContain('MATCH')
			expect(ctx.owner.isReady()).toBe(true)
			const permit = ctx.owner.currentPermit()
			expect(permit).toBeDefined()
			expect(ctx.owner.isPermitCurrent(permit!)).toBe(true)
			expect(challengeInput.value).toBe('')
			expect(ctx.container.textContent).not.toContain(CHALLENGE)
			click(button(ctx.container, 'Clear current QA case'))
			expect(ctx.owner.isReady()).toBe(false)
			expect(ctx.owner.isPermitCurrent(permit!)).toBe(false)
			expect(ctx.container.textContent).toContain('UNKNOWN')
			expect(api.clearCase).toHaveBeenCalledTimes(1)
		} finally { ctx.dispose() }
	})

	it('key edits during a pending import invalidate its result and allow only a fresh explicit import', async () => {
		let epoch: number | undefined
		let resolveFirst: ((value: 'READY' | 'UNKNOWN') => void) | undefined
		let importCalls = 0
		const api: QaCaseKeyApi = {
			importKeyBytes: jest.fn(() => {
				importCalls += 1
				if (importCalls === 1) {
					epoch = 31
					return new Promise<'READY' | 'UNKNOWN'>((resolve) => { resolveFirst = resolve })
				}
				epoch = 32
				return Promise.resolve('READY' as const)
			}),
			caseEpoch: () => epoch,
			createChallenge: jest.fn(async () => CHALLENGE),
			verifyChallenge: jest.fn(async () => 'MATCH' as const),
			clearPairChallenge: jest.fn(),
			clearCase: jest.fn(() => { epoch = undefined }),
		}
		const ctx = setup('B', api)
		try {
			const keyInput = input(ctx.container, 'One-time QA key (64 hex characters)')
			keyInput.value = SYNTHETIC_KEY
			keyInput.dispatchEvent(new Event('input', { bubbles: true }))
			click(button(ctx.container, 'Import key'))
			expect(keyInput.readOnly).toBe(true)
			expect(keyInput.value).toBe('')

			// Even a synthetic late/programmatic edit must invalidate the awaited operation.
			keyInput.value = 'cd'.repeat(32)
			keyInput.dispatchEvent(new Event('input', { bubbles: true }))
			expect(keyInput.value).toBe('')
			expect(keyInput.readOnly).toBe(false)
			expect(ctx.owner.isReady()).toBe(false)
			expect(api.clearCase).toHaveBeenCalledTimes(1)
			resolveFirst?.('READY')
			await Promise.resolve()
			await Promise.resolve()
			expect(ctx.container.textContent).toContain('UNKNOWN')
			expect(ctx.owner.currentPermit()).toBeUndefined()
			expect(ctx.owner.isReady()).toBe(false)

			keyInput.value = SYNTHETIC_KEY
			keyInput.dispatchEvent(new Event('input', { bubbles: true }))
			click(button(ctx.container, 'Import key'))
			await Promise.resolve()
			await Promise.resolve()
			expect(importCalls).toBe(2)
			expect(ctx.container.textContent).toContain('READY')
			expect(ctx.owner.isReady()).toBe(false) // B still needs a fresh challenge match.
		} finally { ctx.dispose() }
	})

	it('challenge edits during pending verification cannot MATCH or start; a fresh verification can', async () => {
		let epoch: number | undefined
		let resolveFirst: ((value: 'MATCH' | 'MISMATCH' | 'UNKNOWN') => void) | undefined
		let verifyCalls = 0
		const api: QaCaseKeyApi = {
			importKeyBytes: jest.fn(async () => { epoch = 41; return 'READY' as const }),
			caseEpoch: () => epoch,
			createChallenge: jest.fn(async () => CHALLENGE),
			verifyChallenge: jest.fn(() => {
				verifyCalls += 1
				if (verifyCalls === 1) return new Promise<'MATCH' | 'MISMATCH' | 'UNKNOWN'>((resolve) => { resolveFirst = resolve })
				return Promise.resolve('MATCH' as const)
			}),
			clearPairChallenge: jest.fn(),
			clearCase: jest.fn(() => { epoch = undefined }),
		}
		const ctx = setup('B', api)
		try {
			const keyInput = input(ctx.container, 'One-time QA key (64 hex characters)')
			keyInput.value = SYNTHETIC_KEY
			keyInput.dispatchEvent(new Event('input', { bubbles: true }))
			click(button(ctx.container, 'Import key'))
			await Promise.resolve()
			await Promise.resolve()
			expect(ctx.container.textContent).toContain('READY')

			const challengeInput = input(ctx.container, 'One-time pairing challenge')
			challengeInput.value = CHALLENGE
			click(button(ctx.container, 'Verify one-time challenge (profile B)'))
			expect(challengeInput.readOnly).toBe(true)
			expect(challengeInput.value).toBe('')
			const clearCallsBeforeEdit = (api.clearPairChallenge as jest.Mock).mock.calls.length
			challengeInput.value = 'v1.replacement.synthetic.challenge'
			challengeInput.dispatchEvent(new Event('input', { bubbles: true }))
			expect(challengeInput.value).toBe('')
			expect(challengeInput.readOnly).toBe(false)
			expect(api.clearPairChallenge).toHaveBeenCalledTimes(clearCallsBeforeEdit + 1)

			resolveFirst?.('MATCH')
			await Promise.resolve()
			await Promise.resolve()
			expect(ctx.container.textContent).toContain('UNKNOWN')
			expect(ctx.owner.currentPermit()).toBeUndefined()
			expect(ctx.owner.isReady()).toBe(false)
			const start = jest.fn()
			const staleFlow = createLazyStartFlow(async () => ({}), () => {
				const permit = ctx.owner.currentPermit()
				return permit !== undefined && ctx.owner.isPermitCurrent(permit)
			}, () => start())
			expect(await staleFlow.proceed()).toBe('blocked')
			expect(start).not.toHaveBeenCalled()

			challengeInput.value = CHALLENGE
			challengeInput.dispatchEvent(new Event('input', { bubbles: true }))
			click(button(ctx.container, 'Verify one-time challenge (profile B)'))
			await Promise.resolve()
			await Promise.resolve()
			const freshPermit = ctx.owner.currentPermit()
			expect(verifyCalls).toBe(2)
			expect(freshPermit).toBeDefined()
			const freshFlow = createLazyStartFlow(async () => ({}), () => ctx.owner.isPermitCurrent(freshPermit!), () => start())
			expect(await freshFlow.proceed()).toBe('started')
			expect(start).toHaveBeenCalledTimes(1)
		} finally { ctx.dispose() }
	})

	it('revokes an old permit when a same-case pairing attempt creates a replacement MATCH', async () => {
		let epoch: number | undefined
		const api: QaCaseKeyApi = {
			importKeyBytes: jest.fn(async () => { epoch = 18; return 'READY' as const }),
			caseEpoch: () => epoch,
			createChallenge: jest.fn(async () => CHALLENGE),
			verifyChallenge: jest.fn(async () => 'MATCH' as const),
			clearPairChallenge: jest.fn(),
			clearCase: jest.fn(() => { epoch = undefined }),
		}
		const ctx = setup('B', api)
		try {
			const keyInput = input(ctx.container, 'One-time QA key (64 hex characters)')
			keyInput.value = SYNTHETIC_KEY
			keyInput.dispatchEvent(new Event('input', { bubbles: true }))
			click(button(ctx.container, 'Import key'))
			await Promise.resolve(); await Promise.resolve()
			const challengeInput = input(ctx.container, 'One-time pairing challenge')
			challengeInput.value = CHALLENGE
			click(button(ctx.container, 'Verify one-time challenge (profile B)'))
			await Promise.resolve(); await Promise.resolve()
			const firstPermit = ctx.owner.currentPermit()
			expect(firstPermit).toBeDefined()
			expect(ctx.owner.isPermitCurrent(firstPermit!)).toBe(true)
			challengeInput.value = CHALLENGE
			challengeInput.dispatchEvent(new Event('input', { bubbles: true }))
			expect(ctx.owner.isPermitCurrent(firstPermit!)).toBe(false)
			click(button(ctx.container, 'Verify one-time challenge (profile B)'))
			await Promise.resolve(); await Promise.resolve()
			const secondPermit = ctx.owner.currentPermit()
			expect(secondPermit).toBeDefined()
			expect(secondPermit).not.toBe(firstPermit)
			expect(ctx.owner.isPermitCurrent(firstPermit!)).toBe(false)
			expect(ctx.owner.isPermitCurrent(secondPermit!)).toBe(true)
		} finally { ctx.dispose() }
	})

	it('invalid key never imports; malformed B challenge is cleared and cannot produce readiness', async () => {
		let epoch: number | undefined
		let importedBytes: Uint8Array | undefined
		const api: QaCaseKeyApi = {
			importKeyBytes: jest.fn((bytes) => { importedBytes = bytes; epoch = 10; return Promise.resolve('READY' as const) }),
			caseEpoch: () => epoch,
			createChallenge: jest.fn(async () => CHALLENGE),
			verifyChallenge: jest.fn(async () => 'UNKNOWN'),
			clearPairChallenge: jest.fn(),
			clearCase: jest.fn(() => { epoch = undefined }),
		}
		const ctx = setup('B', api)
		try {
			const keyInput = input(ctx.container, 'One-time QA key (64 hex characters)')
			keyInput.value = 'not-a-64-hex-key'
			click(button(ctx.container, 'Import key'))
			expect(keyInput.value).toBe('')
			expect(api.importKeyBytes).not.toHaveBeenCalled()
			expect(ctx.owner.isReady()).toBe(false)
			keyInput.value = SYNTHETIC_KEY
			keyInput.dispatchEvent(new Event('input', { bubbles: true }))
			click(button(ctx.container, 'Import key'))
			expect(keyInput.value).toBe('')
			expect(importedBytes!.every((byte) => byte === 0)).toBe(true)
			await Promise.resolve()
			await Promise.resolve()
			expect(ctx.container.textContent).toContain('READY')
			const challengeInput = input(ctx.container, 'One-time pairing challenge')
			challengeInput.value = 'malformed fixture'
			click(button(ctx.container, 'Verify one-time challenge (profile B)'))
			expect(challengeInput.value).toBe('')
			expect(api.verifyChallenge).toHaveBeenCalledTimes(1)
			await Promise.resolve()
			await Promise.resolve()
			expect(ctx.owner.isReady()).toBe(false)
		} finally { ctx.dispose() }
	})

	it('expires a displayed challenge and discards a late challenge result after clear', async () => {
		jest.useFakeTimers()
		let epoch: number | undefined = 9
		let resolveChallenge: ((value: string | null) => void) | undefined
		const api: QaCaseKeyApi = {
			importKeyBytes: jest.fn(async () => { epoch = 9; return 'READY' as const }),
			caseEpoch: () => epoch,
			createChallenge: jest.fn(() => new Promise<string | null>((resolve) => { resolveChallenge = resolve })),
			verifyChallenge: jest.fn(async () => 'UNKNOWN'),
			clearPairChallenge: jest.fn(),
			clearCase: jest.fn(() => { epoch = undefined }),
		}
		const priorCrypto = Object.getOwnPropertyDescriptor(window, 'crypto')
		const ctx = setup('A', api)
		try {
			// The helper path is state-injected here so the UI lifecycle can be tested without a real key.
			Object.defineProperty(window, 'crypto', { configurable: true, value: { getRandomValues: (array: Uint8Array) => { array.fill(0x11); return array } } })
			click(button(ctx.container, 'Generate one-time key (profile A)'))
			click(button(ctx.container, 'Import key'))
			await Promise.resolve()
			await Promise.resolve()
			expect(ctx.container.textContent).toContain('READY')
			click(button(ctx.container, 'Create one-time challenge (profile A)'))
			resolveChallenge?.(CHALLENGE)
			await Promise.resolve()
			await Promise.resolve()
			expect(ctx.container.textContent).toContain(CHALLENGE)
			jest.advanceTimersByTime(120_000)
			expect(ctx.container.textContent).not.toContain(CHALLENGE)
			expect(ctx.container.textContent).toContain('UNKNOWN')
			click(button(ctx.container, 'Create one-time challenge (profile A)'))
			ctx.owner.clear()
			resolveChallenge?.(CHALLENGE)
			await Promise.resolve()
			await Promise.resolve()
			expect(ctx.container.textContent).not.toContain(CHALLENGE)
			expect(api.clearCase).toHaveBeenCalled()
		} finally {
			ctx.dispose()
			if (priorCrypto) Object.defineProperty(window, 'crypto', priorCrypto)
			else Reflect.deleteProperty(window, 'crypto')
			jest.useRealTimers()
		}
	})

	it('source contains no React/state, persistence, network, analytics, console, or clipboard integration', () => {
		const source = fs.readFileSync(path.join(__dirname, 'futureSampleKeyUi.ts'), 'utf8')
		expect(source).not.toMatch(/from\s+['"]react['"]|useState|localStorage|sessionStorage|indexedDB|PouchDB|fetch\s*\(|console\.|analytics|navigator\.clipboard|writeText\s*\(/i)
	})
})
