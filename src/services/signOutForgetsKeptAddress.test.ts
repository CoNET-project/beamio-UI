/**
 * @jest-environment jsdom
 *
 * D142 c8 (J496 M5 gap ①; reset point 登出, signOutLocalWallet): a sign-out forgets the kept public address, in memory and in storage.
 * Without that, the next start of a not-ready native wallet sends the G1 init for the account that was signed out. The cases run the real
 * sign-out and the real start (nativeWallet.reachNativeWallet) in fresh module registries; the native, chat and passcode layers are stubbed.
 * SYNTHETIC values only (the BIP-39 test-vector address).
 */
const KEPT = '0x9858effd232b4033e47d90003d41ec34ecaeda94'

/** The layers below the sign-out and the start. Re-registered in every registry (resetModules re-runs the factories). */
function stubLayers() {
	jest.doMock('./nativeRecovery', () => ({ queryNativeWalletStatus: jest.fn(async () => ({ status: 'not_ready', notReadyReason: 'g1_uninitialized' })) }))
	jest.doMock('./chatWorkerBridge', () => ({ forgetInitRefusal: jest.fn(), initShellIdentityOnly: jest.fn(async () => ({ ok: true })) }))
	jest.doMock('./nativeChatRouteRegister', () => ({ probeNativeCapabilities: jest.fn(async () => ({})) }))
	jest.doMock('./shellEntryDecision', () => ({ identityCapabilityFrom: jest.fn(() => 'declared'), nativeInitAllowed: jest.fn(() => true) }))
	jest.doMock('./coNETNodeRead', () => ({ readNodeListForInit: jest.fn(async () => []) }))
	jest.doMock('./nativeIosShell', () => ({ isIosNativeShell: () => false }))
	jest.doMock('@/utils/cashTreesNativePwaLog', () => ({ publishNativePwaLog: jest.fn() }))
	jest.doMock('@/utils/accountNameGuard', () => ({ deviceCachedBeamioTagFor: () => '', rememberDeviceBeamioTag: jest.fn() }))
	jest.doMock('./chatLocalMigration', () => ({ lockChatLocalOnLogout: jest.fn(async () => undefined) }))
	jest.doMock('./beamio', () => ({ lockWalletVaultOnLogout: jest.fn(async () => false) }))
	jest.doMock('./nativeKeyState', () => ({ sendGlobalDestroyOnLogout: jest.fn() }))
	jest.doMock('./shellSessionSigner', () => ({ releaseShellSessionSignerHold: jest.fn() }))
	jest.doMock('./coldStartSync', () => ({ releaseAllPasscodeHolds: jest.fn() }))
}

/** A fresh module registry: the next require is a new instance, so only the storage survives (the cold start). */
function freshRegistry() {
	jest.resetModules()
	stubLayers()
}

beforeEach(() => {
	window.localStorage.clear()
	freshRegistry()
})

describe('D142 c8 (J496 M5 ①): a sign-out forgets the kept address; a start after it does not init the signed-out account', () => {
	it('in session: after a sign-out, the start sends no G1 init for the kept address', async () => {
		const nw = require('./nativeWallet') as typeof import('./nativeWallet')
		const out = require('./signOutLocal') as typeof import('./signOutLocal')
		const bridge = require('./chatWorkerBridge') as { initShellIdentityOnly: jest.Mock }
		nw.rememberNativeEoa(KEPT)
		await out.signOutLocalWallet()
		await nw.reachNativeWallet()
		expect(bridge.initShellIdentityOnly).not.toHaveBeenCalled()
	})

	it('cold start: after a sign-out in an earlier run, the next start (a new registry) sends no G1 init for the kept address', async () => {
		const first = require('./nativeWallet') as typeof import('./nativeWallet')
		const out = require('./signOutLocal') as typeof import('./signOutLocal')
		first.rememberNativeEoa(KEPT)
		await out.signOutLocalWallet()
		freshRegistry()
		const second = require('./nativeWallet') as typeof import('./nativeWallet')
		const bridge = require('./chatWorkerBridge') as { initShellIdentityOnly: jest.Mock }
		await second.reachNativeWallet()
		expect(bridge.initShellIdentityOnly).not.toHaveBeenCalled()
	})

	it('control: with no sign-out, a cold start sends the G1 init for the kept address (the path is live)', async () => {
		const first = require('./nativeWallet') as typeof import('./nativeWallet')
		first.rememberNativeEoa(KEPT)
		freshRegistry()
		const second = require('./nativeWallet') as typeof import('./nativeWallet')
		const bridge = require('./chatWorkerBridge') as { initShellIdentityOnly: jest.Mock }
		await second.reachNativeWallet()
		expect(bridge.initShellIdentityOnly).toHaveBeenCalledWith(KEPT, expect.anything())
	})
})
