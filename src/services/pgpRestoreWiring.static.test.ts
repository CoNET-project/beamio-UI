/**
 * @jest-environment node
 *
 * plan A: the page generates a PGP key in two places only: a new account (no record on chain), and the user's
 * click after a restore failure (regeneratePgpKeyByUser). The restore failures stop the start and are never retried
 * automatically (read from the sources, so a removed guard fails).
 */
import { existsSync, readFileSync } from 'fs'
import { join } from 'path'

const read = (rel: string) => readFileSync(join(__dirname, '..', '..', 'src', rel), 'utf8')

describe('wiring', () => {
	const chat = read('services/chat.ts')

	it('J801 P1: the failure branch of initBeamioPGPKeys asks the worker with the flag from pageRequestsRotate and never passes a code', () => {
			expect(chat).toMatch(/return firstOpenAnswer\(profile, nodes, pageRequestsRotate\(restore\), await ownKeySnapshotOf\(/)
			expect(chat).toMatch(/const firstOpenInWorker = async \(profile: profile, nodes: nodeInfo\[\], rotate: boolean, snapshot: OwnKeySnapshot\)/)
			expect(chat).toMatch(/\.\.\.\(rotate \? \{ rotateOwnPgp: true \} : \{\}\)/)
			expect(chat).not.toMatch(/rotateOwnPgp: restore\.code/)
		})

		it('the page generates no PGP key: the first open is the worker\'s, and the user click is gone (plan c)', () => {
		expect(chat).not.toMatch(/generatePgpKey\(|regeneratePgpKeyByUser/)
	})

	it('initBeamioPGPKeys classifies the restore before the new-account branch generates a key', () => {
		const restore = chat.indexOf("classifyOwnPgp({ read: own.read, localKeyID: '', hasLocalKey: false, privateKeyValid })")
		const newAccount = chat.indexOf('firstOpenInWorker(profile, nodes')
		expect(restore).toBeGreaterThan(0)
		expect(newAccount).toBeGreaterThan(restore)
	})

	it('the user click is gone: no regeneration, no snapshot comparison and no browser failure store in chat.ts', () => {
		expect(chat).not.toMatch(/regeneratePgpKeyByUser|snapshotOfRead|getPgpRestoreSnapshot|setPgpRestoreFailure|getPgpRestoreFailure/)
	})

	it('the page registers no key of its own: no page-key regiestChatRoute remains in chat.ts', () => {
		expect(chat).not.toMatch(/regiestChatRoute\(profile\.privateKeyArmor, publicKey/)
	})

	it('initChat stops on a restore failure before any mailbox registration', () => {
		const classify = chat.indexOf('classifyOwnPgp({ read: ownChain.read')
		const plan = chat.indexOf('planOwnChatRoute({')
		expect(classify).toBeGreaterThan(0)
		expect(plan).toBeGreaterThan(classify)
		expect(chat).toMatch(/if \(pgpState\.kind === 'failure'\) \{[\s\S]{0,200}setGossip\(false\)[\s\S]{0,200}return/)
	})

	it('a failed start is retried by the normal path: initChat reads no failure store (J801 P4)', () => {
		expect(chat).not.toMatch(/getPgpRestoreFailure\(\)/)
		expect(chat).toMatch(/scheduleChatRetryForInit\('own chain key unreadable'/)
		expect(chat).toMatch(/scheduleChatRetryForInit\('error'/)
	})

	it('J801 P1: a failed read never rotates and never sets the flag: it waits on blocksNewPgpKey and retries', () => {
		expect(chat).not.toMatch(/restore\.kind === 'read_error'\) setPgpRestoreFailure/)
			expect(chat).toMatch(/if \(blocksNewPgpKey\(own\.read\)\) \{/)
	})

	it('the native restore code no longer reaches the store from the bridge catch (shell: no notice, J751 p2b)', () => {
		expect(read('services/chatWorkerBridge.ts')).not.toMatch(/setPgpRestoreFailure\(restoreCode\)/)
	})

	it('the browser failure page is removed (J801, J789): no generate click remains in the wiring', () => {
		expect(existsSync(join(__dirname, '..', 'components', 'PgpRestoreFailedNotice.tsx'))).toBe(false)
	})
})
