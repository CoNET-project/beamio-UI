/**
 * @jest-environment node
 */
/**
 * C21 wiring (static): every end of a passcode hold is connected (review r11, decision 18), the resend checks the current ciphertext,
 * and the first-entry loop on /home is the cancellable loop. Behaviour is covered by coldStartSync.c21.test.ts.
 */
import { readFileSync } from 'fs'
import { join } from 'path'

const src = (rel: string): string => readFileSync(join(__dirname, '..', rel), 'utf8')

describe('C21 wiring of the passcode hold release and the cancellable first-entry loop', () => {
	it('the lock-screen cipher sync records its outcome (terminal refusals release the hold)', () => {
		const lock = src('components/PasscodeLockScreen.tsx')
		expect(lock).toMatch(/afterCipherSync\(eoa, String\(cipher\.ct \?\? ''\), passcode, outcome\)/)
	})

	it('the gate resend checks the current ciphertext before it sends a held passcode', () => {
		const gate = src('components/AppEntryGate.tsx')
		expect(gate).toMatch(/decideHeldCipherSend\(/)
		expect(gate).toMatch(/readPageCipherEnvelope\(/)
		expect(gate).toMatch(/heldPasscodeFor\(eoa, ct\)/)
	})

	it('a pending hand-over goes through the hold with the ciphertext it belongs to', () => {
		const beamio = src('services/beamio.ts')
		expect(beamio).toMatch(/handOffWithPasscodeHold\(/)
	})

	it('a successful passcode set, change or disable releases every hold; a logout releases every hold', () => {
		const beamio = src('services/beamio.ts')
		const releases = beamio.match(/releaseAllPasscodeHolds\(\)/g) ?? []
		expect(releases.length).toBeGreaterThanOrEqual(3)
		expect(src('services/signOutLocal.ts')).toMatch(/releaseAllPasscodeHolds\(\)/)
	})

	it('the Home first-entry loop is the cancellable loop and its cleanup is the returned cancel', () => {
		const home = src('components/Home/Home.tsx')
		expect(home).toMatch(/startFirstHomeLoop\(/)
		expect(home).toMatch(/return startFirstHomeLoop\(/)
	})
})
