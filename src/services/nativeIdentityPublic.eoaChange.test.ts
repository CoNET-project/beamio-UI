/**
 * The native public EOA becoming known tells the subscribers (the history read of a shell is evaluated again at that moment, also when the
 * page's profiles have not changed since). SYNTHETIC values.
 */
jest.mock('./nativeChatRouteRegister', () => ({ probeNativeCapabilities: jest.fn(), requestNativeAck: jest.fn() }))

import { probeNativeCapabilities, requestNativeAck } from './nativeChatRouteRegister'
import { readNativeIdentityPublic, onShellPublicEoaChange, shellPublicEoaOrEmpty } from './nativeIdentityPublic'
import fs from 'fs'
import path from 'path'

const EOA = '0x9858effd232b4033e47d90003d41ec34ecaeda94'
const OTHER = '0x1111111111111111111111111111111111111111'
const ok = (eoa: string) => ({ kind: 'payload', payload: { type: 'ack', ok: true, result: { eoa, accountKey: `${eoa}:default`, pgpReady: false } } })

describe('onShellPublicEoaChange', () => {
	beforeEach(() => {
		;(probeNativeCapabilities as jest.Mock).mockReset().mockResolvedValue({ answered: true, capabilities: ['identity.kpresent.v1'] })
		;(requestNativeAck as jest.Mock).mockReset()
	})
	it('fires when an identityPublic answer makes the EOA known or changes it, not when it is the same again', async () => {
		const seen: string[] = []
		const off = onShellPublicEoaChange(() => seen.push(shellPublicEoaOrEmpty()))
		;(requestNativeAck as jest.Mock).mockResolvedValue(ok(EOA))
		await readNativeIdentityPublic()
		expect(seen).toEqual([EOA])
		await readNativeIdentityPublic()
		expect(seen).toEqual([EOA])
		;(requestNativeAck as jest.Mock).mockResolvedValue(ok(OTHER))
		await readNativeIdentityPublic()
		expect(seen).toEqual([EOA, OTHER])
		off()
		;(requestNativeAck as jest.Mock).mockResolvedValue(ok(EOA))
		await readNativeIdentityPublic()
		expect(seen).toEqual([EOA, OTHER])
	})
	it('a listener that throws does not break the read', async () => {
		const off = onShellPublicEoaChange(() => {
			throw new Error('x')
		})
		;(requestNativeAck as jest.Mock).mockResolvedValue(ok('0x2222222222222222222222222222222222222222'))
		await expect(readNativeIdentityPublic()).resolves.toMatchObject({ kind: 'ok' })
		off()
	})
})

describe('App: the history read gate is evaluated again when the native EOA is known', () => {
	it('the effect depends on a tick bumped by onShellPublicEoaChange', () => {
		const app = fs.readFileSync(path.join(__dirname, '..', 'App.tsx'), 'utf8')
		expect(app).toContain('useEffect(() => onShellPublicEoaChange(() => setNativeEoaTick((n) => n + 1)), [])')
		expect(app).toContain('[historyKeyPresent, workerEpoch, shellStartedTick, nativeEoaTick, profiles, corpusAccountOf, chatLockedNow]')
	})

	describe('voice V4 UI-ready compensation', () => {
		const app = fs.readFileSync(path.join(__dirname, '..', 'App.tsx'), 'utf8')
		const callbackStart = app.indexOf('const offIdentity=onShellPublicEoaChange(()=>{')
		const callbackEnd = app.indexOf('\n\t\t})\n\t\tbindPendingForCurrentAccount()', callbackStart)
		const callback = app.slice(callbackStart, callbackEnd)
		const compensationStart = callback.indexOf('const compensateUiReady=')
		const compensation = callback.slice(compensationStart)

		it('event first, then the first valid EOA: records the current unlock generation and adds only the missing UI-ready half', () => {
			// uiReadyFor(eoa) is uiReadyAccount===eoa && readyFor(eoa); the boot listener supplies readyFor independently of the page identity.
			const unlockStart = app.indexOf('const onUiUnlocked=()=>{')
			const unlockEnd = app.indexOf('\n\t\t}', unlockStart)
			const unlock = app.slice(unlockStart, unlockEnd)
			expect(unlock).toContain('unlockGeneration+=1')
			expect(unlock).toContain('unresolvedUiReadyGeneration=null')
			expect(unlock).toContain('if(!eoa)unresolvedUiReadyGeneration=unlockGeneration')
			expect(compensation).toContain("previousEoa==='' && /^0x[0-9a-f]{40}$/.test(nextEoa)")
			expect(compensation).toContain('unresolvedUiReadyGeneration===unlockGeneration')
			expect(callbackStart).toBeGreaterThanOrEqual(0)
			expect(callbackEnd).toBeGreaterThan(callbackStart)
			expect(compensationStart).toBeGreaterThanOrEqual(0)
			expect(compensation).toContain('nativeVoiceV4Bridge.noteUiReady(nextEoa)')
			expect(compensation).toContain('bindPendingForCurrentAccount()')
			expect(compensation.indexOf('nativeVoiceV4Bridge.noteUiReady(nextEoa)')).toBeLessThan(compensation.indexOf('bindPendingForCurrentAccount()'))
			expect(compensation).toContain('void resumeNativeV4Answer(nextEoa)')
		})

		it('identity already known at unlock does not satisfy the empty-to-valid transition', () => {
			expect(compensation).toContain("previousEoa==='' && /^0x[0-9a-f]{40}$/.test(nextEoa)")
			expect(compensation).not.toContain('nativeVoiceV4Bridge.noteUiReady(eoa)')
		})

		it('account changes clear any unresolved marker so it cannot cross accounts', () => {
			expect(callback).toContain('if(observedEoa && nextEoa!==observedEoa) unresolvedUiReadyGeneration=null')
		})

		it('a relock advances the generation and clears the unresolved marker; the identity callback also requires unlocked chat access', () => {
			const lockStart = app.indexOf('const offChatAccess = subscribeChatAccess(() => {')
			const lockEnd = app.indexOf('\n\t\t})', lockStart)
			const lock = app.slice(lockStart, lockEnd)
			expect(lock).toContain('unlockGeneration+=1')
			expect(lock).toContain('unresolvedUiReadyGeneration=null')
			expect(lock).toContain('nativeVoiceV4Bridge.noteUiLocked()')
			expect(compensation).toContain('!getChatAccessState().locked')
		})

		it('keeps the boot ready listener singular and leaves native bridge behavior unchanged', () => {
			const index = fs.readFileSync(path.join(__dirname, '..', 'index.tsx'), 'utf8')
			expect(index.match(/installNativeVoiceV4ReadyListener\(\)/g)).toHaveLength(1)
			expect(app).not.toContain('installNativeVoiceV4ReadyListener()')
			expect(app).toContain('if (!uiReady()) return')
		})
	})
})
