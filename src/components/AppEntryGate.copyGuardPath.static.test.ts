/**
 * @jest-environment node
 *
 * The native page-copy write goes through the page writer's guard path (retain, write, read back, replace).
 * The gate has no direct store of the record: a direct store would bypass the guard. Static check on the gate source.
 */
import { readFileSync } from 'fs'
import { join } from 'path'

const gate = readFileSync(join(__dirname, 'AppEntryGate.tsx'), 'utf8')

describe('the native page-copy write goes through the guard path, never a direct store', () => {
	it('the gate does not call storeSystemDataAndWait (no direct store bypass)', () => {
		expect(gate).not.toContain('storeSystemDataAndWait')
	})

	it('the native page-copy write is persistPageIdbMnemonic with the blob record, and a guard refusal enters on the copy account in memory', () => {
		expect(gate).toContain('persistPageIdbMnemonic(writtenRecord, answer.mnemonic, eoa, { replaceDamaged: true })')
		expect(gate).toContain("verdict === 'refused_other_account' || verdict === 'unknown_before' || verdict === 'refused_invalid_existing'")
	})
})
