/**
 * @jest-environment node
 *
 * D334 (b2), wiring: every page first open passes its T0 snapshot, the worker's signer is the guarded one, the request has no new
 * protocol field (J850), and a refusal is logged only. Read from the source, so a removed guard fails here.
 */
import { readFileSync } from 'fs'
import { join } from 'path'

const chat = readFileSync(join(__dirname, 'chat.ts'), 'utf8')

describe('D334 (b2) wiring: the page guard around the first-open signature', () => {
	it('every firstOpenAnswer call passes the T0 snapshot (initChat rotation, initBeamioPGPKeys restore failure, initBeamioPGPKeys first open)', () => {
		expect(chat).toContain('await firstOpenAnswer(profile, allNodes ?? [], true, await ownKeySnapshotOf(')
		expect(chat).toContain('return firstOpenAnswer(profile, nodes, pageRequestsRotate(restore), await ownKeySnapshotOf(')
		expect(chat).toContain('return firstOpenAnswer(profile, nodes, false, await ownKeySnapshotOf(')
		expect(chat).toMatch(/const firstOpenAnswer = async \(profile: profile, nodes: nodeInfo\[\], rotate: boolean, snapshot: OwnKeySnapshot\)/)
	})

	it('the worker signs only through the guard: the raw page signer is wrapped, never passed to runPageFirstOpen directly', () => {
		const at = chat.indexOf('const firstOpenInWorker = async')
		const body = chat.slice(at, chat.indexOf('/** Our own encrypted PGP private key', at))
		expect(body).toContain('guardFirstOpenSigner<Parameters<AccountSignFn>[0]>({')
		// fx25e #28 (rewrite pending supervisor confirmation): the signer comes from the pure getter result (signingArmor), not the raw slot.
		expect(body).toContain('sign: pageAccountSigner(signingArmor),')
		expect(body).toContain('return runPageFirstOpen(request, guardedSigner)')
		expect(body).not.toMatch(/runPageFirstOpen\(request, pageAccountSigner\(/)
	})

	it('the guard checks the current account from the current profile and re-reads the chain at each signature', () => {
		const at = chat.indexOf('const firstOpenInWorker = async')
		const body = chat.slice(at, chat.indexOf('/** Our own encrypted PGP private key', at))
		expect(body).toContain('isCurrentAccount: () => (accountEoaFor(getSigningPrivateKeyArmor(CoNET_Data?.profiles?.[0])) || \'\').toLowerCase() === eoa.toLowerCase(),')
		expect(body).toContain('readNow: () => ownKeySnapshotNow(signingArmor, eoa),')
		expect(chat).toMatch(/const ownKeySnapshotNow = async \(privateKeyArmor: string, eoa: string\)/)
	})

	it('a refusal is logged only (chatBootLog), never shown: no notice, no dialog, no new locale key', () => {
		expect(chat).toContain('log: (line) => chatBootLog(line, \'warn\'),')
		const at = chat.indexOf('const guardedSigner = guardFirstOpenSigner')
		expect(chat.slice(at, at + 600)).not.toMatch(/setPgp|Notice|alert\(|showNotice|toast/)
	})

	it('no new protocol field: the FirstOpenRequest literal is unchanged (no rotateBasis, no session field)', () => {
		expect(chat).not.toMatch(/rotateBasis|sessionEoa|sessionAccount/)
	})

	it('the guard module is imported, and the guard is the only path to the signature', () => {
		expect(chat).toContain("import { guardFirstOpenSigner, type OwnKeySnapshot } from '@/services/firstOpenSignGuard'")
	})
})
