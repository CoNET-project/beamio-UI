/**
 * J404 (0.53.83): a retired key_only reason that an old iOS shell still sends is an unknown value, so it is no reason. It must not
 * reach the iOS unreadable init (Y.163): no init is sent for it, even with the public address on this device. The walletStatus answer
 * goes through the real parseWalletStatusResult; the native bridge is stubbed at the request boundary. SYNTHETIC values only.
 */
export {}
const EOA = '0x1111111111111111111111111111111111111111'
const isAddr = (v: string) => /^0x[0-9a-fA-F]{40}$/.test(v)

type RawResult = { status: string; notReadyReason?: string; accountKey?: string }

function load(opts: { ios: boolean; hint: boolean; raw: RawResult[] }) {
	jest.resetModules()
	;(window as unknown as { CashTreesIOS?: unknown }).CashTreesIOS = opts.ios ? {} : undefined
	if (!opts.ios) (window as unknown as { CashTreesAndroid?: unknown }).CashTreesAndroid = {}
	const { parseWalletStatusResult } = jest.requireActual('./accountPresence') as typeof import('./accountPresence')
	const queue = [...opts.raw]
	const initShellIdentityOnly = jest.fn(async (_eoa: string, _nodes: unknown[]) => ({ ok: true as const }))
	jest.doMock('./nativeRecovery', () => ({
		queryNativeWalletStatus: jest.fn(async () => parseWalletStatusResult(queue.shift() ?? { status: 'unknown' }, isAddr)),
	}))
	jest.doMock('./nativeChatRouteRegister', () => ({ probeNativeCapabilities: jest.fn(async () => ({ answered: true, capabilities: ['identity.native-keys.v1'] })) }))
	jest.doMock('./chatWorkerBridge', () => ({ forgetInitRefusal: jest.fn(), initShellIdentityOnly }))
	jest.doMock('./coNETNodeRead', () => ({ readNodeListForInit: jest.fn(async () => []) }))
	jest.doMock('./shellIdentitySource', () => ({ persistShellEoa: jest.fn(), readPersistedShellEoa: jest.fn(() => '') }))
	jest.doMock('@/utils/cashTreesNativePwaLog', () => ({ publishNativePwaLog: jest.fn() }))
	jest.doMock('@/utils/accountNameGuard', () => ({ deviceCachedBeamioTagFor: jest.fn(), rememberDeviceBeamioTag: jest.fn() }))
	const mod = require('./nativeWallet') as typeof import('./nativeWallet')
	if (opts.hint) mod.rememberNativeEoa(EOA)
	return { mod, initShellIdentityOnly }
}

afterEach(() => {
	delete (window as unknown as { CashTreesIOS?: unknown }).CashTreesIOS
	delete (window as unknown as { CashTreesAndroid?: unknown }).CashTreesAndroid
	jest.dontMock('./nativeRecovery')
})

describe('J404: a retired key_only reason from an old iOS shell is no reason, so it sends no init', () => {
	it('iOS, public address on this device: no init is sent, and the answer carries no reason', async () => {
		const { mod, initShellIdentityOnly } = load({ ios: true, hint: true, raw: [{ status: 'not_ready', notReadyReason: 'key_only' }] })
		const out = await mod.reachNativeWallet()
		expect(initShellIdentityOnly).not.toHaveBeenCalled()
		expect(Object.keys(out)).toEqual(['status'])
	})

	it('control: iOS explicit unreadable with the same hint still sends exactly one init (the path is reached)', async () => {
		const { mod, initShellIdentityOnly } = load({
			ios: true,
			hint: true,
			raw: [{ status: 'not_ready', notReadyReason: 'unreadable' }, { status: 'not_ready', notReadyReason: 'unreadable' }],
		})
		await mod.reachNativeWallet()
		expect(initShellIdentityOnly).toHaveBeenCalledTimes(1)
	})
})
