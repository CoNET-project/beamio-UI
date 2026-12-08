/**
 * @jest-environment node
 *
 * plan A: the page generates a PGP key in two places only: a new account (no record on chain), and the user's
 * click after a restore failure (regeneratePgpKeyByUser). The restore failures stop the start and are never retried
 * automatically (read from the sources, so a removed guard fails).
 */
import { readFileSync } from 'fs'
import { join } from 'path'

const read = (rel: string) => readFileSync(join(__dirname, '..', '..', 'src', rel), 'utf8')

describe('wiring', () => {
	const chat = read('services/chat.ts')

	it('J801 P1: the failure branch of initBeamioPGPKeys asks the worker with the flag from pageRequestsRotate and never passes a code', () => {
			expect(chat).toMatch(/return firstOpenAnswer\(profile, nodes, pageRequestsRotate\(restore\)\)/)
			expect(chat).toMatch(/const firstOpenInWorker = async \(profile: profile, nodes: nodeInfo\[\], rotate = false\)/)
			expect(chat).toMatch(/\.\.\.\(rotate \? \{ rotateOwnPgp: true \} : \{\}\)/)
			expect(chat).not.toMatch(/rotateOwnPgp: restore\.code/)
		})

		it('generatePgpKey is called once: the user click in regeneratePgpKeyByUser (plan c: the page never generates the first-open key; the worker does)', () => {
		expect((chat.match(/generatePgpKey\(/g) ?? []).length).toBe(1)
	})

	it('initBeamioPGPKeys classifies the restore before the new-account branch generates a key', () => {
		const restore = chat.indexOf("classifyOwnPgp({ read: own.read, localKeyID: '', hasLocalKey: false })")
		const newAccount = chat.indexOf('firstOpenInWorker(profile, nodes')
		expect(restore).toBeGreaterThan(0)
		expect(newAccount).toBeGreaterThan(restore)
	})

	it('the user click refuses in a shell, compares the chain before any generation, and registers only after generating', () => {
		const fn = chat.indexOf('export const regeneratePgpKeyByUser')
		const shellRefusal = chat.indexOf("if (isShellContext()) return { ok: false, reason: 'no_failure' }", fn)
		const compare = chat.indexOf('if (snapshotOfRead(own.read) !== shown) return', fn)
		const generate = chat.indexOf("const keys = await generatePgpKey(profile.keyID, '')", fn)
		const register = chat.indexOf('const registered = await regiestChatRoute(profile.privateKeyArmor, publicKey', fn)
		const persist = chat.indexOf('storeSystemDataAndWait()', fn)
		expect(fn).toBeGreaterThan(0)
		expect(shellRefusal).toBeGreaterThan(fn)
		expect(compare).toBeGreaterThan(shellRefusal)
		expect(generate).toBeGreaterThan(compare)
		expect(register).toBeGreaterThan(generate)
		expect(persist).toBeGreaterThan(register)
	})

	it('the page registers a key in one place only (the user click in a browser, not a shell)', () => {
		expect((chat.match(/regiestChatRoute\(profile\.privateKeyArmor, publicKey/g) ?? []).length).toBe(1)
	})

	it('initChat stops on a restore failure before any mailbox registration', () => {
		const classify = chat.indexOf('classifyOwnPgp({ read: ownChain.read')
		const plan = chat.indexOf('planOwnChatRoute({')
		expect(classify).toBeGreaterThan(0)
		expect(plan).toBeGreaterThan(classify)
		expect(chat).toMatch(/if \(pgpState\.kind === 'failure'\) \{[\s\S]{0,200}setGossip\(false\)[\s\S]{0,200}return/)
	})

	it('a restore failure is not retried automatically (no retry from an empty key read, nor from the start)', () => {
		expect(chat).toMatch(/if \(!started && getPgpRestoreFailure\(\)\) \{/)
		// R76-1: a pending browser first-open (no chain record, the user's click awaited) returns without a retry, before the same retry call
		expect(chat).toMatch(/if \(getPgpRestoreFailure\(\)\) \{[\s\S]{0,200}?return\n\t+\}\n\t+\/\/ Chain key unreadable right now[^\n]*\n\t+scheduleChatRetryForInit\('own chain key unreadable'/)
		expect(chat).toMatch(/if \(getPgpRestoreFailure\(\)\) \{[\s\S]{0,200}?return\n\t+\}\n\t+scheduleChatRetryForInit\('error'/)
		expect(chat).not.toMatch(/if \(getPgpRestoreFailure\(\)\) \{[^}]*scheduleChatRetry/)
	})

	it('J801 P1: a failed read never rotates and never sets the flag: it waits on blocksNewPgpKey and retries', () => {
		expect(chat).not.toMatch(/restore\.kind === 'read_error'\) setPgpRestoreFailure/)
			expect(chat).toMatch(/if \(blocksNewPgpKey\(own\.read\)\) \{/)
	})

	it('the native restore code no longer reaches the store from the bridge catch (shell: no notice, J751 p2b)', () => {
		expect(read('services/chatWorkerBridge.ts')).not.toMatch(/setPgpRestoreFailure\(restoreCode\)/)
	})

	it('the failure page offers the click in a browser (regeneratePgpKeyByUser) and in a shell (native), and nothing else', () => {
		const notice = read('components/PgpRestoreFailedNotice.tsx')
		expect(notice).toMatch(/isShellContext\(\) \? await nativeGenerateNewPgpKey\(shellAccountKeyOrEmpty\(\)\) : await regeneratePgpKeyByUser\(\)/)
		expect(notice).toMatch(/onClick=\{\(\) => void generate\(\)\}/)
		expect(notice).not.toMatch(/\bgeneratePgpKey\(|\bregiestChatRoute\(/)
	})
})
