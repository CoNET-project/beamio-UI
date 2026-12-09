/**
 * @jest-environment node
 */
/**
 * D432 fx25d（J1291 方案 Y）改点静态断言。每个改点各一条，回退到直接读槽位即变红（变异验证）。
 * 仅读源码文本，不加载业务模块。行为类断言见 beamio.privateKeyArmorObjectSlot.test.ts。
 */
import { readFileSync } from 'fs'
import { join } from 'path'

const SRC = join(__dirname, '..')
const read = (rel: string): string => readFileSync(join(SRC, rel), 'utf8')

describe('derived signing armor: fx25d change points (static)', () => {
	it('F-1 (①): lockChatAccess drops the derived armor right after the passcode session key', () => {
		const guard = read('services/passcode/chatAccessGuard.ts')
		expect(guard).toMatch(/function lockChatAccess\(\): void \{[\s\S]*?lockWalletSession\(\)[\s\S]*?clearDerivedSigningArmor\(\)[\s\S]*?publish\(\{ locked: true \}\)/)
	})

	it('F-2 (①): the passcode hold branch drops the derived armor before the lock shows its error', () => {
		const lock = read('components/PasscodeLockScreen.tsx')
		expect(lock).toMatch(/lockWalletSession\(\)[\s\S]{0,300}?clearDerivedSigningArmor\(\)[\s\S]{0,80}?setNotice\(ERROR_TEXT\)/)
	})

	it('F-3 (H1): pages/chat/index.tsx reads the page key through the pure getter at all three sites', () => {
		const page = read('pages/chat/index.tsx')
		expect(page).toMatch(/setPrivate\(getSigningPrivateKeyArmor\(profiles\?\.\[0\]\)\)/)
		expect(page).toMatch(/setPrivate\(getSigningPrivateKeyArmor\(profile\)\)/)
		expect(page).toMatch(/createInboundChatSession\(item11\.address, getSigningPrivateKeyArmor\(profile\), item11/)
		expect(page).not.toMatch(/\.privateKeyArmor/)
	})

	it('F-4 (H2): the settings private-key readers (Setting/index.tsx and setup.tsx) use the getter, never a raw slot .replace', () => {
		for (const rel of ['components/Setting/index.tsx', 'components/Setting/setup.tsx']) {
			const src = read(rel)
			expect({ file: rel, getter: /const armor = getSigningPrivateKeyArmor\(profile\)/.test(src) }).toEqual({ file: rel, getter: true })
			expect({ file: rel, rawReplace: /privateKeyArmor\.replace/.test(src) }).toEqual({ file: rel, rawReplace: false })
		}
	})

	it('F-5 (H3): Cashcode encrypts only with the getter result and turns no key into an empty-string encryption', () => {
		const cash = read('pages/Pay/Cashcode/index.tsx')
		expect(cash).toMatch(/const signingArmor = getSigningPrivateKeyArmor\(profile\)/)
		expect(cash).toMatch(/signingArmor \? await aesGcmEncrypt\(JSON\.stringify\(data\), signingArmor\) : ''/)
		expect(cash).not.toMatch(/aesGcmEncrypt\(JSON\.stringify\(data\), profile\.privateKeyArmor\)/)
	})

	it('F-6 (H4): sendMerchantGiftRedeemChat never writes the key into the profile slot', () => {
		const send = read('utils/sendMerchantGiftRedeemChat.ts')
		expect(send).not.toMatch(/profile\.privateKeyArmor\s*=/)
		expect(send).toMatch(/const pk = privateKeyArmor\.trim\(\)/)
	})

	it('F-7 (H5): App.tsx receipt outbox and the queue codec read the armor through the getter', () => {
		const app = read('App.tsx')
		expect(app).toMatch(/privateKey: getSigningPrivateKeyArmor\(CoNET_Data\?\.profiles\?\.\[0\]\), nativeShell: false/)
		expect(app).toMatch(/const armorNow = getSigningPrivateKeyArmor\(/)
		expect(app).not.toMatch(/privateKey: CoNET_Data\?\.profiles\?\.\[0\]\?\.privateKeyArmor/)
		expect(app).not.toMatch(/const armorNow = \(CoNET_Data as[^\n]*\)\?\.profiles\?\.\[0\]\?\.privateKeyArmor/)
	})

	it('F-9 (⑤): the passcode set seals a copy with the derived armor and refuses when there is none (no CoNET_Data write)', () => {
		const beamio = read('services/beamio.ts')
		expect(beamio).toMatch(/const plain = setPlainWithSigningArmor\(CoNET_Data as unknown as Loose\)\s*\n\s*if \(!plain\) return \{ ok: false, reason: 'error' \}/)
		expect(beamio).toMatch(/const res = await setWalletPasscode\(walletStores\(\), passcode, plain, firstSyncWithPasscode\)/)
		expect(beamio).not.toMatch(/setWalletPasscode\(walletStores\(\), passcode, CoNET_Data as unknown as Loose/)
	})

	it('F-8 (M5): AuthorizationSign reads profileKey through the getter', () => {
		const beamio = read('services/beamio.ts')
		expect(beamio).toMatch(/profileKey: getSigningPrivateKeyArmor\(CoNET_Data\?\.profiles\?\.\[0\]\),/)
		expect(beamio).not.toMatch(/profileKey: CoNET_Data\?\.profiles\?\.\[0\]\?\.privateKeyArmor/)
	})
})
