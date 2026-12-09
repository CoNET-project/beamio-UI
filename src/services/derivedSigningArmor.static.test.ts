/**
 * @jest-environment node
 */
/**
 * D432 fx25c（J1291 方案 Y）静态断言。组件整体渲染难以单测，故断言源码行的形态（T-C1、T-D1、T-E），
 * 并断言持久化与日志模块不引用派生缓存（T-S1）。仅读源码文本，不加载业务模块。
 */
import { readFileSync } from 'fs'
import { join } from 'path'

const SRC = join(__dirname, '..')
const read = (rel: string): string => readFileSync(join(SRC, rel), 'utf8')

describe('derived signing armor: static checks (J1291 plan Y)', () => {
	it('T-C1: App.tsx historyKeyPresent reads the pure getter, not the raw slot', () => {
		const app = read('App.tsx')
		expect(app).toMatch(/const historyKeyPresent = !!getSigningPrivateKeyArmor\(profiles\?\.\[0\]\)/)
		expect(app).not.toMatch(/historyKeyPresent = !!\(profiles\?\.\[0\]\?\.privateKeyArmor/)
	})

	it('T-D1: chat.tsx probe key reads the pure getter, not the raw slot', () => {
		const chat = read('pages/chat/chat.tsx')
		expect(chat).toMatch(/const key = \(privateKey \|\| getSigningPrivateKeyArmor\(CoNET_Data\?\.profiles\?\.\[0\]\)\)\.trim\(\)/)
		expect(chat).not.toMatch(/CoNET_Data\?\.profiles\?\.\[0\]\?\.privateKeyArmor \|\| ''\)\.trim\(\)/)
	})

	it('T-E: beamioTagMailboxRefresh reads the signer through the pure getter', () => {
		const mailbox = read('services/beamioTagMailboxRefresh.ts')
		expect(mailbox).toMatch(/const key = getSigningPrivateKeyArmor\(profile\)/)
		expect(mailbox).not.toMatch(/\(profile\?\.privateKeyArmor \|\| ''\)\.trim\(\)/)
	})

	it('T-S1: persistence and logging modules never reference the derived cache', () => {
		const persistenceAndLog = [
			'services/shellRecordStore.ts',
			'services/shellRecordSanitizer.ts',
			'services/walletCopyCommit.ts',
			'services/initRecordCodec.ts',
			'services/passcode/walletVault.ts',
			'services/passcode/walletWrap.ts',
			'services/passcode/passcodeWrapStore.ts',
			'utils/cashTreesNativePwaLog.ts',
		]
		for (const rel of persistenceAndLog) {
			expect({ file: rel, hit: /derivedSigningArmor|rememberDerivedSigningArmor|getSigningPrivateKeyArmor|derivedSigningArmorFor/.test(read(rel)) }).toEqual({ file: rel, hit: false })
		}
		// the cache module itself: no logging, no bridge, no network
		const cache = read('services/derivedSigningArmor.ts')
		expect(cache).not.toMatch(/console\.|publishNativePwaLog|shellRecord|fetch\(|postMessage|localStorage|indexedDB/)
		// beamio.ts derives and clears only; the readers stay in the getter module
		const beamio = read('services/beamio.ts')
		expect(beamio).not.toMatch(/derivedSigningArmorFor|getSigningPrivateKeyArmor/)
	})
})
