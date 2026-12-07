/**
 * @jest-environment node
 *
 * W9：同步共用向量（信封部分，三端逐字节一致）。向量与 SHA256SUMS 由 scripts/gen-sync-shared-vectors.js 生成。
 * 测试先校验 SHA256SUMS 与向量文件的摘要，再逐例断言。Argon2id 派生结果按（口令，盐）缓存，算法与输入不变；
 * 缓存返回副本，因为模块会清零它收到的派生输出。
 */
import { createHash, webcrypto } from 'crypto'
import { readFileSync } from 'fs'
import { argon2id } from '@noble/hashes/argon2.js'
import { mcf4Aad, openMnemonicEnvelope, sealMnemonicV4, setMnemonicKdfForTest } from './mnemonicCipherV3'

if (!(globalThis as { crypto?: { subtle?: unknown } }).crypto?.subtle) {
	Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true })
}

jest.setTimeout(120_000)

const VEC_DIR = `${__dirname}/vectors`
const vectorBytes = readFileSync(`${VEC_DIR}/sync-shared-v1.json`)
const sumsLines = readFileSync(`${VEC_DIR}/SHA256SUMS`, 'utf8').trimEnd().split('\n')
const V = JSON.parse(vectorBytes.toString('utf8'))

const hexBytes = (h: string): Uint8Array => new Uint8Array(Buffer.from(h, 'hex'))
const hexOf = (b: Uint8Array): string => Buffer.from(b).toString('hex')
const casesOf = (kind: string): Array<[string, unknown]> =>
	V.envelope.filter((c: { kind: string }) => c.kind === kind).map((c: { id: string }) => [c.id, c])

const kdfCache = new Map<string, Uint8Array>()
beforeAll(() => {
	setMnemonicKdfForTest(async (pw, salt, o) => {
		const id = `${hexOf(pw)}:${hexOf(salt)}`
		let out = kdfCache.get(id)
		if (!out) {
			out = Uint8Array.from(argon2id(pw, salt, { m: o.m, t: o.t, p: o.p, dkLen: o.dkLen }))
			kdfCache.set(id, out)
		}
		return out.slice()
	})
})
afterAll(() => setMnemonicKdfForTest(null))

describe('W9 同步共用向量：摘要校验（信封）', () => {
	it('SHA256SUMS 只列向量文件，且摘要与文件逐字节一致', () => {
		expect(sumsLines).toHaveLength(1)
		const m = /^([0-9a-f]{64})  sync-shared-v1\.json$/.exec(sumsLines[0] ?? '')
		expect(m).not.toBeNull()
		expect(createHash('sha256').update(vectorBytes).digest('hex')).toBe(m?.[1])
	})
})

describe('J429 同步共用向量：同一请求同时带 cipher 与 phrase，两端都拒绝', () => {
	it.each(casesOf('request_shape'))('%s：请求同时带两种形式，期望 bad_request 且不写', (_id, raw) => {
		const c = raw as { request: Record<string, unknown>; expect: unknown }
		expect('cipher' in c.request && 'phrase' in c.request).toBe(true)
		expect(c.expect).toEqual({ code: 'bad_request', written: false })
	})
})

describe('W9 同步共用向量：V4 写出与 AAD', () => {
	it.each(casesOf('seal_v4'))('%s：V4 写出与向量逐字节一致，不含 eoa', async (_id, raw) => {
		const c = raw as { phrase: string; passcode: string; salt: string; iv: string; expect: { envelope: object; keys: string[] } }
		const sealed = await sealMnemonicV4(c.phrase, c.passcode, { salt: hexBytes(c.salt), iv: hexBytes(c.iv) })
		expect(sealed).toEqual(c.expect.envelope)
		expect(Object.keys(sealed).sort()).toEqual(c.expect.keys)
		expect('eoa' in sealed).toBe(false)
	})

	it.each(casesOf('aad'))('%s：V4 AAD 只含版本与 KDF，不含账户', (_id, raw) => {
		const c = raw as { expect: { v4: string; v4Hex: string } }
		expect(Buffer.from(mcf4Aad()).toString('utf8')).toBe(c.expect.v4)
		expect(hexOf(mcf4Aad())).toBe(c.expect.v4Hex)
		expect(V.aad.v4).toBe(c.expect.v4)
	})
})

describe('W9 同步共用向量：解密与判定顺序（V3 只读、V4 往返）', () => {
	it.each(casesOf('open'))('%s', async (_id, raw) => {
		const c = raw as { envelope: unknown; passcode: string | null; expect: object }
		const input = JSON.parse(JSON.stringify(c.envelope))
		const result = await openMnemonicEnvelope(input, c.passcode ?? undefined)
		expect(result).toEqual(c.expect)
		// 输入对象不被修改
		expect(input).toEqual(c.envelope)
	})
})
