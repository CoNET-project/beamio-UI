/**
 * @jest-environment node
 *
 * The gate with the identity capability missing: the start waits (no passcode page, no native read for a local home, no import page).
 * A static check of the source; the behaviour is covered by the native init test.
 * 0.53.39: the local home on the native public address was removed on purpose (it must not be reachable), so its pins are gone.
 */
import { readFileSync } from 'fs'
import { join } from 'path'

const gate = readFileSync(join(__dirname, 'AppEntryGate.tsx'), 'utf8')

describe('the gate with the identity capability missing', () => {
	it('probes the capability once per branch; the unknown page branch returns before the confirmed-read probe', () => {
		// two probe sites, one per branch: the unknown page read (it returns after its own answer) and the confirmed page read
			// ks1 #36 (2026-12-08): the page-read branch probes as `cadenceOwnsHello ? 'unanswered' : await shellIdentityState()` (D142 C5 (ii)); match both forms.
				const probeRe = /identity = (?:cadenceOwnsHello \? 'unanswered' : )?await shellIdentityState\(\)/g
				const probes: number[] = []
			for (let m = probeRe.exec(gate); m !== null; m = probeRe.exec(gate)) probes.push(m.index)
			expect(probes).toHaveLength(2)
			const unknownAt = gate.indexOf("if (first.kind === 'unknown') {")
			expect(unknownAt).toBeGreaterThan(0)
			expect(probes[0]).toBeGreaterThan(unknownAt)
			expect(probes[1]).toBeGreaterThan(probes[0])
			expect(gate.slice(probes[0], probes[1])).toMatch(/goOnboarding\(false\)\n\s*return\n\s*\}/)
	})

	it('shows no passcode page while the capability is missing: the undeclared identity returns before the judgement that unlocks', () => {
		const identityAt = gate.indexOf('if (!identityDeclared) {')
		const unlockAt = gate.indexOf("if (judged.action === 'unlock') {")
		expect(identityAt).toBeGreaterThan(0)
		expect(unlockAt).toBeGreaterThan(identityAt)
	})

	it('never reads the native address and never shows the import page while the capability is missing: the start waits', () => {
		const at = gate.indexOf('if (!identityDeclared) {')
		// window widened to the block's end (the pre-read): the 0.53.39 bridge-trust comment and deadline lines (3) lengthened it
		const block = gate.slice(at, gate.indexOf('const resumedAnswer = resume', at))
		expect(block).toContain('startupWait(')
		expect(block).toContain('return')
		expect(block).not.toContain('readWalletEoaAddress')
		expect(block).not.toContain('showStorageUnavailable')
	})
})
