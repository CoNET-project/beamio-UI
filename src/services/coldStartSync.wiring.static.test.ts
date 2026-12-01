/**
 * @jest-environment node
 */
/**
 * C20 wiring (static): the first /home entry, the passcode route and the pending-sync passcode are connected where they must be.
 * Reads the source only; behaviour is covered by coldStartSync.test.ts and the mapping tests.
 */
import { readFileSync } from 'fs'
import { join } from 'path'

const src = (rel: string): string => readFileSync(join(__dirname, '..', rel), 'utf8')

describe('C20 wiring of the cold-start sync', () => {
	it('Home runs the first-entry sync after Path A decides (once per process)', () => {
		const home = src('components/Home/Home.tsx')
		expect(home).toMatch(/runFirstHomeSyncOnce\(\)/)
		expect(home).toMatch(/awaitPathA: \(\) => runColdStartHomeHandoffOnce\(\)/)
	})

	it('AppEntryGate registers the first-entry handler and routes a valid cipher through decideValidCipherRoute', () => {
		const gate = src('components/AppEntryGate.tsx')
		expect(gate).toMatch(/setFirstHomeSyncHandler\(/)
		expect(gate).toMatch(/decideValidCipherRoute\(/)
		expect(gate).toMatch(/decideFirstHomeSync\(/)
	})

	it('AppEntryGate cipher sync carries the passcode on the resend and records the outcome', () => {
		const gate = src('components/AppEntryGate.tsx')
		expect(gate).toMatch(/shellMnemonicSync\.syncCipher\(payload\.cipher, payload\.eoa, payload\.passcode\)/)
		expect(gate).toMatch(/afterCipherSync\(/)
		expect(gate).toMatch(/setSyncPendingHandler\(\(cipher, eoa, passcode\)/)
	})

	it('the unlock cipher sync records its outcome and hands a failed sync over with its passcode', () => {
		const lock = src('components/PasscodeLockScreen.tsx')
		expect(lock).toMatch(/afterCipherSync\(/)
		expect(lock).toMatch(/handOffSyncPending\(/)
	})

	it('the passcode sync_pending hand-offs in beamio.ts carry the passcode, not the bare cipher', () => {
		const beamio = src('services/beamio.ts')
		expect(beamio).toMatch(/handOffPendingSet\(res\.cipher, passcode\)/)
		expect(beamio).toMatch(/handOffPendingSet\(res\.cipher, newPasscode\)/)
		expect(beamio).not.toMatch(/handOffPendingSet\(res\.cipher\)/)
	})
})
