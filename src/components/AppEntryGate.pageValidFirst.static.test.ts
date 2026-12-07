/**
 * @jest-environment node
 *
 * D142 c9 (J498 四 (b)): a valid page mnemonic is the one current account. The page-valid branch runs on the page read, before any
 * native pre-read or native status is asked; the native answer does not take part. Static order check on the start function.
 */
import { readFileSync } from 'fs'
import { join } from 'path'

const src = readFileSync(join(__dirname, 'AppEntryGate.tsx'), 'utf8')

describe('D142 c9 (b): the valid page mnemonic is page-valid first; the native pre-read does not take part', () => {
	it('from the start of this round (beginStart) to the valid page branch, no native pre-read or status read is made', () => {
		const anchor = src.indexOf('if (resume === null) beginStart(reqId)')
		const valid = src.indexOf("if (first.kind === 'valid') {", anchor)
		expect(anchor).toBeGreaterThan(0)
		expect(valid).toBeGreaterThan(anchor)
		const between = src.slice(anchor, valid)
		expect(between).not.toMatch(/queryNativeMnemonicPreread|queryNativeWalletStatus|queryNativeWalletState|readWalletEoaAddress/)
	})

	it('the valid page branch opens the page-valid write permit and names the native side as not asked', () => {
		const valid = src.indexOf("if (first.kind === 'valid') {")
		expect(valid).toBeGreaterThan(0)
		const branch = src.slice(valid, valid + 700)
		expect(branch).toContain("setWritePermit('page_valid_mnemonic'")
		expect(branch).toContain('the native side is not asked')
	})
})
