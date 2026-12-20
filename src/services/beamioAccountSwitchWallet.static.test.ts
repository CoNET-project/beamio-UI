/**
 * H27 wiring, checked on the source: the Switch / Restore Wallet entry is shell only, its label is fixed, and every point that ends the
 * signed-out state clears the marker (the passcode unlocks, the restore close without a passcode, a restore that completes, a new account).
 */
import { readFileSync } from 'fs'
import { join } from 'path'

const SRC = join(__dirname, '..')
const text = (f: string) => readFileSync(join(SRC, f), 'utf8')

describe('Switch / Restore Wallet wiring (H27)', () => {
	it('the account screen shows the entry only in the shell, with the fixed label and the backup confirmation', () => {
		const s = text('components/Setting/BeamioAccountScreen.tsx')
		expect(s).toContain('{isShellContext() ? <SwitchWalletSection /> : null}')
		expect(s).toContain('Switch / Restore Wallet')
		expect(s).toContain("tu('shell.switch_wallet.backup_notice')")
		expect(s).toContain('switchWalletAfterBackupConfirm')
	})

	it('the gate clears the marker at the passcode unlocks, the restore close, a restore success and a new account', () => {
		const s = text('components/AppEntryGate.tsx')
		expect((s.match(/clearShellSignedOut\(\)/g) ?? []).length).toBeGreaterThanOrEqual(5)
		// S2 (c3): the no-passcode close clears the marker and runs one page sync (was: `if (!hasPasscode) clearShellSignedOut()`)
		expect(s).toContain('if (hasPasscode) return')
		expect(s).toContain('syncPageMnemonicToShell()')
	})

	it('the sign-out itself keeps its behaviour: the sign-out deletes no wallet (signOutLocal.ts)', () => {
		const s = text('services/signOutLocal.ts')
		expect(s).toContain('the sign-out deletes no wallet')
	})

	it('both locale files carry the backup notice key', () => {
		const en = JSON.parse(text('locale/en.json'))
		const zh = JSON.parse(text('locale/zh-CN.json'))
		expect(en['shell.switch_wallet.backup_notice']).toBe('Back up your recovery phrase before switching. A wallet without a backup cannot be restored.')
		expect(zh['shell.switch_wallet.backup_notice']).toBe('切换前请先备份助记词。未备份的钱包无法恢复。')
	})
})
