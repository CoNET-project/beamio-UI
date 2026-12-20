/**
 * @jest-environment node
 *
 * Static checks for: the restore result that is ok keeps the public address; the gate shows the retry state before
 * the PGP notice. Reads source only; no key material.
 */
import fs from 'fs'
import path from 'path'

const read = (rel: string) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8')

describe('the public address is kept only on an ok native recovery exit or a created account', () => {
	it(' the page restore screen no longer takes a native result: the address is kept by the entry gate\'s native recovery exit on ok (rememberNativeEoa, which persists it), with no reload', () => {
		// the restore screen restores in the page; it has no native result listener and keeps no native address
		const screenCode = read('pages/Home/RestoreWalletUnifiedScreen.tsx').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')
		expect(screenCode).not.toMatch(/onNativeRecoveryResult|rememberNativeEoa/)
		const gate = read('components/AppEntryGate.tsx')
		expect(gate).not.toMatch(/onNativeRecoveryResult|nativeRecoveryCopyKey|rememberNativeEoa/)
		expect(read('services/homeBridgeHandoff.ts')).toMatch(/rememberNativeEoa\(current\.eoa\)/)
		expect(read('services/homeBridgeHandoff.ts')).toMatch(/rememberNativeEoa\(p\.eoa\)/)
		expect(gate).not.toMatch(/if \(code === 'ok'\) \{[\s\S]{0,600}window\.location\.reload\(\)/)
		expect(read('services/nativeWallet.ts')).toMatch(/export function rememberNativeEoa[\s\S]*?persistShellEoa\(nativeEoaHint\)/)
	})
})

describe('the gate shows the retry state before the PGP notice', () => {
	// S4 (H27 c3): RETIRED (ShellChatGate checks identityPending…): the branch it asserted is removed (dead, see ShellChatGate.deadBranches.static.test.ts).
})
