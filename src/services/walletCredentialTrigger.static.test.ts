/**
 * The page copy from the native wallet: the gate asks walletCredential only when the native wallet is ready and the page
 * holds no wallet record, and it stores nothing else. Reads the gate source.
 */
import { readFileSync } from 'fs'
import { join } from 'path'

const gate = readFileSync(join(__dirname, '..', 'components', 'AppEntryGate.tsx'), 'utf8')

describe('the page copy is restored only when the native wallet is ready and the page record is empty', () => {
	// The "ready branch restores the page copy in the background (no await)" pin was deleted on purpose: removed the init-level
	// call `void restorePageCopy(native.eoa)` with the walletStatus ready route. A valid pre-read now restores through decidePrereadEntry
	// (copyValidatedEntry.ts), which awaits a bounded page read; that is not the background restore this pin guarded.
	// Rewritten for the current rule (1c): the restore writes the blob and the restored mnemonic together, through the record's own write
	// path (wrapForDisk inside persistPageIdbMnemonic), then reads it back. The mnemonic is a plain field only in memory.
	it('the restore asks for the credential only after an empty page record, writes the blob with the mnemonic, and reads it back', () => {
		const start = gate.indexOf('const restorePageCopy = async')
		// the slice ends at the next function (prepareShellEntry), so it holds the restore only
		const body = gate.slice(start, gate.indexOf('const prepareShellEntry = async', start))
		// the order anchor exists in the restore and comes before the credential is asked
		const anchor = body.indexOf("if (copyPreHoldAction(stored, eoa) === 'native') return 'none'")
		const ask = body.indexOf('readWalletCredential()')
		expect(anchor).toBeGreaterThan(-1)
		expect(ask).toBeGreaterThan(-1)
		expect(anchor).toBeLessThan(ask)
		expect(body).toContain('recoveredPageRecord(seed, answer.mnemonic, answer.blob)')
		expect(body).toContain('persistPageIdbMnemonic(writtenRecord, answer.mnemonic, eoa, { replaceDamaged: true })')
		expect(body).not.toContain('storeSystemDataAndWait')
		expect(body).not.toContain('readStoredRecordForVerify')
		// code only: comment lines may name the mnemonic (the native-lock comment inside the body does); a plain mnemonic field in code is refused
		const code = body.split('\n').filter((l) => !/^\s*(\/\/|\/\*|\*)/.test(l)).join('\n')
		expect(code).not.toMatch(/mnemonic\s*:/)
	})
})
