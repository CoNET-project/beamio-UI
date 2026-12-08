/**
 * @jest-environment node
 */
// Source check (no render): the gate has no step after a native recovery; the exit and its listener are removed.
// The PWA owns recovery codes; no native recovery call remains in the gate.
import { readFileSync } from 'fs'
import { join } from 'path'

const gate = readFileSync(join(__dirname, 'AppEntryGate.tsx'), 'utf8')

describe('after a verified native recovery is retired', () => {
	it('the gate asks no pre-read and adopts nothing after a native recovery', () => {
		expect(gate).not.toContain('createAfterNativeRecovery({')
		expect(gate).not.toMatch(/createAfterNativeRecovery|onNativeRecoveryResult/)
		expect(gate).not.toMatch(/nativeRecovery(Open|Submit|Cancel|Result|CopyKey)|recoveryOpenErrorKey/)
		expect(gate).not.toContain('adopt: (pre) => adoptValidPreread(pre, newStartReqId()),')
		expect(gate).not.toContain('showCipher: (cipher) => showPrereadCipher(cipher, newStartReqId()),')
	})
	it('the gate submits nothing to the native recovery and opens none', () => {
		expect(gate).not.toMatch(/nativeRecoverySubmit|nativeRecoveryOpen|createAfterNativeRecovery/)
	})
})
