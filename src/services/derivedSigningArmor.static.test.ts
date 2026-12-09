/**
 * @jest-environment node
 */
/**
 * D432（J1291 方案 Y）静态断言。组件整体渲染难以单测，故断言源码行的形态（T-C1、T-D1、T-E），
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

	// The probe signer comes from the page key only (index.tsx sets it through the getter); no self-fallback to the stored slot.
	it('T-D1: chat.tsx probe key is the page key only (no self-fallback, no raw slot)', () => {
		const chat = read('pages/chat/chat.tsx')
		expect(chat).toMatch(/const key = \(privateKey \|\| ''\)\.trim\(\)/)
		// The getter is used at exactly the two named sites, never in the probe.
		expect(chat.match(/getSigningPrivateKeyArmor\(/g) ?? []).toHaveLength(2)
		expect(chat).toMatch(/const fileKey = getSigningPrivateKeyArmor\(profiles\[0\]\)/)
		expect(chat).toMatch(/const key = getSigningPrivateKeyArmor\(profiles\?\.\[0\]\)/)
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
		// beamio.ts derives and clears; its only readers are the pure getter, at AuthorizationSign and in setPlainWithSigningArmor.
		// The internal helper is never used there.
		const beamio = read('services/beamio.ts')
		expect(beamio).not.toMatch(/derivedSigningArmorFor/)
		expect(beamio.match(/getSigningPrivateKeyArmor\(/g) ?? []).toHaveLength(2)
		// ⑤ pin: setWalletVaultPasscode seals through setPlainWithSigningArmor. Only that function body is cut out, not the whole file.
		const setAt = beamio.indexOf('export const setWalletVaultPasscode')
		expect(setAt).toBeGreaterThan(-1)
		expect(beamio.slice(setAt, beamio.indexOf('\n}', setAt))).toMatch(/setPlainWithSigningArmor\(/)
	})
})
