/**
 * 助记词版本化密文（同步统一规格第 1.3 节；三端共用向量：src/services/passcode/vectors/sync-shared-v1.json）。
 *
 * - V4（新格式，三端共用）：{ v: 4, mode: 'passcode', kdf, salt, iv, alg: 'AES-256-GCM', ct }，不含 eoa。
 *   AAD＝`beamio-mnemonic-cipher-v4|argon2id-aes256gcm`（版本与 KDF 绑定，不含账户）。
 *   写入函数为 sealMnemonicV4 / sealMnemonicV4WithKey。
 * - V3（旧格式，只读）：{ v: 3, mode: 'passcode', eoa, kdf, salt, iv, alg, ct }。
 *   AAD＝`beamio-mnemonic-cipher-v3|argon2id-aes256gcm|<eoa 小写>`。eoa 只用来重建 AAD，不与派生地址比对。
 *   sealMnemonicV3 / sealMnemonicV3WithKey 仍输出 V3，供既有写入路径使用。
 * - 密钥：Argon2id(六位口令 UTF-8 字节, 随机 16 字节盐) 得 32 字节，导入为不可导出的 AES-GCM-256 密钥；
 *   派生结果不写入信封，也不写入任何存储。
 * - 判定顺序（写死）：1 版本与参数（v 只认 3、4；版本、字段形状、参数不合格）→ bad_request；
 *   2 用对应 AAD 解密（GCM 失败）→ unlock_failed；3 解出文本须为合格助记词，否则 → verify_failed。
 *   不再比对任何账户字段。
 * - 解密不套口令设置规则；设置与更改口令只接受固定六位 ASCII 数字（MCF3-07 → bad_request）。
 * - 本模块是纯函数：不读写任何存储，不记录日志。输入对象不被修改。
 *
 * 限制：六位数字加 Argon2id 只提高离线猜测成本，不能消除离线枚举。冷却由 PWA 负责（passcodeBackoff.ts）。
 */
import { Wallet } from 'ethers'
import { b64dec, b64enc, randomBytes, utf8, utf8Decode } from './walletWrap'

export const MCF3_VERSION = 3
export const MCF4_VERSION = 4
export const MCF3_MODE = 'passcode' as const
export const MCF3_ALG = 'AES-256-GCM' as const
export const MCF3_KDF = 'argon2id/m=32768/t=3/p=1/dkLen=32' as const
export const MCF3_ARGON2 = { m: 32768, t: 3, p: 1, dkLen: 32 } as const
export const MCF3_SALT_BYTES = 16
export const MCF3_IV_BYTES = 12
const MCF3_AAD_PREFIX = 'beamio-mnemonic-cipher-v3|argon2id-aes256gcm|'
const MCF4_AAD = 'beamio-mnemonic-cipher-v4|argon2id-aes256gcm'

/** 应答码闭集中与本模块相关的部分（规格第 5 节）。 */
export type MnemonicCipherCode = 'ok' | 'unlock_failed' | 'verify_failed' | 'bad_request' | 'passcode_not_provided'

export interface MnemonicCipherEnvelopeV3 {
	v: 3
	mode: 'passcode'
	eoa: string
	kdf: typeof MCF3_KDF
	/** 标准 base64，16 字节 */
	salt: string
	/** 标准 base64，12 字节 */
	iv: string
	alg: typeof MCF3_ALG
	/** 标准 base64，密文 ‖ 16 字节 tag */
	ct: string
}

/** V4 信封：不含 eoa（账户只由助记词推导）。 */
export interface MnemonicCipherEnvelopeV4 {
	v: 4
	mode: 'passcode'
	kdf: typeof MCF3_KDF
	/** 标准 base64，16 字节 */
	salt: string
	/** 标准 base64，12 字节 */
	iv: string
	alg: typeof MCF3_ALG
	/** 标准 base64，密文 ‖ 16 字节 tag */
	ct: string
}

/** 可读的任一信封：V3（只读，旧）或 V4。 */
export type MnemonicCipherEnvelope = MnemonicCipherEnvelopeV3 | MnemonicCipherEnvelopeV4

export type OpenMnemonicResult =
	| { code: 'ok'; phrase: string; eoa: string }
	| { code: Exclude<MnemonicCipherCode, 'ok'> }

/**
 * 存储层与口令状态的映射（v291 与 SRP v2 904fcf2c…e64，2026-11-22）：
 * - 真实读取故障 → record_unreadable（不是确认缺失，保数据）；
 * - 真实写入故障 → write_failed（仅表示真实写入故障）；
 * - 有口令账户未提供口令 → not_ready + passcode_not_provided（不计确认缺失，不进 onboarding，不出错误屏，不计重试）。
 * 不新增 unknown 码：未知状态沿用 not_ready（带原因）或 migrating，PWA 一律按非确认缺失、保数据处理。
 */
export type StorageOutcomeCode = 'record_unreadable' | 'write_failed'
export type NotReadyOutcome = { status: 'not_ready'; code: 'passcode_not_provided' }

export const storageFailureCode = (op: 'read' | 'write'): StorageOutcomeCode => (op === 'read' ? 'record_unreadable' : 'write_failed')

export const passcodeLockedOutcome = (): NotReadyOutcome => ({ status: 'not_ready', code: 'passcode_not_provided' })

export const isSixDigitPasscode =(p: unknown): p is string => typeof p === 'string' && /^[0-9]{6}$/.test(p)

export const mcf3Aad = (eoa: string): Uint8Array => utf8(`${MCF3_AAD_PREFIX}${eoa.toLowerCase()}`)

/** V4 的 AAD：版本与 KDF 绑定，不含账户。 */
export const mcf4Aad = (): Uint8Array => utf8(MCF4_AAD)

const EOA_RE = /^0x[0-9a-fA-F]{40}$/

const subtle = (): SubtleCrypto => {
	const c = (globalThis as { crypto?: Crypto }).crypto
	if (!c?.subtle) throw new Error('no_webcrypto')
	return c.subtle
}

/** Argon2id 派生函数的形状（与 argon2WorkerBridge.argon2idAsync 相同）。 */
export type MnemonicKdf = (password: Uint8Array, salt: Uint8Array, opts: typeof MCF3_ARGON2) => Promise<Uint8Array>

let injectedKdf: MnemonicKdf | null = null

/**
 * 测试注入点。生产路径不调用本函数：未注入时经动态导入使用 argon2WorkerBridge.argon2idAsync（Worker 执行，
 * Worker 不可用时由桥回退到主线程）。Jest 无法解析桥模块中的 import.meta，因此测试注入 @noble/hashes 同步派生。
 */
export function setMnemonicKdfForTest(f: MnemonicKdf | null): void {
	injectedKdf = f
}

async function resolveKdf(): Promise<MnemonicKdf> {
	if (injectedKdf) return injectedKdf
	const bridge = await import('../argon2WorkerBridge')
	return bridge.argon2idAsync
}

/**
 * 派生 AES 密钥。派生输出与口令字节在导入后清零。
 */
async function deriveAesKey(passcode: string, salt: Uint8Array): Promise<CryptoKey> {
	const pw = utf8(passcode)
	let raw: Uint8Array | null = null
	try {
		const kdf = await resolveKdf()
		raw = await kdf(pw, salt, MCF3_ARGON2)
		return await subtle().importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt'])
	} finally {
		raw?.fill(0)
		pw.fill(0)
	}
}

/**
 * 用已派生的 AES 密钥加密（unit f3 入口，2026-11-22）。口令派生由调用方完成，同一把密钥可服务整条记录。
 * 盐与 IV 由调用方给出（盐 16 字节、IV 12 字节）；IV 必须每次随机，调用方负责。
 */
export async function sealMnemonicV3WithKey(
	key: CryptoKey,
	salt: Uint8Array,
	phrase: string,
	eoa: string,
	iv: Uint8Array,
): Promise<MnemonicCipherEnvelopeV3 | { code: 'bad_request' }> {
	if (!EOA_RE.test(eoa)) return { code: 'bad_request' }
	if (salt.length !== MCF3_SALT_BYTES || iv.length !== MCF3_IV_BYTES) return { code: 'bad_request' }
	const ct = new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv, additionalData: mcf3Aad(eoa), tagLength: 128 }, key, utf8(phrase)))
	return {
		v: 3,
		mode: MCF3_MODE,
		eoa: eoa.toLowerCase(),
		kdf: MCF3_KDF,
		salt: b64enc(salt),
		iv: b64enc(iv),
		alg: MCF3_ALG,
		ct: b64enc(ct),
	}
}

/**
 * 加密（设置与更改口令）。口令必须为固定六位 ASCII 数字，否则 bad_request 且不做任何加密。
 * 盐与 IV 每次随机生成；派生密钥只在本函数内存活。
 */
export async function sealMnemonicV3(
	phrase: string,
	eoa: string,
	passcode: string,
	fixedRandom?: { salt: Uint8Array; iv: Uint8Array },
): Promise<MnemonicCipherEnvelopeV3 | { code: 'bad_request' }> {
	if (!isSixDigitPasscode(passcode)) return { code: 'bad_request' }
	if (!EOA_RE.test(eoa)) return { code: 'bad_request' }
	const salt = fixedRandom?.salt ?? randomBytes(MCF3_SALT_BYTES)
	const iv = fixedRandom?.iv ?? randomBytes(MCF3_IV_BYTES)
	const key = await deriveAesKey(passcode, salt)
	return sealMnemonicV3WithKey(key, salt, phrase, eoa, iv)
}

/**
 * 用已派生的 AES 密钥加密为 V4（不含 eoa）。盐 16 字节、IV 12 字节，IV 必须每次随机，由调用方负责。
 */
export async function sealMnemonicV4WithKey(
	key: CryptoKey,
	salt: Uint8Array,
	phrase: string,
	iv: Uint8Array,
): Promise<MnemonicCipherEnvelopeV4 | { code: 'bad_request' }> {
	if (salt.length !== MCF3_SALT_BYTES || iv.length !== MCF3_IV_BYTES) return { code: 'bad_request' }
	const ct = new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv, additionalData: mcf4Aad(), tagLength: 128 }, key, utf8(phrase)))
	return {
		v: 4,
		mode: MCF3_MODE,
		kdf: MCF3_KDF,
		salt: b64enc(salt),
		iv: b64enc(iv),
		alg: MCF3_ALG,
		ct: b64enc(ct),
	}
}

/**
 * 加密为 V4（设置与更改口令）。口令必须为固定六位 ASCII 数字，否则 bad_request 且不做任何加密。
 * fixedRandom 只供测试与向量生成使用；生产路径随机生成盐与 IV。
 */
export async function sealMnemonicV4(
	phrase: string,
	passcode: string,
	fixedRandom?: { salt: Uint8Array; iv: Uint8Array },
): Promise<MnemonicCipherEnvelopeV4 | { code: 'bad_request' }> {
	if (!isSixDigitPasscode(passcode)) return { code: 'bad_request' }
	const salt = fixedRandom?.salt ?? randomBytes(MCF3_SALT_BYTES)
	const iv = fixedRandom?.iv ?? randomBytes(MCF3_IV_BYTES)
	const key = await deriveAesKey(passcode, salt)
	return sealMnemonicV4WithKey(key, salt, phrase, iv)
}

type ParsedEnvelope =
	| { version: 3; eoa: string; salt: Uint8Array; iv: Uint8Array; ct: Uint8Array }
	| { version: 4; salt: Uint8Array; iv: Uint8Array; ct: Uint8Array }
	| { code: 'bad_request' }

/**
 * 第 1 步：版本与参数、字段形状（解密前）。v 只认 3 与 4；版本、形状、参数不合格，或 V3 的 eoa 不合格，均为 bad_request。
 * 不修改输入。V4 上出现的多余字段（含旧 eoa）忽略。
 */
function parseEnvelope(raw: unknown): ParsedEnvelope {
	const r = raw as Partial<Record<string, unknown>> | null
	if (!r || typeof r !== 'object') return { code: 'bad_request' }
	if (r.mode !== MCF3_MODE || r.kdf !== MCF3_KDF || r.alg !== MCF3_ALG) return { code: 'bad_request' }
	let version: 3 | 4
	if (r.v === MCF3_VERSION) version = 3
	else if (r.v === MCF4_VERSION) version = 4
	else return { code: 'bad_request' }
	let eoa = ''
	if (version === 3) {
		if (typeof r.eoa !== 'string' || !EOA_RE.test(r.eoa)) return { code: 'bad_request' }
		eoa = r.eoa
	}
	if (typeof r.salt !== 'string' || typeof r.iv !== 'string' || typeof r.ct !== 'string') return { code: 'bad_request' }
	let salt: Uint8Array
	let iv: Uint8Array
	let ct: Uint8Array
	try {
		salt = b64dec(r.salt)
		iv = b64dec(r.iv)
		ct = b64dec(r.ct)
	} catch {
		return { code: 'bad_request' }
	}
	if (salt.length !== MCF3_SALT_BYTES || iv.length !== MCF3_IV_BYTES || ct.length < 16) return { code: 'bad_request' }
	return version === 3 ? { version: 3, eoa, salt, iv, ct } : { version: 4, salt, iv, ct }
}

/** 第 2 步：按版本用对应 AAD 做 GCM 解密（失败＝unlock_failed）；第 3 步：解出文本须为合格助记词（否则 verify_failed）。 */
async function openParsedWithKey(key: CryptoKey, p: Exclude<ParsedEnvelope, { code: 'bad_request' }>): Promise<OpenMnemonicResult> {
	const aad = p.version === 3 ? mcf3Aad(p.eoa) : mcf4Aad()
	let plain: Uint8Array
	try {
		plain = new Uint8Array(await subtle().decrypt({ name: 'AES-GCM', iv: p.iv, additionalData: aad, tagLength: 128 }, key, p.ct))
	} catch {
		return { code: 'unlock_failed' }
	}
	const phrase = utf8Decode(plain)
	plain.fill(0)
	let derived: string
	try {
		derived = Wallet.fromPhrase(phrase).address.toLowerCase()
	} catch {
		return { code: 'verify_failed' }
	}
	return { code: 'ok', phrase, eoa: derived }
}

/**
 * 解密（解锁页、启动页或 SDK 桥；V3 与 V4 均可读）。输入为原始记录（未知形状），不修改它。
 * passcode 为 undefined 时直接返回 passcode_not_provided，不做任何解密尝试。
 * 账户由解出的助记词推导，不与记录中的任何账户字段比对。
 */
export async function openMnemonicEnvelope(raw: unknown, passcode: string | undefined): Promise<OpenMnemonicResult> {
	if (passcode === undefined) return { code: 'passcode_not_provided' }
	const p = parseEnvelope(raw)
	if ('code' in p) return { code: p.code }
	// 派生失败（例如无 WebCrypto）不是口令错误，向上抛出，由调用方按未知处理
	const key = await deriveAesKey(passcode, p.salt)
	return openParsedWithKey(key, p)
}

/** 旧名，与 openMnemonicEnvelope 相同：V3 只读，V4 同样可读。 */
export const openMnemonicV3 = openMnemonicEnvelope

/** 用已派生的 AES 密钥解密（unit f3 入口，2026-11-22）。同一判定顺序；密钥与盐由调用方保证一致。 */
export async function openMnemonicV3WithKey(key: CryptoKey, raw: unknown): Promise<OpenMnemonicResult> {
	const p = parseEnvelope(raw)
	if ('code' in p) return { code: p.code }
	return openParsedWithKey(key, p)
}
