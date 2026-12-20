/**
 * S4 (H27 c3): the gate's branches 6–10 were removed after git grep showed no production caller of their state sources:
 *   6 UI state identity_pending (no setShellChatUiState('identity_pending') in src), 7 identityPending (setShellIdentityPending(true) only in tests),
 *   8 and 9 first-identity setup (setFirstIdentitySetup has no caller outside tests), 10 firstIdentity (setShellFirstIdentity has no caller).
 * The homeHandoff full-page branch and the isHomeHandoffBlockingChat comment are kept (checked here).
 * These tests replace the retired assertions: ShellChatGate.firstIdentity (setting up, failed), shellIdentitySource.static (identityPending order),
 * PgpFirstIdentityNotice.static (first-identity entry).
 */
import { readFileSync } from 'fs'
import { join } from 'path'

const SRC = join(__dirname, '..')
const gateSrc = readFileSync(join(SRC, 'components/ShellChatUnavailableNotice.tsx'), 'utf8')
const gate = gateSrc.slice(gateSrc.indexOf('export function ShellChatGate('))

describe('ShellChatGate: dead branches 6–10 are gone, the home handoff full-page branch stays', () => {
	it('no branch for identity_pending, identityPending, first-identity setup or firstIdentity', () => {
		for (const token of ['identity_pending', 'identityPending', 'firstIdentity', 'setup', 'PgpFirstIdentityNotice', 'ShellIdentityRetryNotice', 'FirstIdentitySettingUpNotice', 'FirstIdentityFailedNotice']) {
			expect([token, gate.includes(token)]).toEqual([token, false])
		}
	})

	it('the home handoff full-page branch is kept as it was', () => {
		expect(gate).toContain("if (homeHandoff.kind === 'pending' || homeHandoff.kind === 'syncing' || homeHandoff.kind === 'failed' || homeHandoff.kind === 'awaiting_init') return <HomeBridgeHandoffNotice />")
	})

	it('the in-page notices are the four live states, in the same order (closed, retries, offline, unavailable)', () => {
		const i = gate.indexOf('const inPage =')
		const block = gate.slice(i, i + 400)
		expect(block.indexOf('<ShellIdentityClosedNotice />')).toBeLessThan(block.indexOf('<ShellRetryExhaustedNotice />'))
		expect(block.indexOf('<ShellRetryExhaustedNotice />')).toBeLessThan(block.indexOf('<ShellOfflineRetryNotice />'))
		expect(block.indexOf('<ShellOfflineRetryNotice />')).toBeLessThan(block.indexOf('<ShellChatUnavailableNotice />'))
	})

	it('the chat is mounted: the gate renders its children in every in-page case', () => {
		expect(gate).toContain('{children}')
		expect(gate.split('{children}').length - 1).toBeGreaterThanOrEqual(2)
	})

	it('the home handoff comment in homeBridgeHandoff.ts is unchanged (line 110 area)', () => {
		const h = readFileSync(join(SRC, 'services/homeBridgeHandoff.ts'), 'utf8')
		expect(h).toContain('isHomeHandoffBlockingChat')
	})
})
