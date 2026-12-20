/**
 * @jest-environment node
 *
 * S2 (H27 approved): the one background channel's state, held in pwaSyncRestoreGate.ts. Synthetic values only.
 * The seq is admitted only when it is not older than the highest one sent in this page session; a generation bump (sign-out or sign-in)
 * makes the replies of the older generation stale; the in-flight flag is true while a send through the gate has not settled.
 */
import { admitSeq, bumpSyncGeneration, currentSyncGeneration, pwaSyncInFlight, throughPwaSyncGate } from './pwaSyncRestoreGate'
import { clearShellSignedOut, isShellSignedOut, markShellSignedOut } from './shellSignedOutMarker'

describe('S2: seq admission', () => {
	it('an equal seq is a retry and is admitted; a newer one is admitted', () => {
		const base = 1_000_000 + Math.floor(Math.random() * 1000)
		expect(admitSeq(base)).toBe(true)
		expect(admitSeq(base)).toBe(true)
		expect(admitSeq(base + 1)).toBe(true)
	})

	it('a seq older than the highest one sent is refused (regression rejected)', () => {
		const base = 2_000_000 + Math.floor(Math.random() * 1000)
		expect(admitSeq(base + 10)).toBe(true)
		expect(admitSeq(base + 9)).toBe(false)
	})

	it('a non-integer or zero seq is refused', () => {
		expect(admitSeq(0)).toBe(false)
		expect(admitSeq(1.5)).toBe(false)
	})
})

describe('S2: generation', () => {
	it('a sign-out bumps the generation, and so does a clear', () => {
		const g0 = currentSyncGeneration()
		markShellSignedOut()
		expect(currentSyncGeneration()).toBeGreaterThan(g0)
		expect(isShellSignedOut()).toBe(true)
		const g1 = currentSyncGeneration()
		clearShellSignedOut()
		expect(currentSyncGeneration()).toBeGreaterThan(g1)
		expect(isShellSignedOut()).toBe(false)
	})

	it('a direct bump is visible to a captured generation', () => {
		const captured = currentSyncGeneration()
		bumpSyncGeneration()
		expect(currentSyncGeneration()).not.toBe(captured)
	})
})

describe('S2: in-flight flag', () => {
	it('is true while a send through the gate has not settled, and false after it settles', async () => {
		expect(pwaSyncInFlight()).toBe(false)
		let release: () => void = () => undefined
		const pending = throughPwaSyncGate(() => new Promise<void>((resolve) => { release = resolve }))
		expect(pwaSyncInFlight()).toBe(true)
		release()
		await pending
		expect(pwaSyncInFlight()).toBe(false)
	})
})
