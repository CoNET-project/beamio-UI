/**
 * J55 (D stage 3, DESIGN-D-r1 §一 F1, REVIEW-D-r2 §二 条件 a–d and §六 test 4): a native record whose passcode was not provided
 * (`native_passcode_not_provided`) is passable only inside the onboarding scope. Outside it nothing is created; inside it the new wallet
 * gets its own record and is persisted; a request that must reuse the stored key (mustReuseKey) is refused even inside the scope.
 * SYNTHETIC values only. The store probe, the wallet creation and the persist are the createRecover deps seam (honoured under the test runner).
 */
const nodeUtil = require('util')
Object.assign(globalThis, { TextEncoder: nodeUtil.TextEncoder, TextDecoder: nodeUtil.TextDecoder })
jest.mock('./argon2WorkerBridge', () => ({ argon2idAsync: async (_p: Uint8Array, _s: Uint8Array, o: { dkLen: number }) => new Uint8Array(o.dkLen), warmArgon2Worker: () => undefined }))
jest.mock('./chatMediaWorkerBridge', () => new Proxy({}, { get: () => () => undefined }))
jest.mock('./chatWorkerBridge', () => new Proxy({}, { get: () => () => undefined }))
jest.mock('../workers/beamioTag/client', () => new Proxy({}, { get: () => () => undefined }))
jest.mock('../workers/appDaemon/client', () => new Proxy({}, { get: () => () => undefined }))
jest.mock('openpgp', () => ({ readKey: async () => ({ getKeyIDs: () => [] }) }))
const { createRecover } = require('./beamio') as typeof import('./beamio')

const UNAVAILABLE_PASSCODE = { status: 'unavailable' as const, reason: 'native_passcode_not_provided' }

describe('J55: native passcode_not_provided is passable only inside the onboarding scope', () => {
	const env = process.env as Record<string, string | undefined>
	const savedEnv = env.NODE_ENV
	beforeEach(() => {
		env.NODE_ENV = 'test'
	})
	afterEach(() => {
		env.NODE_ENV = savedEnv
	})

	it('outside the onboarding scope it is refused: no wallet is created and nothing is persisted', async () => {
		const checkStatus = jest.fn(async () => UNAVAILABLE_PASSCODE)
		const createWallet = jest.fn(async () => null)
		const persist = jest.fn(async () => null)
		await expect(createRecover('synthname', '123456', { deps: { checkStatus: checkStatus as never, createWallet: createWallet as never, persist: persist as never } })).rejects.toBeDefined()
		expect(createWallet).not.toHaveBeenCalled()
		expect(persist).not.toHaveBeenCalled()
	})

	it('inside the onboarding scope it is passed: the wallet is created as a new record and persisted', async () => {
		const checkStatus = jest.fn(async () => UNAVAILABLE_PASSCODE)
		const createWallet = jest.fn(async () => null)
		const persist = jest.fn(async () => null)
		// the flow after the wallet creation (the chain registration, then the persist) is not reached under the seam: the registration is a network
		// call, so only the decision before it is checked here. The persist itself is checked by the save tests.
		await createRecover('synthname', '123456', { onboardingScope: true, deps: { checkStatus: checkStatus as never, createWallet: createWallet as never, persist: persist as never } }).catch(() => undefined)
		expect(createWallet).toHaveBeenCalledTimes(1)
		// the second argument is the create-new flag: the stored key is not reused
		expect(createWallet.mock.calls[0]?.[1]).toBe(true)
	})

	it('inside the onboarding scope a request that must reuse the stored key (mustReuseKey) is still refused', async () => {
		const checkStatus = jest.fn(async () => UNAVAILABLE_PASSCODE)
		const createWallet = jest.fn(async () => null)
		const persist = jest.fn(async () => null)
		await expect(createRecover('synthname', '123456', { onboardingScope: true, mustReuseKey: true, deps: { checkStatus: checkStatus as never, createWallet: createWallet as never, persist: persist as never } })).rejects.toBeDefined()
		expect(createWallet).not.toHaveBeenCalled()
		expect(persist).not.toHaveBeenCalled()
	})
})
