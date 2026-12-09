/**
 * @jest-environment node
 */
/**
 * D432 fx25e（H5）：App 的回执外发箱以纯取值函数得到签名钥（App.tsx createReceiptOutbox 的 privateKey 实参）。
 * 缓存缺失（对象槽）时取值得 ''，外发箱为 null：不读文档、不写文档、不调用 send（不外发）。
 * 缓存在且 keyID 相符时，外发箱照常创建。合成数据：合成钥与 EOA、内存文档替身。
 * App 层表达式本身无法在 Jest 中渲染，其改回直读槽的变异由 derivedSigningArmor.fx25e.static.test.ts 的 F-7 变红。
 */
import { ethers } from 'ethers'
import { createReceiptOutbox } from './receiptOutbox'
import { getSigningPrivateKeyArmor, rememberDerivedSigningArmor, clearDerivedSigningArmor } from './derivedSigningArmor'

const KEY_HEX = '33'.repeat(32)
const PRIVATE_KEY_ARMOR = '0x' + KEY_HEX
const EOA = new ethers.Wallet(PRIVATE_KEY_ARMOR).address
const sealedSlot = { mode: 'passcode', v: 3, eoa: EOA, ct: 'SYNTH', iv: 'SYNTH', salt: 'SYNTH', kdf: 'SYNTH' }

function makeDoc() {
	return {
		read: jest.fn(async () => null),
		write: jest.fn(async () => undefined),
		remove: jest.fn(async () => undefined),
		list: jest.fn(async () => []),
	}
}

describe('receipt outbox: no key from the getter means no outbox (fx25e H5)', () => {
	beforeEach(() => {
		clearDerivedSigningArmor()
	})

	it('sealed slot, no derived armor: the getter gives "" and the outbox is not created; nothing is read, written or sent', () => {
		const profile = { keyID: EOA, privateKeyArmor: sealedSlot }
		const privateKey = getSigningPrivateKeyArmor(profile)
		expect(privateKey).toBe('')
		const doc = makeDoc()
		const send = jest.fn(async () => true)
		const outbox = createReceiptOutbox({ eoa: EOA, privateKey, nativeShell: false, doc: doc as never, send, alive: () => true })
		expect(outbox).toBeNull()
		expect(doc.read).not.toHaveBeenCalled()
		expect(doc.write).not.toHaveBeenCalled()
		expect(send).not.toHaveBeenCalled()
	})

	it('sealed slot, derived armor held for the same keyID: the getter gives the key and the outbox is created', () => {
		rememberDerivedSigningArmor(EOA, PRIVATE_KEY_ARMOR)
		const profile = { keyID: EOA, privateKeyArmor: sealedSlot }
		const privateKey = getSigningPrivateKeyArmor(profile)
		expect(privateKey).toBe(PRIVATE_KEY_ARMOR)
		const outbox = createReceiptOutbox({ eoa: EOA, privateKey, nativeShell: false, doc: makeDoc() as never, send: jest.fn(async () => true), alive: () => true })
		expect(outbox).not.toBeNull()
	})
})
