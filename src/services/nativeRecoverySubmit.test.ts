/**
 * The shell helpers that remain after the recovery path was removed: the trusted-origin predicate, the capability read
 * (Android shellCapabilities, iOS injected table) for the account-create capability, and the iOS action adapter, exercised
 * with the account-create action `secureScreen`. Simulated shell replies; no input is logged.
 */
import {
	iosShellAction,
	isTrustedRecoveryOrigin,
	setRecoveryOriginForTest,
	shellCapabilityDeclared,
} from './nativeRecovery'
import * as channel from '@/utils/beamioShellChannel'
import * as register from './nativeChatRouteRegister'

jest.mock('@/utils/beamioShellChannel', () => ({ ...jest.requireActual('@/utils/beamioShellChannel'), hasBeamioShell: jest.fn(), requestBeamioShell: jest.fn() }))
jest.mock('./nativeChatRouteRegister', () => ({ ...jest.requireActual('./nativeChatRouteRegister'), probeNativeCapabilities: jest.fn(), nextReqId: () => 41 }))
jest.mock('@/utils/cashTreesNativePwaLog', () => ({ publishNativePwaLog: jest.fn() }))
jest.mock('@/utils/cashTreesNativeNfc', () => ({ ...jest.requireActual('@/utils/cashTreesNativeNfc'), getCashTreesNativeNfcHost: () => (globalThis as { __host?: string }).__host ?? 'android' }))

const request = channel.requestBeamioShell as jest.Mock
const hasShell = channel.hasBeamioShell as jest.Mock
const probe = register.probeNativeCapabilities as jest.Mock
/** The account-create capability (shellPageCreate PAGE_CREATE_CAPABILITY). */
const CAP = 'account.page-create.v1'
/** Android: shellCapabilities answers the list; every other action answers per test. */
const ackFor = (submit: unknown, caps: unknown = { ok: true, result: { capabilities: [CAP] } }) =>
	request.mockImplementation(async (action: string) => (action === 'shellCapabilities' ? caps : submit))

const IOS = 'cashtrees-local://localhost/index.html'
const ANDROID = 'https://appassets.androidplatform.net/assets/index.html'
const WEB = 'https://beamio.ca/app/'

beforeEach(() => {
	;(globalThis as { __host?: string }).__host = 'android'
	delete (window as unknown as { __CT_IOS_CAPS__?: unknown }).__CT_IOS_CAPS__
	delete (window as unknown as { CashTreesIOS?: unknown }).CashTreesIOS
	request.mockReset()
	hasShell.mockReset()
	hasShell.mockReturnValue(true)
	probe.mockReset()
	setRecoveryOriginForTest({ href: IOS, topFrame: true })
})
afterAll(() => setRecoveryOriginForTest(null))

describe('isTrustedRecoveryOrigin', () => {
	it.each([IOS, ANDROID, WEB, 'https://beamio.ca/app', 'https://beamio.ca/app/#/restore'])('accepts %s in the top frame', (href) => {
		setRecoveryOriginForTest({ href, topFrame: true })
		expect(isTrustedRecoveryOrigin()).toBe(true)
	})

	it.each([
		'https://beamio.ca.evil.com/app/',
		'https://evil-beamio.ca/app/',
		'https://beamio.ca@evil.com/app/',
		'https://app.beamio.ca/app/',
		'https://beamio.ca/apps/',
		'https://beamio.ca/',
		'https://beamio.ca:8443/app/',
		'http://beamio.ca/app/',
		'https://appassets.androidplatform.net.evil.com/x',
		'cashtrees-local://localhost.evil.com/x',
		'file:///var/mobile/app/index.html',
		'data:text/html,<p>x</p>',
		'blob:https://appassets.androidplatform.net/3f8e',
		'blob:https://beamio.ca/app/3f8e',
		'javascript:void(0)',
		'ftp://beamio.ca/app/',
		'about:blank',
		'not a url',
		'',
	])('refuses %s', (href) => {
		setRecoveryOriginForTest({ href, topFrame: true })
		expect(isTrustedRecoveryOrigin()).toBe(false)
	})

	it.each([IOS, ANDROID, WEB])('refuses a child frame of %s', (href) => {
		setRecoveryOriginForTest({ href, topFrame: false })
		expect(isTrustedRecoveryOrigin()).toBe(false)
	})
})

describe('shellCapabilityDeclared (Android: shellCapabilities on window.BeamioShell)', () => {
	it('is true only when the shell answers the capability in its list', async () => {
		ackFor({ ok: true })
		expect(await shellCapabilityDeclared(CAP)).toBe(true)
		expect(request.mock.calls[0]).toEqual(['shellCapabilities', {}, expect.any(Number)])
		ackFor({ ok: true }, { ok: true, result: { capabilities: ['other'] } })
		expect(await shellCapabilityDeclared(CAP)).toBe(false)
		ackFor({ ok: true }, { ok: true, result: { capabilities: [CAP] } })
		expect(await shellCapabilityDeclared(CAP)).toBe(true)
	})

	it('an old shell (unknown_command), a timeout, or no channel is not declared; no hello is used', async () => {
		ackFor({ ok: true }, { ok: false, error: 'unknown_command' })
		expect(await shellCapabilityDeclared(CAP)).toBe(false)
		ackFor({ ok: true }, { ok: false, error: 'timeout' })
		expect(await shellCapabilityDeclared(CAP)).toBe(false)
		request.mockReset()
		hasShell.mockReturnValue(false)
		expect(await shellCapabilityDeclared(CAP)).toBe(false)
		expect(request).not.toHaveBeenCalled()
		expect(probe).not.toHaveBeenCalled()
	})
})

describe('iOS adapter (injected capability table, CashTreesIOS actions, cashtreesios answers)', () => {
	const setIos = (caps: unknown, fns: Record<string, unknown>) => {
		;(globalThis as { __host?: string }).__host = 'ios'
		;(window as unknown as { __CT_IOS_CAPS__?: unknown }).__CT_IOS_CAPS__ = caps
		;(window as unknown as { CashTreesIOS?: unknown }).CashTreesIOS = fns
	}
	const answer = (detail: Record<string, unknown>) => window.dispatchEvent(new CustomEvent('cashtreesios', { detail }))

	it.each([[{ [CAP]: true }], [[CAP]], [new Set([CAP])]])('reads the capability from the injected table (%j)', async (caps) => {
		setIos(caps, {})
		expect(await shellCapabilityDeclared(CAP)).toBe(true)
		expect(probe).not.toHaveBeenCalled()
	})

	it.each([[undefined], [{}], [{ [CAP]: false }], [['other']], [{ 'pwa.embedded-ota.v1': true }]])('the capability is missing in %j', async (caps) => {
		setIos(caps, {})
		expect(await shellCapabilityDeclared(CAP)).toBe(false)
	})

	it('calls CashTreesIOS.secureScreen with exactly the request fields and takes the cashtreesios answer', async () => {
		const fn = jest.fn(() => queueMicrotask(() => answer({ action: 'secureScreen', ok: true })))
		setIos({ [CAP]: true }, { secureScreen: fn })
		expect(await iosShellAction('secureScreen', { on: true })).toEqual({ ok: true })
		expect(fn).toHaveBeenCalledWith({ on: true })
		expect(request).not.toHaveBeenCalled()
	})

	it('an answer for another action is ignored; a missing function is capability_missing', async () => {
		setIos({ [CAP]: true }, { secureScreen: () => queueMicrotask(() => { answer({ action: 'accountCreateRegister', ok: false, error: 'bad_args' }); answer({ action: 'secureScreen', ok: true }) }) })
		expect(await iosShellAction('secureScreen', { on: true })).toEqual({ ok: true })
		setIos({ [CAP]: true }, {})
		expect(await iosShellAction('secureScreen', { on: true })).toEqual({ ok: false, reason: 'capability_missing' })
	})
})
