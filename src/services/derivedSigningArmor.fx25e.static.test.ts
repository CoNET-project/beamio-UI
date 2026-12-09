/**
 * @jest-environment node
 */
/**
 * D432 fx25e 静态断言：initChat 守卫与下游（chat.ts）、chat.tsx 两处、App 的回执外发箱实参（H5）改为经纯取值函数。
 * 每条各对应一个改点，改回直读槽即变红（变异验证）。仅读源码文本，不加载业务模块。
 */
import { readFileSync } from 'fs'
import { join } from 'path'

const SRC = join(__dirname, '..')
const read = (rel: string): string => readFileSync(join(SRC, rel), 'utf8')

/** The text of one top-level declaration: from its start marker to the next top-level declaration. */
const section = (src: string, start: string, end: string): string => {
	const a = src.indexOf(start)
	const b = src.indexOf(end, a + start.length)
	return a < 0 || b < 0 ? '' : src.slice(a, b)
}

describe('fx25e change points (static)', () => {
	it('E-1 (#28 guard): initChatBody takes the signing armor from the pure getter and guards on it', () => {
		const chat = read('services/chat.ts')
		expect(chat).toMatch(/const signingArmor = getSigningPrivateKeyArmor\(profile\)\s*\n\s*if \(!signingArmor \|\| !isValidEthersPrivateKey\(signingArmor\)\)/)
		expect(chat).not.toMatch(/if \(!profile\.privateKeyArmor \|\| !isValidEthersPrivateKey/)
	})

	it('E-2 (#28 downstream): initChatBody uses the local signing armor; no direct profile slot read is left in the chat start path', () => {
		const chat = read('services/chat.ts')
		const body = section(chat, 'const initChatBody = async', '\nexport const initBeamioPGPKeys')
		expect(body).not.toMatch(/profile\.privateKeyArmor/)
		expect(body).not.toMatch(/resolveSigningPrivateKeyArmor\(/)
		expect(body).toMatch(/getOwnKeysFromCoNETPGPSC\(signingArmor\)/)
		expect(body).toMatch(/connectToGossipNode\(\s*activeChat\.router,\s*signingArmor,/)
	})

	it('E-3 (#28 downstream): initBeamioPGPKeys and firstOpenInWorker read the armor once through the getter and return before any read or send when it is empty', () => {
		const chat = read('services/chat.ts')
		const pgp = section(chat, 'export const initBeamioPGPKeys = async', '\nconst ownKeySnapshotOf')
		expect(pgp).toMatch(/const signingArmor = getSigningPrivateKeyArmor\(profile\)\s*\n\s*if \(!signingArmor\) return null/)
		expect(pgp).not.toMatch(/profile\.privateKeyArmor/)
		const worker = section(chat, 'const firstOpenInWorker = async', '\n/** Our own encrypted PGP private key')
		expect(worker).toMatch(/const signingArmor = getSigningPrivateKeyArmor\(profile\)\s*\n\s*if \(!signingArmor\) return null/)
		expect(worker).not.toMatch(/profile\.privateKeyArmor/)
		expect(worker).not.toMatch(/resolveSigningPrivateKeyArmor/)
	})

	it('E-4 (#28 scope): the remaining direct profile slot read in chat.ts is refreshChatRoutes only (listed, not changed)', () => {
		const chat = read('services/chat.ts')
		expect(chat.match(/profile\.privateKeyArmor/g) ?? []).toHaveLength(1)
		expect(chat).toMatch(/const refreshChatRoutes = async \(profile: profile\): Promise<profile> => \{\s*\n\s*if \(!profile\?\.chats\?\.length \|\| !profile\.privateKeyArmor\) return profile/)
	})

	it('E-5 (H1 chat.tsx): the file upload key and the voice draft key come from the getter; each has an existing early exit', () => {
		const page = read('pages/chat/chat.tsx')
		expect(page).toMatch(/const fileKey = getSigningPrivateKeyArmor\(profiles\[0\]\)\s*\n\s*if \(!fileKey\) throw new Error\('signing key unavailable'\)/)
		expect(page).toMatch(/uploadEncryptedChatFileDataUrl\(\s*\n\s*fileKey,/)
		expect(page).toMatch(/const key = getSigningPrivateKeyArmor\(profiles\?\.\[0\]\)\s*\n\s*if \(!key\) return/)
		expect(page).not.toMatch(/profiles\[0\]\?\.privateKeyArmor/)
		expect(page).not.toMatch(/profiles\?\.\[0\]\?\.privateKeyArmor\) return/)
	})

	it('E-6 (H5 App): the receipt outbox and the queue codec armor read the getter (static; App-level rendering is not run here)', () => {
		const app = read('App.tsx')
		expect(app).toMatch(/privateKey: getSigningPrivateKeyArmor\(CoNET_Data\?\.profiles\?\.\[0\]\), nativeShell: false/)
		expect(app).toMatch(/const armorNow = getSigningPrivateKeyArmor\(/)
	})
})
