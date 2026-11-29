/**
 * @jest-environment node
 */
// Source check (no render): the gate's step after a native recovery asks the pre-read again with no limit of its own, adopts a phrase through the same checked write as at start, and adds no way of its own to make
// the native side hand a phrase over. The order of the steps, once-only and cancellation are behaviour tests of services/afterNativeRecovery.ts.
import { readFileSync } from 'fs'
import { join } from 'path'

const gate = readFileSync(join(__dirname, 'AppEntryGate.tsx'), 'utf8')
const from = gate.indexOf('const after = createAfterNativeRecovery({')
const handler = gate.slice(from, gate.indexOf('}, [storageUnavailable])', from))

describe('after a verified native recovery', () => {
	it('asks the pre-read itself and adopts through the start adoption', () => {
		expect(from).toBeGreaterThan(0)
		expect(handler).toContain('await queryNativeMnemonicPreread()')
		expect(handler).not.toContain('readPrereadCapped')
		expect(handler).toContain('adopt: (pre) => adoptValidPreread(pre, newStartReqId()),')
		expect(handler).toContain('showCipher: (cipher) => showPrereadCipher(cipher, newStartReqId()),')
	})
	it('the step submits nothing to the native recovery and opens none', () => {
		expect(handler).not.toMatch(/nativeRecoverySubmit|nativeRecoveryOpen/)
	})
})
