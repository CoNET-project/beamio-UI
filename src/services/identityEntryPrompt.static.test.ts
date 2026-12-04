/**
 * The central identity guard raises the shared prompt, and the gate mounts it once. Reads the sources.
 */
import fs from 'fs'
import path from 'path'

const guard = fs.readFileSync(path.join(__dirname, 'shellChatCapability.ts'), 'utf8')
const gate = fs.readFileSync(path.join(__dirname, '..', 'components', 'ShellChatUnavailableNotice.tsx'), 'utf8')
const appGate = fs.readFileSync(path.join(__dirname, '..', 'components', 'AppEntryGate.tsx'), 'utf8')

describe('the shared identity prompt is wired at the central guard and the gate', () => {
	it('shellChatBlockedNow raises the prompt when it blocks', () => {
		expect(guard).toContain("import { notifyIdentityEntryBlocked } from './identityEntryPrompt'")
		expect(guard).toContain('if (blocked) notifyIdentityEntryBlocked()')
	})

	it('the Chat gate mounts the prompt inside the Chat route children, with no modal replacement', () => {
		expect(gate).toContain("import IdentityEntryPrompt from './IdentityEntryPrompt'")
		expect(gate.split('<IdentityEntryPrompt inline />').length - 1).toBe(1)
		expect(gate).toContain('{children}')
		expect(gate).not.toContain('return <ShellChatUnavailableNotice />')
		expect(appGate).toContain('!onChatRoute && !storageUnavailable && !(splashVisible && startupRetryOffered) && <IdentityEntryPrompt />')
	})
})
