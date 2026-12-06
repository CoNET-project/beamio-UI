/**
 * @jest-environment node
 */
/**
 * The shell's new-account registration and first-identity status code: the page generates no key, forwards what the native layer gave, keeps
 * the password in one call, and the create page hands it over before any other create step. Source pins.
 */
import * as fs from 'fs'
import * as path from 'path'

const src = (rel: string) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8')
const NEW_FILES = ['services/accountCreateRegister.ts', 'services/firstIdentityStatus.ts', 'services/firstIdentityReaction.ts', 'services/shellFirstIdentitySetup.ts', 'components/RecoverCodeNotice.tsx', 'utils/accountCreateRegisterFlag.ts']

describe('no key generation or derivation in the shell registration code', () => {
	for (const f of NEW_FILES) {
		it(`${f} has no generateKeyPair, openpgp, fromPhrase, createRandom or wallet construction`, () => {
			const code = src(f).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
			expect(code).not.toMatch(/generateKeyPair|openpgp|fromPhrase|createRandom|new ethers\.Wallet|Wallet\.from|HDNodeWallet|signMessage\(/)
		})
	}
	it('no pgpIdentityCreate or generate call because of a status event or a registration answer', () => {
		for (const f of ['services/firstIdentityStatus.ts', 'services/firstIdentityReaction.ts', 'services/accountCreateRegister.ts']) {
			expect(src(f)).not.toMatch(/pgpIdentityCreate|sendNativePgpIdentityCreate|nativeGenerateNewPgpKey/)
		}
	})
})

describe('the password stays in one call', () => {
	const reg = src('services/accountCreateRegister.ts')
	it('the only command that carries it is accountCreateRegister, built in one place', () => {
		expect(reg.match(/password,\s*\}|, password \}/g)?.length ?? 0).toBeLessThanOrEqual(1)
		expect(reg).toMatch(/return \{ type: ACCOUNT_CREATE_REGISTER_COMMAND, reqId, tag, password \}/)
	})
	it('log lines name lengths only; nothing else passes the password to a logger, a store or a counter', () => {
		const calls = reg.match(/publishNativePwaLog\([^;]*\)/g) ?? []
		for (const c of calls) expect(c).not.toMatch(/\$\{[^}]*(?<!Len)[^}]*\}/.source && /\$\{(input\.)?password\}/)
		expect(reg).not.toMatch(/console\.|localStorage|sessionStorage|indexedDB|storeSystemData/)
	})
	it('the create page runs createRecover directly: no shell register step and no shell create hand-over is left on the page', () => {
		const page = src('pages/Home/CreateUsernamePinScreen.tsx')
		for (const gone of ['handleShellRegister', 'handleShellCreate', 'showShellOpenFailure']) expect(page).not.toContain(gone)
		const create = page.slice(page.indexOf('const handleCreateWallet'))
		expect(create.indexOf('kks = await createRecover(')).toBeGreaterThan(0)
		expect(create.slice(0, create.indexOf('kks = await createRecover('))).not.toMatch(/handleShellCreate\(|handleShellRegister\(|isShellContext\(\)/)
		expect(create).not.toMatch(/handleShellCreate\(|nativeAccountCreateOpen\(/)
	})
	it('0.53.50: the password field of the shell is shown always (the page collects it like the browser)', () => {
		const page = src('pages/Home/CreateUsernamePinScreen.tsx')
		expect(page).not.toMatch(/shellNoPassword/)
		expect(page).toMatch(/id="create-wallet-password"/)
	})
})
