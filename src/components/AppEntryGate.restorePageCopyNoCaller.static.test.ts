/**
 * restorePageCopy has no caller in the gate: it is kept as dead code, and its name appears once, at its definition. A call added later
 * must change this pin, which makes the change pass a review of what the copy write does with the write gate and the copy guard.
 * Reads the gate source.
 */
import { readFileSync } from 'fs'
import { join } from 'path'

const gate = readFileSync(join(__dirname, 'AppEntryGate.tsx'), 'utf8')

describe('restorePageCopy has no caller in the gate', () => {
	it('the name appears once in the gate source (its definition)', () => {
		expect(gate.match(/\brestorePageCopy\b/g)?.length).toBe(1)
	})
})
