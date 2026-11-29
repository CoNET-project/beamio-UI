/**
 * @jest-environment node
 */
/** What follows a native recovery that answered ok: the pre-read is asked and waited for, the exit ends once, a repeated answer does nothing, and nothing continues after the exit was left. */
import { createAfterNativeRecovery } from './afterNativeRecovery'
import type { MnemonicPreread } from './nativeRecovery'

const rig = (answer: MnemonicPreread) => {
	const calls: string[] = []
	let release: () => void = () => undefined
	const gate = new Promise<void>((r) => { release = r })
	let releaseAdopt: () => void = () => undefined
	const adopting = new Promise<void>((r) => { releaseAdopt = r })
	const flow = createAfterNativeRecovery({
		ask: async () => { calls.push('ask'); await gate; return answer },
		adopt: async () => { calls.push('adopt'); await adopting },
		endExit: () => calls.push('end'),
		showCipher: () => calls.push('cipher'),
		reachWallet: () => calls.push('wallet'),
		failed: () => calls.push('failed'),
	})
	const tick = () => new Promise((r) => setImmediate(r))
	return { calls, flow, release: async () => { release(); await tick(); await tick() }, releaseAdopt: async () => { releaseAdopt(); await tick(); await tick() } }
}
const phrase: MnemonicPreread = { kind: 'valid', eoa: '0xa', phrase: 'p' }

describe('after a native recovery', () => {
	it('waits for the pre-read before it ends the exit; a phrase is adopted first; then the wallet is asked', async () => {
		const r = rig(phrase)
		expect(r.flow.start()).toBe(true)
		expect(r.calls).toEqual(['ask'])
		await r.release()
		expect(r.calls).toEqual(['ask', 'adopt'])
		await r.releaseAdopt()
		expect(r.calls).toEqual(['ask', 'adopt', 'end', 'wallet'])
	})
	it('a repeated ok answer starts nothing again, while waiting or afterwards', async () => {
		const r = rig(phrase)
		r.flow.start()
		expect(r.flow.start()).toBe(false)
		await r.release(); await r.releaseAdopt()
		expect(r.flow.start()).toBe(false)
		expect(r.calls).toEqual(['ask', 'adopt', 'end', 'wallet'])
	})
	it('left while the pre-read is out: a later answer is not adopted and nothing navigates', async () => {
		const r = rig(phrase)
		r.flow.start(); r.flow.cancel()
		await r.release()
		expect(r.calls).toEqual(['ask'])
	})
	it('left while the phrase is being written: the exit is not ended and the wallet is not asked', async () => {
		const r = rig(phrase)
		r.flow.start(); await r.release(); r.flow.cancel(); await r.releaseAdopt()
		expect(r.calls).toEqual(['ask', 'adopt'])
	})
	it('a ciphertext answer ends the exit and shows the passcode page, without asking the wallet', async () => {
		const r = rig({ kind: 'cipher', cipher: {} })
		r.flow.start(); await r.release()
		expect(r.calls).toEqual(['ask', 'end', 'cipher'])
	})
	it('no usable answer: the exit ends and the wallet is asked, as before', async () => {
		const r = rig({ kind: 'unknown' })
		r.flow.start(); await r.release()
		expect(r.calls).toEqual(['ask', 'end', 'wallet'])
	})
})
